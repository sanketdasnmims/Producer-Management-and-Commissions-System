import { createHash, randomBytes } from 'node:crypto';
import {
  type IsoDate,
  type ProductLine,
  addDays,
  formatDate,
  initialsFit,
  isSignedAs,
  plusWorkingDays,
} from '@pmc/domain';
import { AppError, conflict, forbidden, invalid, notFound } from '../http/errors.js';
import type { Ports, RegistryRecord } from '../ports/registry.js';
import { giveAuthority } from './authority.js';
import { retryHeldFor } from './commissions.js';
import { requestAppointment } from './appointments.js';
import { AUTHORITY, LINE_LABELS, stateRule } from './clearance.js';
import { type Ctx, audit, seesSensitive } from './context.js';
import { type DocumentKind, addDocument } from './documents.js';
import { moveProducer } from './hierarchy.js';
import { type Cover, recordCover } from './insurance.js';
import { levelNames } from './levels.js';
import { sendMessage } from './messages.js';
import { loadParameters } from './parameters.js';
import { checkAnswer, disclosuresFor, stepsFor, livePortal } from './portal.js';
import { syncTraining } from './training-providers.js';
import { type Bank, type Contact, changeBank, updateContact } from './people.js';
import { setContract } from './producers.js';
import { checkConditions, saveConditions } from './conditions.js';
import { closeWorkItem, openWorkItem } from './work-items.js';
import { openWorkflows, startWorkflows } from './workflows.js';

const hash = (token: string): string => createHash('sha256').update(token).digest('hex');

export interface OnboardingStep {
  readonly key: string;
  readonly label: string;
  readonly state: 'DONE' | 'WAITING' | 'TODO';
  readonly who: 'PRODUCER' | 'CARRIER';
  readonly detail: string;
  readonly help: string;
  /** Can be left for later. It never holds up a decision. */
  readonly optional: boolean;
  /** Set for a question the carrier added. */
  readonly input: 'TEXT' | 'YES_NO' | 'DATE' | null;
}

export interface OnboardingView {
  readonly id: string;
  readonly partyId: string;
  readonly status: string;
  readonly source: 'LINK' | 'INVITATION';
  readonly ownerId: string | null;
  readonly owner: string | null;
  readonly startedAt: string;
  readonly submittedAt: string | null;
  readonly decidedAt: string | null;
  readonly decisionReason: string | null;
  readonly daysOpen: number;
  /** Who has the ball, and the one thing they should do next. */
  readonly waitingOn: 'PRODUCER' | 'CARRIER' | 'NO_ONE';
  readonly nextAction: string;
  readonly name: string;
  readonly npn: string;
  readonly states: string[];
  readonly lines: ProductLine[];
  readonly kind: 'PERSON' | 'BUSINESS';
  readonly principal: string | null;
  readonly steps: OnboardingStep[];
  /** What a reviewer sent back and is still waiting for. */
  readonly corrections: Correction[];
}

/** What the invitation or a colleague set, used when the application is approved. */
export interface CaseTerms {
  readonly level?: string | undefined;
  readonly uplineId?: string | undefined;
  readonly plans?: Partial<Record<ProductLine, string>> | undefined;
}

/** One section a reviewer sent back, with what they need. */
export interface Correction {
  readonly step: string;
  readonly note: string;
}

interface CaseRow {
  id: string;
  party_id: string;
  status: string;
  requested_states: string[];
  requested_lines: ProductLine[];
  consent_at: string | null;
  signed_at: string | null;
  signed_name: string | null;
  signature_note: string | null;
  signature_review: 'NONE' | 'WAITING' | 'ACCEPTED';
  source: 'LINK' | 'INVITATION';
  owner_id: string | null;
  owner: string | null;
  started: string;
  submitted: string | null;
  decided: string | null;
  decision_reason: string | null;
  days: number;
  kind: 'PERSON' | 'BUSINESS';
  principal_name: string | null;
  principal_npn: string | null;
  details_at: string | null;
  terms: CaseTerms;
  corrections: Correction[];
  invited_name: string;
  name_confirmed_at: string | null;
  found: Record<string, string>;
  email: string | null;
  name: string;
  npn: string;
}

const CASE = `SELECT c.*, p.name, p.npn, p.kind, p.email, u.name AS owner, c.created_at::text AS started,
    c.submitted_at::text AS submitted, c.decided_at::text AS decided,
    floor(extract(epoch FROM coalesce(c.decided_at, now()) - c.created_at) / 86400)::int AS days
  FROM onboarding_case c JOIN party p ON p.id = c.party_id LEFT JOIN app_user u ON u.id = c.owner_id`;

/**
 * FIX-47: true when the invited name does not fit the license record, which may mean the wrong NPN.
 * Order, case, middle names and short forms such as Jon and Jonathan are not a difference.
 */
export const namesDiffer = (invited: string, found: string): boolean => {
  const parts = (text: string): string[] => text.toLowerCase().match(/[\p{L}\d]+/gu) ?? [];
  const known = parts(found);
  return (
    known.length > 0 &&
    parts(invited).some(
      (word) =>
        word.length > 1 && !known.some((other) => other.startsWith(word) || word.startsWith(other)),
    )
  );
};
const nameProblem = (row: CaseRow): { invited: string; found: string } | null =>
  namesDiffer(row.invited_name, row.found.name ?? '')
    ? { invited: row.invited_name, found: row.found.name ?? '' }
    : null;

/** ONB-1 to ONB-3: the NPN fills the profile, and a known NPN joins the existing record. */
export const startOnboarding = async (
  ctx: Ctx,
  ports: Ports,
  input: {
    readonly npn: string;
    /** Left out, the license lookup supplies it. */
    readonly name?: string | undefined;
    readonly email: string;
    readonly kind?: 'PERSON' | 'BUSINESS' | undefined;
    readonly principal?: { readonly name: string; readonly npn: string } | undefined;
    readonly states: readonly string[];
    readonly lines: readonly ProductLine[];
    /** The secret from an invitation, when the producer was invited. */
    readonly invitation?: string | undefined;
  },
): Promise<{ readonly id: string; readonly token: string }> => {
  const { tx } = ctx;
  const invitation = input.invitation ? await openInvitation(ctx, input.invitation) : null;
  const [known] = await tx.query<{ id: string; name: string; status: string }>(
    'SELECT id, name, status FROM party WHERE npn = $1',
    [input.npn],
  );
  // An application can change contact and bank details, so it never opens on someone already selling.
  if (known?.status === 'ACTIVE') {
    throw conflict('This NPN already sells with us. Sign in to ask for another state or product.');
  }
  if (known) {
    const [open] = await tx.query(
      "SELECT 1 FROM onboarding_case WHERE party_id = $1 AND status NOT IN ('APPROVED', 'DECLINED')",
      [known.id],
    );
    if (open)
      throw conflict('An application for this NPN is already open. Use the link you were given.');
  }
  let record: RegistryRecord | null = null;
  let failed = false;
  try {
    record = await ports.registry.find(input.npn, tx);
  } catch {
    failed = true;
  }
  const kind = input.kind ?? 'PERSON';
  const name = known?.name ?? ((input.name ?? '') || (record?.name ?? ''));
  const [party] = known
    ? [known]
    : await tx.query<{ id: string }>(
        `INSERT INTO party (kind, name, npn, email, status) VALUES ($1, $2, $3, $4, 'PROSPECT')
         RETURNING id`,
        [kind, name || `NPN ${input.npn}`, input.npn, input.email],
      );
  if (!party) throw new Error('The producer record was not created');
  if (failed) {
    // The applicant can carry on. Operations sees that the lookup must be repeated.
    await openWorkItem(ctx, {
      type: 'SYNC_FAILED',
      title: `License lookup failed: ${name || input.npn}`,
      detail: 'Refresh the licenses on the producer page.',
      subject: ['party', party.id],
      blocksProducer: true,
    });
  }
  if (record) {
    await tx.query('UPDATE party SET synced_at = now(), sync_source = $2 WHERE id = $1', [
      party.id,
      ports.registry.source,
    ]);
  }
  for (const license of record?.licenses ?? []) {
    await tx.query(
      `INSERT INTO license (party_id, state, number, line_of_authority, status, effective_from, expires_on)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (tenant_id, party_id, state, line_of_authority)
       DO UPDATE SET status = EXCLUDED.status, expires_on = EXCLUDED.expires_on, checked_at = now()`,
      [
        party.id,
        license.state,
        license.number,
        license.lineOfAuthority,
        license.status,
        license.effectiveFrom,
        license.expiresOn,
      ],
    );
  }
  await syncTraining(ctx, ports, { id: party.id, npn: input.npn });
  const token = randomBytes(24).toString('base64url');
  const [created] = await tx.query<{ id: string }>(
    `INSERT INTO onboarding_case (access_hash, party_id, status, requested_states, requested_lines, source,
       principal_name, principal_npn, found, terms, invited_name)
     VALUES ($1, $2, 'IN_PROGRESS', $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
    [
      hash(token),
      party.id,
      input.states,
      input.lines,
      invitation ? 'INVITATION' : 'LINK',
      input.principal?.name ?? null,
      input.principal?.npn ?? null,
      JSON.stringify({ name: record?.name ?? '', ...record?.contact }),
      JSON.stringify(invitation?.terms ?? {}),
      invitation?.name ?? '',
    ],
  );
  if (!created) throw new Error('The case was not created');
  if (invitation) {
    await tx.query('UPDATE invitation SET case_id = $2 WHERE id = $1', [invitation.id, created.id]);
  }
  await audit(ctx, {
    action: 'ONBOARDING_STARTED',
    subject: ['party', party.id],
    summary: `Application started. ${record?.licenses.length ?? 0} licenses found.`,
  });
  await sendMessage(ctx, ports, {
    partyId: party.id,
    subject: 'Your application is saved',
    body: 'You can stop and come back on any device. Ask for a new link on the application page if you lose yours.',
  });
  if (record && record.regulatoryActions.length > 0) {
    // Held as a finding, so nothing moves on until operations decides (LIC-9).
    await tx.query(
      `INSERT INTO credential_check (party_id, kind, result, detail) VALUES ($1, 'BACKGROUND', 'REVIEW', $2)
       ON CONFLICT (tenant_id, party_id, kind)
       DO UPDATE SET result = 'REVIEW', detail = EXCLUDED.detail, updated_at = now()`,
      [party.id, record.regulatoryActions.join('; ')],
    );
    await openWorkItem(ctx, {
      type: 'COMPLIANCE_REVIEW',
      title: `Regulatory action: ${name || input.npn}`,
      detail: record.regulatoryActions.join('; '),
      subject: ['party', party.id],
      blocksProducer: true,
    });
  }
  return { id: created.id, token };
};

const buildSteps = async (ctx: Ctx, row: CaseRow): Promise<OnboardingStep[]> => {
  const { tx } = ctx;
  const licenses = await tx.query<{ state: string }>(
    "SELECT DISTINCT state FROM license WHERE party_id = $1 AND status = 'ACTIVE' ORDER BY state",
    [row.party_id],
  );
  const licensed = new Set(licenses.map((license) => license.state));
  const missingStates = row.requested_states.filter((state) => !licensed.has(state));
  const checks = new Map(
    (
      await tx.query<{ kind: string; result: string; limit_amount: string | null }>(
        'SELECT kind, result, limit_amount FROM credential_check WHERE party_id = $1',
        [row.party_id],
      )
    ).map((check) => [check.kind, check]),
  );
  const courses = await tx.query<{ course: string; done: boolean; sent: boolean }>(
    `SELECT DISTINCT r.course,
            EXISTS (SELECT 1 FROM training_record t
                    WHERE t.party_id = $1 AND t.course = r.course AND t.verified) AS done,
            EXISTS (SELECT 1 FROM training_record t
                    WHERE t.party_id = $1 AND t.course = r.course) AS sent
     FROM training_rule r
     WHERE r.product_line = ANY($2) AND (r.state IS NULL OR r.state = ANY($3)) ORDER BY 1`,
    [row.party_id, row.requested_lines, row.requested_states],
  );
  const missingCourses = courses.filter((course) => !course.sent).map((course) => course.course);
  const unproven = courses
    .filter((course) => course.sent && !course.done)
    .map((course) => course.course);
  const checked = (['BACKGROUND', 'SANCTIONS'] as const).every(
    (kind) => checks.get(kind)?.result === 'CLEAR',
  );
  const insurance = checks.get('INSURANCE');
  const portal = await livePortal(ctx);
  const disclosed = new Set(
    (
      await tx.query<{ question_key: string }>(
        'SELECT question_key FROM onboarding_disclosure WHERE case_id = $1',
        [row.id],
      )
    ).map((item) => item.question_key),
  );
  const undisclosed = disclosuresFor(portal, {
    states: row.requested_states,
    lines: row.requested_lines,
    kind: row.kind,
  }).filter((item) => !disclosed.has(item.key)).length;
  const [taxForm] = await tx.query<{ status: string; reason: string | null }>(
    `SELECT status, reason FROM document WHERE party_id = $1 AND kind = 'W9' AND status <> 'REPLACED'
     ORDER BY uploaded_at DESC LIMIT 1`,
    [row.party_id],
  );
  const [method] = await tx.query<{ ending: string }>(
    'SELECT account_last4 AS ending FROM payment_method WHERE party_id = $1 AND ended_at IS NULL AND is_main',
    [row.party_id],
  );
  const builtIn: (Omit<OnboardingStep, 'help' | 'input' | 'optional'> & {
    readonly optional?: boolean;
  })[] = [
    {
      key: 'licenses',
      label: 'Licenses',
      who: 'PRODUCER',
      state: missingStates.length === 0 && row.requested_states.length > 0 ? 'DONE' : 'TODO',
      detail:
        missingStates.length === 0 && row.requested_states.length > 0
          ? `Active in ${row.requested_states.join(', ')}.`
          : row.requested_states.length === 0
            ? 'Choose where you want to sell.'
            : `No active license found in ${missingStates.join(', ')}. Get licensed there first, or take it off your application.`,
    },
    {
      key: 'details',
      label: 'Your details',
      who: 'PRODUCER',
      state: row.details_at ? 'DONE' : 'TODO',
      detail: row.details_at ? 'Confirmed.' : 'Check your contact details.',
    },
    {
      key: 'background',
      label: 'Background questions',
      who: 'PRODUCER',
      state: undisclosed === 0 ? 'DONE' : 'TODO',
      detail: undisclosed === 0 ? 'Answered.' : 'Answer each question.',
    },
    {
      key: 'tax',
      label: 'W-9 tax form',
      who: taxForm?.status === 'WAITING' ? 'CARRIER' : 'PRODUCER',
      state:
        taxForm?.status === 'ACCEPTED'
          ? 'DONE'
          : taxForm?.status === 'WAITING'
            ? 'WAITING'
            : 'TODO',
      detail:
        taxForm?.status === 'REJECTED'
          ? `Add it again: ${taxForm.reason ?? ''}`
          : taxForm?.status === 'ACCEPTED'
            ? 'Checked.'
            : taxForm
              ? 'Added. The carrier is checking it.'
              : 'Add your signed W-9.',
    },
    {
      key: 'payment',
      label: 'Bank account',
      who: 'PRODUCER',
      optional: true,
      state: method ? 'DONE' : 'TODO',
      detail: method
        ? `Account ending ${method.ending}.`
        : 'You can add this later. We need it before your first payment.',
    },
    {
      key: 'consent',
      label: 'Background check consent',
      who: 'PRODUCER',
      state: row.consent_at ? 'DONE' : 'TODO',
      detail: row.consent_at ? 'Consent given.' : 'Read the disclosure and give your consent.',
    },
    {
      key: 'checks',
      label: 'Background and sanctions checks',
      who: 'CARRIER',
      state: checked ? 'DONE' : row.consent_at ? 'WAITING' : 'TODO',
      detail: !row.consent_at
        ? 'Starts when you give consent.'
        : checked
          ? 'Complete.'
          : 'The carrier is reviewing the result.',
    },
    {
      key: 'insurance',
      label: 'Errors and omissions cover',
      who: 'PRODUCER',
      state:
        insurance?.result === 'CLEAR'
          ? 'DONE'
          : insurance?.result === 'REVIEW'
            ? 'WAITING'
            : 'TODO',
      detail:
        insurance?.result === 'CLEAR'
          ? 'Checked.'
          : insurance?.result === 'REVIEW'
            ? 'Waiting for review. We compare it with your certificate.'
            : 'Add your certificate.',
    },
    {
      key: 'training',
      label: 'Required training',
      who: missingCourses.length === 0 && unproven.length > 0 ? 'CARRIER' : 'PRODUCER',
      state: missingCourses.length > 0 ? 'TODO' : unproven.length > 0 ? 'WAITING' : 'DONE',
      detail:
        missingCourses.length > 0
          ? `Still to do: ${missingCourses.join(', ')}.`
          : unproven.length > 0
            ? `We are checking this with the provider: ${unproven.join(', ')}.`
            : courses.length > 0
              ? `Finished: ${courses.map((item) => item.course).join(', ')}.`
              : 'Nothing is needed for these products.',
    },
    {
      key: 'signature',
      label: 'Contract signature',
      who: row.signed_at && row.signature_review === 'WAITING' ? 'CARRIER' : 'PRODUCER',
      state: !row.signed_at ? 'TODO' : row.signature_review === 'WAITING' ? 'WAITING' : 'DONE',
      detail: !row.signed_at
        ? 'Review and sign the producer contract.'
        : row.signature_review === 'WAITING'
          ? `Signed as ${row.signed_name ?? ''}. The carrier is checking the name.`
          : 'Signed.',
    },
  ];
  const answers = new Map(
    (
      await tx.query<{ question_key: string; answer: string }>(
        'SELECT question_key, answer FROM onboarding_answer WHERE case_id = $1',
        [row.id],
      )
    ).map((item) => [item.question_key, item.answer]),
  );
  const sentBack = new Map(row.corrections.map(({ step, note }) => [step, note]));
  // The carrier chooses the order, the words and any extra questions (ONB-4).
  return stepsFor(portal, { lines: row.requested_lines, kind: row.kind })
    .flatMap((item): OnboardingStep[] => {
      const shared = { label: item.label, help: item.help, input: item.input, optional: false };
      if (item.kind === 'QUESTION') {
        const answer = answers.get(item.key);
        return [
          {
            ...shared,
            key: item.key,
            who: 'PRODUCER',
            state: answer === undefined ? 'TODO' : 'DONE',
            detail: answer ?? 'Please answer this.',
          },
        ];
      }
      const found = builtIn.find((candidate) => candidate.key === item.key);
      return found ? [{ ...shared, ...found, label: item.label }] : [];
    })
    .map((step) => {
      const note = sentBack.get(step.key);
      return note === undefined
        ? step
        : { ...step, state: 'TODO', who: 'PRODUCER', optional: false, detail: note };
    });
};

const CLOSED = new Set(['APPROVED', 'DECLINED']);

const nextFor = (
  row: CaseRow,
  steps: readonly OnboardingStep[],
): Pick<OnboardingView, 'waitingOn' | 'nextAction'> => {
  if (row.status === 'APPROVED') return { waitingOn: 'NO_ONE', nextAction: 'Nothing. Approved.' };
  if (row.status === 'DECLINED') return { waitingOn: 'NO_ONE', nextAction: 'Nothing. Closed.' };
  const theirs = steps.find(
    (step) => step.state === 'TODO' && step.who === 'PRODUCER' && !step.optional,
  );
  if (theirs && row.corrections.length > 0)
    return { waitingOn: 'PRODUCER', nextAction: `Needs a correction: ${theirs.label}` };
  if (theirs) return { waitingOn: 'PRODUCER', nextAction: theirs.label };
  const ours = steps.find((step) => step.state !== 'DONE' && !step.optional);
  return { waitingOn: 'CARRIER', nextAction: ours ? ours.label : 'Approve the application' };
};

const toView = async (ctx: Ctx, row: CaseRow): Promise<OnboardingView> => {
  const steps = await buildSteps(ctx, row);
  return { ...describe(row), ...nextFor(row, steps), steps };
};

const describe = (row: CaseRow): Omit<OnboardingView, 'steps' | 'waitingOn' | 'nextAction'> => ({
  id: row.id,
  partyId: row.party_id,
  source: row.source,
  ownerId: row.owner_id,
  owner: row.owner,
  startedAt: row.started,
  submittedAt: row.submitted,
  decidedAt: row.decided,
  decisionReason: row.decision_reason,
  daysOpen: row.days,
  status: row.status,
  name: row.name,
  npn: row.npn,
  states: row.requested_states,
  lines: row.requested_lines,
  kind: row.kind,
  principal: row.principal_name,
  corrections: row.corrections,
});

export const byToken = async (ctx: Ctx, token: string): Promise<CaseRow> => {
  const [row] = await ctx.tx.query<CaseRow>(
    `${CASE} WHERE c.access_hash = $1 OR c.resume_hash = $1`,
    [hash(token)],
  );
  if (!row) throw notFound('That application');
  return row;
};

/** What an applicant sees of their own application. Findings, owners and notes are never in it. */
export const viewByToken = async (ctx: Ctx, token: string) => {
  const row = await byToken(ctx, token);
  const { ownerId: _owner, owner: _name, decisionReason: _why, ...view } = await toView(ctx, row);
  const [party] = await ctx.tx.query<Record<string, string | null>>(
    `SELECT email, phone, address_line AS "addressLine", city, home_state AS "homeState",
            postal_code AS "postalCode", contact_by AS "contactBy", mailing_address AS "mailingAddress",
            tax_id_last4 AS "taxIdEnding" FROM party WHERE id = $1`,
    [row.party_id],
  );
  const found = (
    await ctx.tx.query<{ found: Record<string, string>; signed_name: string | null }>(
      'SELECT found, signed_name FROM onboarding_case WHERE id = $1',
      [row.id],
    )
  )[0];
  const licenses = await ctx.tx.query<{ state: string; authority: string; expiresOn: string }>(
    `SELECT state, line_of_authority AS authority, expires_on AS "expiresOn" FROM license
     WHERE party_id = $1 AND status = 'ACTIVE' ORDER BY state, line_of_authority`,
    [row.party_id],
  );
  const { review_days: reviewDays } = await loadParameters(ctx);
  const [account] = await ctx.tx.query('SELECT 1 FROM app_user WHERE party_id = $1', [
    row.party_id,
  ]);
  return {
    ...view,
    contact: party ?? {},
    found: found?.found ?? {},
    licenses,
    questions: disclosuresFor(await livePortal(ctx), {
      states: row.requested_states,
      lines: row.requested_lines,
      kind: row.kind,
    }),
    disclosures: await ctx.tx.query(
      'SELECT question_key AS key, answer, explanation, details FROM onboarding_disclosure WHERE case_id = $1',
      [row.id],
    ),
    answers: await ctx.tx.query(
      'SELECT question_key AS key, question, answer FROM onboarding_answer WHERE case_id = $1',
      [row.id],
    ),
    training: await ctx.tx.query(
      `SELECT course, provider, completed_on::text AS "completedOn", verified, source FROM training_record
       WHERE party_id = $1 ORDER BY completed_on DESC`,
      [row.party_id],
    ),
    taxIdEnding: party?.taxIdEnding ?? null,
    cover:
      (
        await ctx.tx.query(
          `SELECT detail AS carrier, limit_amount::text AS "limit", expires_on AS "expiresOn" FROM credential_check
         WHERE party_id = $1 AND kind = 'INSURANCE' AND result <> 'PENDING'`,
          [row.party_id],
        )
      )[0] ?? null,
    signedName: found?.signed_name ?? null,
    signer: signerOf(row),
    nameProblem: row.name_confirmed_at ? null : nameProblem(row),
    contract: contractText(row, null, ctx.today, await describeTerms(ctx, row)),
    terms: await describeTerms(ctx, row),
    stages: await stagesFor(ctx, row),
    expectBy: row.submitted ? plusWorkingDays(row.submitted.slice(0, 10), reviewDays) : null,
    reviewDays,
    outcome: row.status === 'APPROVED' ? await outcomeFor(ctx, row) : [],
    hasSignIn: account !== undefined,
  };
};
export type ApplicantView = Awaited<ReturnType<typeof viewByToken>>;

/** What was agreed, in words. Anything not set yet is null. */
const describeTerms = async (ctx: Ctx, row: CaseRow) => {
  const names = await levelNames(ctx);
  const code = row.terms.level ?? startingLevel(row.kind);
  const [upline] = row.terms.uplineId
    ? await ctx.tx.query<{ name: string }>('SELECT name FROM party WHERE id = $1', [
        row.terms.uplineId,
      ])
    : [];
  const plans = await ctx.tx.query<{ code: string; name: string }>(
    'SELECT code, name FROM commission_plan',
  );
  return {
    level: names[code] ?? code,
    // Nothing is paid early until the carrier sets it on the contract.
    advance: 'Commission is paid as it is earned. Nothing is paid early.',
    upline: upline?.name ?? null,
    plans: row.requested_lines.map((line) => ({
      line: LINE_LABELS[line],
      plan: plans.find((plan) => plan.code === row.terms.plans?.[line])?.name ?? null,
    })),
  };
};
const startingLevel = (kind: 'PERSON' | 'BUSINESS'): string =>
  kind === 'BUSINESS' ? 'GA' : 'STREET';

/** FIX-23: says what really happened in each state, never that something was filed when it was not. */
const outcomeFor = async (ctx: Ctx, row: CaseRow): Promise<{ state: string; text: string }[]> => {
  const filings = await ctx.tx.query<{ state: string; status: string }>(
    'SELECT state, status FROM appointment WHERE party_id = $1',
    [row.party_id],
  );
  const result = [];
  for (const state of row.requested_states) {
    const own = filings.filter((filing) => filing.state === state);
    const { rule } = await stateRule(ctx, state);
    result.push({
      state,
      text: own.some((filing) => filing.status === 'ACTIVE')
        ? 'You are appointed and can sell.'
        : own.some((filing) => filing.status === 'PENDING')
          ? 'Your appointment is with the state. Wait for it before you sell.'
          : rule === 'NONE'
            ? 'No appointment is needed. You can sell.'
            : rule === 'FIRST_BUSINESS'
              ? 'You can sell. We file your appointment with your first sale.'
              : 'We still have to file your appointment. Wait for it before you sell.',
    });
  }
  return result;
};

/** Open applications first, then the latest closed ones. */
export const listCases = async (ctx: Ctx, all = false): Promise<OnboardingView[]> => {
  const rows = await ctx.tx.query<CaseRow>(
    `${CASE} WHERE $1 OR c.status NOT IN ('APPROVED', 'DECLINED')
     ORDER BY (c.status IN ('APPROVED', 'DECLINED')), c.created_at DESC LIMIT 300`,
    [all],
  );
  const views: OnboardingView[] = [];
  for (const row of rows) {
    // A closed application is history, so today's rules are not run against it.
    views.push(
      CLOSED.has(row.status)
        ? { ...describe(row), ...nextFor(row, []), steps: [] }
        : await toView(ctx, row),
    );
  }
  return views;
};

const caseById = async (ctx: Ctx, id: string): Promise<CaseRow> => {
  const [row] = await ctx.tx.query<CaseRow>(`${CASE} WHERE c.id = $1`, [id]);
  if (!row) throw notFound('That application');
  return row;
};

export interface Stage {
  readonly key: string;
  readonly label: string;
  readonly at: string | null;
  readonly state: 'DONE' | 'CURRENT' | 'AHEAD';
}

const stagesFor = async (ctx: Ctx, row: CaseRow): Promise<Stage[]> => {
  const [dates] = await ctx.tx.query<{
    invited: string | null;
    synced: string | null;
    checks: string | null;
    filed: string | null;
  }>(
    `SELECT (SELECT invited_at::text FROM invitation WHERE case_id = $1) AS invited,
            (SELECT synced_at::text FROM party WHERE id = $2) AS synced,
            (SELECT min(f.created_at)::text FROM appointment_filing f JOIN onboarding_case o ON o.id = $1
             WHERE f.party_id = $2 AND f.action = 'APPOINT' AND f.created_at < coalesce(o.decided_at, now())) AS filed,
            (SELECT CASE WHEN count(*) FILTER (WHERE result = 'CLEAR') = 2 THEN max(updated_at)::text END
             FROM credential_check WHERE party_id = $2 AND kind IN ('BACKGROUND', 'SANCTIONS')) AS checks`,
    [row.id, row.party_id],
  );
  const done: (readonly [key: string, label: string, at: string | null])[] = [
    ...(row.source === 'INVITATION'
      ? [['invited', 'Invited', dates?.invited ?? null] as const]
      : []),
    ['started', 'Started', row.started],
    ['licenses', 'License lookup', dates?.synced ? row.started : null],
    ['submitted', 'Producer steps', row.submitted],
    [
      'checks',
      'Background check',
      row.status === 'APPROVED' ? (dates?.checks ?? row.decided) : (dates?.checks ?? null),
    ],
    ...(dates?.filed ? [['filed', 'Pre-appointment', dates.filed] as const] : []),
    ['decided', row.status === 'DECLINED' ? 'Closed' : 'Approval', row.decided],
    ['active', 'Active', row.status === 'APPROVED' ? row.decided : null],
  ];
  const current = CLOSED.has(row.status) ? -1 : done.findIndex(([, , at]) => at === null);
  return done.map(([key, label, at], index) => ({
    key,
    label,
    at,
    state: at ? 'DONE' : index === current ? 'CURRENT' : 'AHEAD',
  }));
};

export interface CaseDetail extends OnboardingView {
  readonly terms: CaseTerms;
  readonly disclosures: object[];
  /** Why automatic approval would not go through, or an empty list. */
  readonly needsPerson: string[];
  /** The invitation and the license record name different people. */
  readonly nameProblem: { readonly invited: string; readonly found: string } | null;
  readonly nameConfirmed: boolean;
  /** Set while a signature in another name waits for a decision. */
  readonly signature: {
    readonly signed: string;
    readonly legal: string;
    readonly reason: string;
  } | null;
  readonly stages: Stage[];
  readonly answers: { readonly question: string; readonly answer: string }[];
}

/** ONB-15: one application, with where it stands and when each stage was reached. */
export const getCase = async (ctx: Ctx, id: string): Promise<CaseDetail> => {
  const row = await caseById(ctx, id);
  const view = await toView(ctx, row);
  return {
    ...view,
    stages: await stagesFor(ctx, row),
    terms: row.terms,
    nameProblem: nameProblem(row),
    nameConfirmed: row.name_confirmed_at !== null,
    signature:
      row.signature_review === 'WAITING'
        ? {
            signed: row.signed_name ?? '',
            legal: signerOf(row),
            reason: row.signature_note ?? '',
          }
        : null,
    disclosures: await ctx.tx.query(
      `SELECT question, answer, CASE WHEN $2 THEN explanation ELSE '' END AS explanation,
              CASE WHEN $2 THEN details ELSE '{}' END AS details
       FROM onboarding_disclosure WHERE case_id = $1 ORDER BY question_key`,
      [id, seesSensitive(ctx)],
    ),
    needsPerson: CLOSED.has(row.status) ? [] : await reasonsForPerson(ctx, row),
    answers: await ctx.tx.query(
      'SELECT question, answer FROM onboarding_answer WHERE case_id = $1 ORDER BY question',
      [id],
    ),
  };
};

export const assignCase = async (ctx: Ctx, id: string, ownerId: string): Promise<void> => {
  const row = await caseById(ctx, id);
  const [owner] = await ctx.tx.query<{ name: string }>(
    "SELECT name FROM app_user WHERE id = $1 AND role = 'OPERATIONS'",
    [ownerId],
  );
  if (!owner) throw notFound('That person');
  await ctx.tx.query('UPDATE onboarding_case SET owner_id = $2 WHERE id = $1', [id, ownerId]);
  await audit(ctx, {
    action: 'APPLICATION_ASSIGNED',
    subject: ['party', row.party_id],
    summary: `Application given to ${owner.name}`,
    before: { owner: row.owner },
    after: { owner: owner.name },
  });
};

/** Closes an open application and tells the producer why. They can apply again later. */
export const closeCase = async (
  ctx: Ctx,
  ports: Ports,
  id: string,
  reason: string,
): Promise<void> => {
  const row = await caseById(ctx, id);
  if (CLOSED.has(row.status)) throw conflict('This application is already closed.');
  await ctx.tx.query(
    `UPDATE onboarding_case SET status = 'DECLINED', decided_at = now(), updated_at = now(),
       decision_reason = $2 WHERE id = $1`,
    [id, reason],
  );
  await closeWorkItem(ctx, 'ONBOARDING_REVIEW', id, 'Closed');
  // A new application checks them again, so nothing about this one is left to decide.
  for (const type of [
    'COMPLIANCE_REVIEW',
    'CREDENTIAL',
    'SYNC_FAILED',
    'INSURANCE_REVIEW',
  ] as const)
    await closeWorkItem(ctx, type, row.party_id, 'Application closed');
  await audit(ctx, {
    action: 'ONBOARDING_CLOSED',
    subject: ['party', row.party_id],
    summary: `Application closed: ${reason}`,
    before: { status: row.status },
    after: { status: 'DECLINED' },
  });
  await sendMessage(ctx, ports, {
    partyId: row.party_id,
    subject: 'Your application was closed',
    body: reason,
  });
};

const INVITATION_DAYS = 30;

export interface Invitation {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly invitedBy: string;
  readonly invitedAt: string;
  readonly expiresOn: string;
  readonly caseId: string | null;
  readonly state: 'WAITING' | 'STARTED' | 'EXPIRED' | 'WITHDRAWN';
}

export const listInvitations = (ctx: Ctx): Promise<Invitation[]> =>
  ctx.tx.query<Invitation>(
    `SELECT id, email, name, invited_by AS "invitedBy", invited_at::text AS "invitedAt",
            expires_on AS "expiresOn", case_id AS "caseId",
            CASE WHEN withdrawn_at IS NOT NULL THEN 'WITHDRAWN' WHEN case_id IS NOT NULL THEN 'STARTED'
                 WHEN expires_on < $1 THEN 'EXPIRED' ELSE 'WAITING' END AS state
     FROM invitation ORDER BY invited_at DESC LIMIT 200`,
    [ctx.today],
  );

const openInvitation = async (
  ctx: Ctx,
  token: string,
): Promise<{ id: string; email: string; name: string; terms: CaseTerms }> => {
  const [row] = await ctx.tx.query<{ id: string; email: string; name: string; terms: CaseTerms }>(
    `SELECT id, email, name, terms FROM invitation WHERE token_hash = $1 AND case_id IS NULL
       AND withdrawn_at IS NULL AND expires_on >= $2 FOR UPDATE`,
    [hash(token), ctx.today],
  );
  if (!row) throw conflict('This invitation has been used or has ended. Ask for a new one.');
  return row;
};
export const readInvitation = async (ctx: Ctx, token: string) => {
  const { email, name } = await openInvitation(ctx, token);
  return { email, name };
};

/** ONB-1: a link that only works once. The secret is shown now and never stored. */
export const invite = async (
  ctx: Ctx,
  ports: Ports,
  person: {
    readonly email: string;
    readonly name: string;
    readonly terms?: CaseTerms | undefined;
    /** Set when an agency invites its own producers. */
    readonly agencyId?: string | undefined;
  },
): Promise<{ readonly path: string }> => {
  const email = person.email.toLowerCase();
  const [open] = await ctx.tx.query(
    `SELECT 1 FROM invitation WHERE lower(email) = $1 AND case_id IS NULL AND withdrawn_at IS NULL
       AND expires_on >= $2`,
    [email, ctx.today],
  );
  if (open) throw conflict(`${email} already has an open invitation.`);
  const [tenant] = await ctx.tx.query<{ slug: string; name: string }>(
    'SELECT slug, name FROM tenant',
  );
  const token = randomBytes(24).toString('base64url');
  const [row] = await ctx.tx.query<{ id: string }>(
    `INSERT INTO invitation (email, name, token_hash, invited_by, expires_on, terms, agency_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [
      email,
      person.name,
      hash(token),
      ctx.actor.name,
      addDays(ctx.today, INVITATION_DAYS),
      JSON.stringify(person.terms ?? {}),
      person.agencyId ?? null,
    ],
  );
  // The secret sits after the #, so it never reaches a server log or another site.
  const path = `/portal/apply/${tenant?.slug ?? ''}#invite=${token}`;
  await sendMessage(ctx, ports, {
    partyId: null,
    to: email,
    subject: `${tenant?.name ?? ''} invites you to apply`,
    body: `Open your link within ${INVITATION_DAYS} days to start.`,
  });
  await audit(ctx, {
    action: 'INVITED',
    subject: ['invitation', row?.id ?? ''],
    summary: `Invited ${email}`,
  });
  return { path };
};

export interface InvitedRow {
  readonly line: number;
  readonly email: string;
  readonly path: string | null;
  readonly problem: string | null;
}

/** Many at once from a file. A bad row is listed with its reason and stops no other row. */
export const inviteMany = async (
  ctx: Ctx,
  ports: Ports,
  rows: readonly { readonly line: number; readonly row: Readonly<Record<string, string>> }[],
): Promise<InvitedRow[]> => {
  const results: InvitedRow[] = [];
  for (const { line, row } of rows) {
    const email = row.email ?? '';
    const base = { line, email, path: null };
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      results.push({ ...base, problem: 'That is not a full email address.' });
      continue;
    }
    try {
      const { path } = await invite(ctx, ports, { email, name: row.name ?? '' });
      results.push({ line, email, path, problem: null });
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      results.push({ ...base, problem: error.message });
    }
  }
  return results;
};

export const withdrawInvitation = async (ctx: Ctx, id: string): Promise<void> => {
  const [row] = await ctx.tx.query<{ email: string }>(
    'UPDATE invitation SET withdrawn_at = now() WHERE id = $1 AND case_id IS NULL AND withdrawn_at IS NULL RETURNING email',
    [id],
  );
  if (!row) throw notFound('An open invitation');
  await audit(ctx, {
    action: 'INVITATION_WITHDRAWN',
    subject: ['invitation', id],
    summary: `Withdrew the invitation to ${row.email}`,
  });
};

/** Asked only after a yes. */
export interface DisclosureDetails {
  readonly on: string;
  readonly state: string;
  readonly outcome: string;
}

export type OnboardingAnswer =
  | { readonly step: 'consent'; readonly agreed: true }
  | {
      readonly step: 'request';
      readonly states: readonly string[];
      readonly lines: readonly ProductLine[];
    }
  | ({
      readonly step: 'details';
      readonly name: string;
      /** An agency's federal tax ID. Kept sealed, and shown only by its last four digits. */
      readonly taxId?: string | undefined;
    } & Contact)
  | {
      readonly step: 'background';
      readonly answers: readonly {
        readonly key: string;
        readonly yes: boolean;
        readonly explanation: string;
        readonly details?: DisclosureDetails | undefined;
      }[];
    }
  | ({ readonly step: 'payment' } & Bank)
  | ({ readonly step: 'insurance' } & Cover)
  | {
      readonly step: 'training';
      readonly course: string;
      readonly completedOn: string;
      readonly provider: string;
    }
  /** They say the license record is theirs, although the invitation used another name. */
  | { readonly step: 'name'; readonly mine: true }
  | {
      readonly step: 'signature';
      readonly signedName: string;
      /** Why the name differs from the application, such as a marriage. */
      readonly nameReason?: string | undefined;
      readonly initials?: string | undefined;
      /** A drawn signature, or a picture of one. */
      readonly picture?:
        | { readonly kind: 'DRAWN' | 'IMAGE'; readonly mediaType: string; readonly base64: string }
        | undefined;
    }
  | { readonly step: 'question'; readonly key: string; readonly answer: string };

/** Saves one step, then moves the case on if nothing is left (ONB-7, ONB-10). */
export const answerStep = async (
  ctx: Ctx,
  ports: Ports,
  token: string,
  answer: OnboardingAnswer,
): Promise<ApplicantView> => {
  const { tx } = ctx;
  const row = await byToken(ctx, token);
  if (row.status !== 'IN_PROGRESS') throw conflict('This application is with the carrier now.');
  // What was signed for stays as it was. Papers that were turned down can still be replaced.
  const key =
    answer.step === 'question' ? answer.key : answer.step === 'request' ? 'licenses' : answer.step;
  const asked = row.corrections.some((item) => item.step === key);
  if (
    row.signed_at &&
    !asked &&
    !['insurance', 'training', 'payment', 'signature'].includes(answer.step)
  ) {
    throw conflict('You have signed. Contact the carrier to change this.');
  }
  switch (answer.step) {
    case 'name':
      await tx.query('UPDATE onboarding_case SET name_confirmed_at = now() WHERE id = $1', [
        row.id,
      ]);
      break;
    case 'request':
      await tx.query(
        'UPDATE onboarding_case SET requested_states = $2, requested_lines = $3 WHERE id = $1',
        [row.id, answer.states, answer.lines],
      );
      break;
    case 'details': {
      const { step: _step, name, taxId, ...contact } = answer;
      if (row.kind === 'BUSINESS') await keepTaxId(ctx, ports, row, taxId ?? '');
      await tx.query('UPDATE party SET name = $2 WHERE id = $1', [row.party_id, name]);
      await updateContact(ctx, row.party_id, contact);
      await tx.query('UPDATE onboarding_case SET details_at = now() WHERE id = $1', [row.id]);
      break;
    }
    case 'background':
      await saveDisclosures(ctx, row, answer.answers);
      break;
    case 'payment': {
      const { step: _step, ...bank } = answer;
      await changeBank(ctx, ports, row.party_id, bank);
      break;
    }
    case 'consent': {
      if (row.consent_at) break;
      await tx.query('UPDATE onboarding_case SET consent_at = now() WHERE id = $1', [row.id]);
      await screen(ctx, ports, { id: row.party_id, npn: row.npn, name: row.name });
      break;
    }
    case 'insurance':
      await recordCover(ctx, { id: row.party_id, name: row.name }, answer);
      break;
    case 'training':
      // TRN-7: a producer's own word never clears them. The carrier or provider verifies it.
      await tx.query(
        `INSERT INTO training_record (party_id, course, provider, completed_on, verified)
         VALUES ($1, $2, $3, $4, false)`,
        [row.party_id, answer.course, answer.provider, answer.completedOn],
      );
      await openWorkItem(ctx, {
        type: 'CREDENTIAL',
        title: `Verify training: ${row.name}`,
        detail: `${answer.course}, ${answer.provider}, completed ${formatDate(answer.completedOn)}`,
        subject: ['party', row.party_id],
        blocksProducer: true,
      });
      break;
    case 'question': {
      const { label } = checkAnswer(await livePortal(ctx), answer.key, answer.answer);
      await tx.query(
        `INSERT INTO onboarding_answer (case_id, question_key, question, answer) VALUES ($1, $2, $3, $4)
         ON CONFLICT (case_id, question_key) DO UPDATE SET answer = EXCLUDED.answer`,
        [row.id, answer.key, label, answer.answer],
      );
      break;
    }
    case 'signature': {
      const open = (await buildSteps(ctx, row)).filter(
        (step) =>
          step.who === 'PRODUCER' &&
          step.state === 'TODO' &&
          !step.optional &&
          step.key !== 'signature' &&
          step.key !== 'training',
      );
      if (open.length > 0)
        throw conflict(`Finish this first: ${open.map((step) => step.label).join(', ')}.`);
      const { legal, differs } = checkSignature(row, answer);
      await tx.query(
        `UPDATE onboarding_case SET signed_name = $2, signed_at = now(), signature_kind = $3, initials = $4,
           signature_review = $5, signature_note = $6 WHERE id = $1`,
        [
          row.id,
          answer.signedName,
          answer.picture?.kind ?? 'TYPED',
          answer.initials ?? null,
          differs ? 'WAITING' : 'NONE',
          differs ? answer.nameReason : null,
        ],
      );
      if (differs)
        await openWorkItem(ctx, {
          type: 'SIGNATURE_REVIEW',
          title: `Check the signature: ${row.name}`,
          detail: `Signed as ${answer.signedName}. The application is for ${legal}. They say: ${answer.nameReason ?? ''}`,
          subject: ['onboarding_case', row.id],
          blocksProducer: true,
          dueInDays: 1,
        });
      else await closeWorkItem(ctx, 'SIGNATURE_REVIEW', row.id, 'Signed again');
      if (answer.picture) {
        await addDocument(ctx, ports, {
          partyId: row.party_id,
          kind: 'SIGNATURE',
          name: `Signature, ${row.name}.${answer.picture.mediaType === 'image/png' ? 'png' : 'jpg'}`,
          mediaType: answer.picture.mediaType,
          contents: Buffer.from(answer.picture.base64, 'base64'),
          accepted: true,
        });
      }
      await addDocument(ctx, ports, {
        partyId: row.party_id,
        kind: 'SIGNED_CONTRACT',
        name: `Producer contract, ${row.name}.txt`,
        mediaType: 'text/plain',
        contents: Buffer.from(contractText(row, answer, ctx.today, await describeTerms(ctx, row))),
        accepted: true,
      });
      break;
    }
  }
  await audit(ctx, {
    action: 'ONBOARDING_STEP',
    subject: ['party', row.party_id],
    summary: `Completed: ${answer.step}`,
  });
  if (asked) await settleCorrection(ctx, row, key);
  await advanceCase(ctx, ports, row.party_id);
  return viewByToken(ctx, token);
};

/** Who has to sign: the applicant, or an agency's principal. */
const signerOf = (row: CaseRow): string =>
  row.kind === 'BUSINESS' ? (row.principal_name ?? row.name) : row.name;

/**
 * FIX-48: the name must be the signer's own. Another name is taken only with a reason, and then a
 * person decides. The initials must fit the name that was signed.
 */
const checkSignature = (
  row: CaseRow,
  answer: Extract<OnboardingAnswer, { step: 'signature' }>,
): { readonly legal: string; readonly differs: boolean } => {
  const legal = signerOf(row);
  const differs = !isSignedAs(answer.signedName, legal);
  if (differs && (answer.nameReason ?? '').trim().length < 5) {
    const message = `Sign as ${legal}. If your legal name is different now, tell us why.`;
    throw invalid(message, [{ path: ['signedName'], message }]);
  }
  if (
    answer.initials !== undefined &&
    !initialsFit(answer.initials, answer.signedName) &&
    !initialsFit(answer.initials, legal)
  ) {
    const message = `These initials do not fit ${answer.signedName}.`;
    throw invalid(message, [{ path: ['initials'], message }]);
  }
  return { legal, differs };
};

/** A person compares both names. Turned down, the applicant signs again and every other answer stays. */
export const decideSignature = async (
  ctx: Ctx,
  ports: Ports,
  id: string,
  decision: { readonly accept: boolean; readonly reason: string },
): Promise<void> => {
  const row = await caseById(ctx, id);
  if (CLOSED.has(row.status) || row.signature_review !== 'WAITING')
    throw conflict('No signature is waiting for a decision.');
  if (ctx.via === 'AGENT') throw forbidden('A person decides about a signature.');
  if (decision.accept) {
    await ctx.tx.query("UPDATE onboarding_case SET signature_review = 'ACCEPTED' WHERE id = $1", [
      id,
    ]);
    await audit(ctx, {
      action: 'SIGNATURE_ACCEPTED',
      subject: ['party', row.party_id],
      summary: `Signature as ${row.signed_name ?? ''} accepted for ${signerOf(row)}: ${decision.reason}`,
    });
  } else {
    await returnCase(ctx, ports, id, [{ step: 'signature', note: decision.reason }]);
    await ctx.tx.query("UPDATE onboarding_case SET signature_review = 'NONE' WHERE id = $1", [id]);
  }
  await closeWorkItem(ctx, 'SIGNATURE_REVIEW', id, decision.accept ? 'Accepted' : 'Sign again');
  if (decision.accept) await advanceCase(ctx, ports, row.party_id);
};

const keepTaxId = async (ctx: Ctx, ports: Ports, row: CaseRow, taxId: string): Promise<void> => {
  const digits = taxId.replace(/\D/g, '');
  if (!digits) {
    const [kept] = await ctx.tx.query('SELECT 1 FROM party WHERE id = $1 AND tax_id IS NOT NULL', [
      row.party_id,
    ]);
    if (kept) return;
  }
  if (digits.length !== 9)
    throw invalid('A federal tax ID has 9 digits.', [
      { path: ['taxId'], message: 'A federal tax ID has 9 digits.' },
    ]);
  await ctx.tx.query('UPDATE party SET tax_id = $2, tax_id_last4 = $3 WHERE id = $1', [
    row.party_id,
    ports.files.seal(Buffer.from(digits)),
    digits.slice(-4),
  ]);
};

/** FIX-05: what a business registry knows about an agency, offered for the applicant to check. */
export const lookUpBusiness = async (ctx: Ctx, ports: Ports, token: string, taxId: string) => {
  const row = await byToken(ctx, token);
  if (row.status !== 'IN_PROGRESS' || row.kind !== 'BUSINESS')
    throw conflict('Only an agency can look up its tax ID.');
  let down = false;
  const found = await ports.businesses.find(taxId).catch(() => {
    down = true;
    return null;
  });
  await audit(ctx, {
    action: 'TAX_ID_LOOKUP',
    subject: ['party', row.party_id],
    summary: `Tax ID ending ${taxId.slice(-4)}: ${found ? 'found' : down ? 'the registry did not answer' : 'not found'}`,
  });
  return { found, down, source: ports.businesses.source };
};

/** What the contract says, or what was sworn to. Changing it means signing again. */
const SIGNED_FOR = new Set(['licenses', 'details', 'background']);

const settleCorrection = async (ctx: Ctx, row: CaseRow, step: string): Promise<void> => {
  await ctx.tx.query(
    `UPDATE onboarding_case SET corrections = $2, updated_at = now(),
       signed_at = CASE WHEN $3 THEN NULL ELSE signed_at END WHERE id = $1`,
    [
      row.id,
      JSON.stringify(row.corrections.filter((item) => item.step !== step)),
      SIGNED_FOR.has(step),
    ],
  );
  await audit(ctx, {
    action: 'APPLICATION_CORRECTED',
    subject: ['party', row.party_id],
    summary: `Corrected: ${step}`,
  });
};

/** What a person can sensibly send back. The carrier does the rest itself. */
const OURS = new Set(['checks']);

/** FIX-39: asks for one or more sections again. Every other answer stays. */
export const returnCase = async (
  ctx: Ctx,
  ports: Ports,
  id: string,
  corrections: readonly Correction[],
): Promise<void> => {
  const row = await caseById(ctx, id);
  if (CLOSED.has(row.status)) throw conflict('This application is already closed.');
  if (!row.submitted && !row.signed_at)
    throw conflict('They have not finished it yet, so there is nothing to send back.');
  const steps = await buildSteps(ctx, row);
  const labels = corrections.map(({ step }) => {
    const found = steps.find((item) => item.key === step);
    if (!found || OURS.has(step)) throw invalid('That section cannot be sent back.');
    return found.label;
  });
  const merged = new Map(
    [...row.corrections, ...corrections].map((item) => [item.step, item.note]),
  );
  await ctx.tx.query(
    `UPDATE onboarding_case SET status = 'IN_PROGRESS', corrections = $2, updated_at = now(),
       signed_at = CASE WHEN $3 THEN NULL ELSE signed_at END,
       consent_at = CASE WHEN $4 THEN NULL ELSE consent_at END WHERE id = $1`,
    [
      id,
      JSON.stringify([...merged].map(([step, note]) => ({ step, note }))),
      merged.has('signature'),
      merged.has('consent'),
    ],
  );
  await closeWorkItem(ctx, 'ONBOARDING_REVIEW', id, 'Sent back');
  await audit(ctx, {
    action: 'APPLICATION_RETURNED',
    subject: ['party', row.party_id],
    summary: `Sent back for a correction: ${corrections.map((item, index) => `${labels[index] ?? ''}, ${item.note}`).join('; ')}`,
  });
  await sendMessage(ctx, ports, {
    partyId: row.party_id,
    subject: 'Your application needs a correction',
    body: `${corrections.map((item, index) => `${labels[index] ?? ''}: ${item.note}`).join(' ')} Everything else is saved.`,
  });
};

/** The number was not theirs. The invitation works again, so they can start with the right one. */
export const abandonCase = async (ctx: Ctx, token: string): Promise<void> => {
  const row = await byToken(ctx, token);
  if (row.status !== 'IN_PROGRESS' || row.signed_at)
    throw conflict('You have signed. Contact the carrier to change this.');
  await ctx.tx.query(
    `UPDATE onboarding_case SET status = 'DECLINED', decided_at = now(), updated_at = now(),
       decision_reason = 'The applicant started with the wrong number' WHERE id = $1`,
    [row.id],
  );
  await ctx.tx.query('UPDATE invitation SET case_id = NULL WHERE case_id = $1', [row.id]);
  for (const type of [
    'COMPLIANCE_REVIEW',
    'CREDENTIAL',
    'SYNC_FAILED',
    'INSURANCE_REVIEW',
  ] as const)
    await closeWorkItem(ctx, type, row.party_id, 'Wrong number');
  await audit(ctx, {
    action: 'ONBOARDING_CLOSED',
    subject: ['party', row.party_id],
    summary: `The applicant said NPN ${row.npn} is not theirs`,
  });
};

/** Keeps the certificate an applicant uploads, so staff can check it against what they confirm. */
export const attachCertificate = async (
  ctx: Ctx,
  ports: Ports,
  token: string,
  file: { readonly name: string; readonly mediaType: string; readonly base64: string },
  kind: DocumentKind = 'INSURANCE',
): Promise<string> => {
  const row = await byToken(ctx, token);
  if (row.status !== 'IN_PROGRESS') throw conflict('This application is with the carrier now.');
  if (kind === 'W9' && row.corrections.some((item) => item.step === 'tax'))
    await settleCorrection(ctx, row, 'tax');
  return addDocument(ctx, ports, {
    partyId: row.party_id,
    kind,
    name: file.name,
    mediaType: file.mediaType,
    contents: Buffer.from(file.base64, 'base64'),
  });
};

/** FIX-04: any yes goes to a person, with the applicant's own explanation. */
const saveDisclosures = async (
  ctx: Ctx,
  row: CaseRow,
  answers: Extract<OnboardingAnswer, { step: 'background' }>['answers'],
): Promise<void> => {
  const disclosures = disclosuresFor(await livePortal(ctx), {
    states: row.requested_states,
    lines: row.requested_lines,
    kind: row.kind,
  });
  const told: string[] = [];
  for (const question of disclosures) {
    const answer = answers.find((item) => item.key === question.key);
    if (!answer) throw invalid('Answer every question.');
    if (answer.yes && answer.explanation.trim().length < 10)
      throw invalid('Explain each yes in a sentence or two.');
    const { on = '', state = '', outcome = '' } = answer.details ?? {};
    if (answer.yes && question.followUp && !(on && state && outcome))
      throw invalid('For each yes, say when it was, in which state and how it ended.');
    if (answer.yes)
      told.push(
        [question.text, on && formatDate(on), state, outcome, answer.explanation.trim()]
          .filter(Boolean)
          .join(' '),
      );
    await ctx.tx.query(
      `INSERT INTO onboarding_disclosure (case_id, question_key, question, answer, explanation, details) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (case_id, question_key) DO UPDATE SET question = EXCLUDED.question, answer = EXCLUDED.answer,
         explanation = EXCLUDED.explanation, details = EXCLUDED.details`,
      [
        row.id,
        question.key,
        question.text,
        answer.yes,
        answer.yes ? answer.explanation.trim() : '',
        JSON.stringify(answer.yes ? { on, state, outcome } : {}),
      ],
    );
  }
  if (told.length === 0) return;
  await ctx.tx.query(
    `INSERT INTO credential_check (party_id, kind, result, detail) VALUES ($1, 'BACKGROUND', 'REVIEW', $2)
     ON CONFLICT (tenant_id, party_id, kind) DO UPDATE SET result = 'REVIEW', detail = EXCLUDED.detail, updated_at = now()`,
    [row.party_id, `The applicant told us: ${told.join(' ')}`],
  );
  await openWorkItem(ctx, {
    type: 'COMPLIANCE_REVIEW',
    title: `Background answers: ${row.name}`,
    detail: `The applicant told us: ${told.join(' ')}`,
    subject: ['party', row.party_id],
    blocksProducer: true,
  });
};

/** The record of what was signed. The wording is a sample until counsel supplies the real one. */
const contractText = (
  row: CaseRow,
  signed: Extract<OnboardingAnswer, { step: 'signature' }> | null,
  today: string,
  terms: Awaited<ReturnType<typeof describeTerms>>,
): string =>
  [
    'PRODUCER CONTRACT (SAMPLE WORDING)',
    '',
    `Producer: ${row.name}, NPN ${row.npn}`,
    ...(row.principal_name
      ? [`Principal: ${row.principal_name}, NPN ${row.principal_npn ?? ''}`]
      : []),
    `States: ${row.requested_states.join(', ')}`,
    `Product lines: ${row.requested_lines.map((line) => LINE_LABELS[line]).join(', ')}`,
    `Commission level: ${terms.level}`,
    `Upline: ${terms.upline ?? 'none'}`,
    terms.advance,
    ...terms.plans.map(
      ({ line, plan }) => `${line} commission plan: ${plan ?? 'set by the carrier at approval'}`,
    ),
    '',
    'The producer may sell only where cleared. Commission follows the published schedule.',
    'Commission on policies that end early may be taken back.',
    ...(signed?.initials ? [`Initials beside the line above: ${signed.initials}`] : []),
    ...(signed
      ? [
          '',
          `Signed electronically by ${signed.signedName} on ${formatDate(today)}, ${
            { TYPED: 'by typing the name', DRAWN: 'by drawing', IMAGE: 'with a picture' }[
              signed.picture?.kind ?? 'TYPED'
            ]
          }.`,
        ]
      : []),
  ].join('\n');

/** Moves a finished case to approval, or approves it when the carrier allows clean cases through. */
export const advanceCase = async (ctx: Ctx, ports: Ports, partyId: string): Promise<void> => {
  const [row] = await ctx.tx.query<CaseRow>(
    `${CASE} WHERE c.party_id = $1 AND c.status = 'IN_PROGRESS'`,
    [partyId],
  );
  if (!row) return;
  const steps = await buildSteps(ctx, row);
  if (!steps.some((step) => step.who === 'PRODUCER' && step.state === 'TODO' && !step.optional)) {
    const first = await ctx.tx.query(
      'UPDATE onboarding_case SET submitted_at = now() WHERE id = $1 AND submitted_at IS NULL RETURNING id',
      [row.id],
    );
    if (first.length > 0) await startWorkflows(ctx, ports, 'APPLICATION', partyId);
  }
  if (steps.some((step) => step.state !== 'DONE' && !step.optional)) return;
  // The carrier's own steps come first. Finishing the last one brings the application back here.
  if ((await openWorkflows(ctx, partyId, 'APPROVAL')).length > 0) return;
  const reasons = await reasonsForPerson(ctx, row);
  if (reasons.length === 0) {
    await approveCase(ctx, ports, row.id, { automatic: true });
    return;
  }
  await ctx.tx.query("UPDATE onboarding_case SET status = 'REVIEW' WHERE id = $1", [row.id]);
  await openWorkItem(ctx, {
    type: 'ONBOARDING_REVIEW',
    title: `Approve ${row.name}`,
    detail: `Every step is complete. A person approves because: ${reasons.join(' ')}`,
    subject: ['onboarding_case', row.id],
    blocksProducer: true,
  });
};

const CLEAN_RULES = [
  'Automatic approval is on',
  'E&O certificate matched what was typed',
  'W-9 checked',
  'No background finding, match or disclosure',
] as const;

/** FIX-02: every reason an application needs a person. An empty list may go through by itself. */
const reasonsForPerson = async (ctx: Ctx, row: CaseRow): Promise<string[]> => {
  const { auto_approve_clean_cases: automatic } = await loadParameters(ctx);
  const [facts] = await ctx.tx.query<{ proven: boolean; taxed: boolean; finding: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM credential_check c JOIN document d ON d.party_id = c.party_id AND d.kind = 'INSURANCE'
              AND d.status = 'ACCEPTED' WHERE c.party_id = $1 AND c.kind = 'INSURANCE' AND c.result = 'CLEAR') AS proven,
            EXISTS (SELECT 1 FROM document WHERE party_id = $1 AND kind = 'W9' AND status = 'ACCEPTED') AS taxed,
            EXISTS (SELECT 1 FROM work_item WHERE subject_id = $1 AND type = 'COMPLIANCE_REVIEW')
              OR EXISTS (SELECT 1 FROM onboarding_disclosure WHERE case_id = $2 AND answer) AS finding`,
    [row.party_id, row.id],
  );
  return [
    ...(automatic ? [] : ['Automatic approval is off.']),
    ...(facts?.proven ? [] : ['There is no checked E&O certificate.']),
    ...(facts?.taxed ? [] : ['There is no checked W-9.']),
    ...(row.signature_review === 'NONE' ? [] : ['The contract is signed in another name.']),
    ...(nameProblem(row)
      ? [
          `They were invited as ${row.invited_name}, but the license record says ${row.found.name ?? ''}.`,
        ]
      : []),
    ...(facts?.finding ? ['A background check or answer needed a decision.'] : []),
  ];
};

/** The steps of a case that are finished now, by today's records. */
const finishedSteps = async (ctx: Ctx, caseId: string): Promise<ReadonlySet<string>> => {
  const row = await caseById(ctx, caseId);
  return new Set(
    (await buildSteps(ctx, row)).filter((step) => step.state === 'DONE').map((step) => step.key),
  );
};
export const settleConditions = (ctx: Ctx, partyId: string | null = null): Promise<void> =>
  checkConditions(ctx, (caseId) => finishedSteps(ctx, caseId), partyId);

/** FIX-19: files where the state wants it before a sale, once licenses and checks are clear. */
export const preAppoint = async (
  ctx: Ctx,
  ports: Ports,
  id: string,
): Promise<{ readonly state: string; readonly filed: boolean; readonly reason: string }[]> => {
  const row = await caseById(ctx, id);
  if (CLOSED.has(row.status)) throw conflict('This application is already closed.');
  const done = await finishedSteps(ctx, id);
  if (!done.has('licenses') || !done.has('checks'))
    throw conflict('Licenses and the background check must be clear first.');
  const results = [];
  for (const state of row.requested_states) {
    if ((await stateRule(ctx, state)).rule !== 'BEFORE_SALE') continue;
    for (const lineOfAuthority of new Set(row.requested_lines.map((line) => AUTHORITY[line]))) {
      results.push({
        state,
        ...(await requestAppointment(ctx, ports, {
          partyId: row.party_id,
          state,
          lineOfAuthority,
          firstBusiness: false,
        })),
      });
    }
  }
  if (results.length === 0)
    throw conflict('None of their states ask for an appointment before the first sale.');
  return results;
};

export interface Approval {
  /** Steps that may be finished later, each with a last day. */
  readonly conditions?: readonly { readonly step: string; readonly dueOn: IsoDate }[];
  /** Why it cannot wait for the W-9 to be checked (FIX-49). */
  readonly reason?: string;
  /** Every rule was met, so nobody pressed Approve. */
  readonly automatic?: boolean;
}

export const approveCase = async (
  ctx: Ctx,
  ports: Ports,
  id: string,
  { conditions = [], reason = '', automatic = false }: Approval = {},
): Promise<void> => {
  const { tx } = ctx;
  const [row] = await tx.query<CaseRow>(`${CASE} WHERE c.id = $1 FOR UPDATE OF c`, [id]);
  if (!row) throw notFound('That application');
  if (CLOSED.has(row.status)) throw conflict('This application is already closed.');
  const steps = await buildSteps(ctx, row);
  const open = steps.filter((step) => step.state !== 'DONE' && !step.optional);
  if (open.length > 0 && conditions.length === 0) {
    throw conflict(`Not ready: ${open.map((step) => step.label.toLowerCase()).join(', ')}.`);
  }
  if (open.some((step) => step.key === 'tax') && reason.trim().length < 5)
    throw invalid('The W-9 has not been accepted. Say why you approve before that.');
  await saveConditions(ctx, { caseId: id, partyId: row.party_id }, open, conditions);
  const unfinished = await openWorkflows(ctx, row.party_id, 'APPROVAL');
  if (unfinished.length > 0) throw conflict(`Finish these steps first: ${unfinished.join(', ')}.`);
  const missing = await applyTerms(ctx, row);
  await tx.query(
    "UPDATE party SET status = 'ACTIVE', ended_on = NULL, ended_reason = NULL, vested_pct = NULL, renewals_end_on = NULL WHERE id = $1",
    [row.party_id],
  );
  await tx.query(
    "UPDATE onboarding_case SET status = 'APPROVED', updated_at = now(), submitted_at = coalesce(submitted_at, now()), decided_at = now() WHERE id = $1",
    [id],
  );
  await closeWorkItem(ctx, 'ONBOARDING_REVIEW', id, 'Approved');
  for (const state of row.requested_states) {
    for (const productLine of row.requested_lines) {
      await giveAuthority(ctx, ports, row.party_id, { state, productLine });
    }
  }
  if (missing.length > 0) {
    await openWorkItem(ctx, {
      type: 'SETUP',
      title: `Finish setting up ${row.name}`,
      detail: missing.join(' '),
      subject: ['party', row.party_id],
      dueInDays: 2,
    });
  }
  await audit(ctx, {
    action: 'ONBOARDING_APPROVED',
    subject: ['party', row.party_id],
    summary: automatic
      ? 'Approved automatically, because every rule was met'
      : reason
        ? `Approved before the W-9 was accepted: ${reason}`
        : 'Approved and ready to sell where every rule is met',
    after: {
      states: row.requested_states,
      lines: row.requested_lines,
      ...(reason ? { beforeW9: reason } : {}),
      ...(automatic ? { rules: CLEAN_RULES } : {}),
    },
  });
  const outcome = await outcomeFor(ctx, row);
  await sendMessage(ctx, ports, {
    partyId: row.party_id,
    subject: 'You are approved',
    body: outcome.map(({ state, text }) => `${state}: ${text}`).join(' '),
  });
  await startWorkflows(ctx, ports, 'APPROVED', row.party_id);
};

/** FIX-07: puts the agreed level, upline and plans in place, and says what nobody has set. */
const applyTerms = async (ctx: Ctx, row: CaseRow): Promise<string[]> => {
  const missing: string[] = [];
  const { terms, party_id: partyId } = row;
  const [contract] = await ctx.tx.query(
    'SELECT 1 FROM contract WHERE party_id = $1 AND effective_to IS NULL',
    [partyId],
  );
  if (!contract) {
    await setContract(ctx, partyId, {
      level: terms.level ?? startingLevel(row.kind),
      advanceMonths: 0,
      recoveryPct: 50,
      effectiveFrom: ctx.today,
    });
  }
  const [link] = await ctx.tx.query(
    `SELECT 1 FROM hierarchy_link WHERE lower_id = $1 AND kind = 'COMPENSATION' AND (effective_to IS NULL OR effective_to >= $2)`,
    [partyId, ctx.today],
  );
  if (terms.uplineId && !link) {
    await moveProducer(ctx, {
      partyId,
      uplineId: terms.uplineId,
      kind: 'COMPENSATION',
      productLine: null,
      effectiveFrom: ctx.today,
      reason: 'Set in the application',
    });
  } else if (!link) missing.push('No upline is set.');
  for (const line of row.requested_lines) {
    const [plan] = await ctx.tx.query(
      'SELECT 1 FROM plan_assignment WHERE party_id = $1 AND product_line = $2 AND effective_to IS NULL',
      [partyId, line],
    );
    if (plan) continue;
    const code = terms.plans?.[line];
    if (code) {
      await ctx.tx.query(
        'INSERT INTO plan_assignment (party_id, product_line, plan_code, effective_from) VALUES ($1, $2, $3, $4)',
        [partyId, line, code, ctx.today],
      );
    } else missing.push(`No commission plan is set for ${LINE_LABELS[line]}.`);
  }
  return missing;
};

/** Sets the level, upline and plans before approval. */
export const setCaseTerms = async (ctx: Ctx, id: string, terms: CaseTerms): Promise<void> => {
  const row = await caseById(ctx, id);
  if (CLOSED.has(row.status)) throw conflict('This application is already closed.');
  if (row.signed_at && terms.level !== undefined && terms.level !== row.terms.level)
    throw conflict(
      'They signed for the level shown in the contract. Change it on their record after approval.',
    );
  await ctx.tx.query('UPDATE onboarding_case SET terms = $2 WHERE id = $1', [
    id,
    JSON.stringify(terms),
  ]);
  await audit(ctx, {
    action: 'APPLICATION_TERMS',
    subject: ['party', row.party_id],
    summary: 'Level, upline and plans set on the application',
    before: row.terms,
    after: terms,
  });
};

/** What an invitation starts with: the plan most producers of a line use, and everyone who can lead. */
export const termChoices = async (ctx: Ctx) => ({
  levels: await levelNames(ctx),
  uplines: await ctx.tx.query(
    `SELECT id, name FROM party WHERE status = 'ACTIVE' AND kind = 'BUSINESS' ORDER BY name`,
  ),
  plans: await ctx.tx.query('SELECT code, name FROM commission_plan ORDER BY name'),
  usual: Object.fromEntries(
    (
      await ctx.tx.query<{ line: string; code: string }>(
        `SELECT DISTINCT ON (product_line) product_line AS line, plan_code AS code FROM plan_assignment
         WHERE effective_to IS NULL GROUP BY product_line, plan_code ORDER BY product_line, count(*) DESC, plan_code`,
      )
    ).map((row) => [row.line, row.code]),
  ),
});

/** An agency follows the producers it invited: where each one is, never what they answered. */
export const listTeamInvitations = (ctx: Ctx, agencyId: string) =>
  ctx.tx.query(
    `SELECT i.id, i.email, i.name, i.invited_at::text AS "invitedAt", i.expires_on AS "expiresOn",
            CASE WHEN i.withdrawn_at IS NOT NULL THEN 'WITHDRAWN' WHEN c.status = 'APPROVED' THEN 'APPROVED'
                 WHEN c.status = 'DECLINED' THEN 'CLOSED' WHEN c.submitted_at IS NOT NULL THEN 'WITH_CARRIER'
                 WHEN c.id IS NOT NULL THEN 'APPLYING' WHEN i.expires_on < $2 THEN 'EXPIRED' ELSE 'WAITING' END AS state
     FROM invitation i LEFT JOIN onboarding_case c ON c.id = i.case_id
     WHERE i.agency_id = $1 ORDER BY i.invited_at DESC LIMIT 200`,
    [agencyId, ctx.today],
  );

/** Sends a new link to the address on the application, so a lost one never ends it. */
export const resumeApplication = async (
  ctx: Ctx,
  ports: Ports,
  who: { readonly npn: string; readonly email: string },
): Promise<{ readonly path: string | null }> => {
  const [row] = await ctx.tx.query<CaseRow>(
    `${CASE} WHERE p.npn = $1 AND lower(p.email) = lower($2) AND c.status <> 'DECLINED' ORDER BY c.created_at DESC LIMIT 1`,
    [who.npn, who.email],
  );
  if (!row) return { path: null };
  const token = randomBytes(24).toString('base64url');
  await ctx.tx.query('UPDATE onboarding_case SET resume_hash = $2 WHERE id = $1', [
    row.id,
    hash(token),
  ]);
  await sendMessage(ctx, ports, {
    partyId: row.party_id,
    subject: 'Your application link',
    body: 'Open the link in this email to carry on. It replaces any earlier one we sent.',
  });
  const [tenant] = await ctx.tx.query<{ slug: string; demo: boolean }>(
    'SELECT slug, uses_sample_data AS demo FROM tenant',
  );
  // Shown on screen only in a demo, where no email leaves. A real applicant gets it by email alone.
  return {
    path:
      tenant?.demo && ports.mail.simulated ? `/portal/apply/${tenant.slug}#resume=${token}` : null,
  };
};

/** The approved applicant behind a link, for making their sign-in. */
export const approvedApplicant = async (ctx: Ctx, token: string) => {
  const row = await byToken(ctx, token);
  if (row.status !== 'APPROVED') throw conflict('You can make a sign-in once you are approved.');
  if (!row.email) throw conflict('There is no email address on file.');
  return {
    partyId: row.party_id,
    email: row.email.toLowerCase(),
    name: row.principal_name ?? row.name,
  };
};

/** Verifies training a producer entered, then lets the case move on. */
export const verifyTraining = async (ctx: Ctx, ports: Ports, partyId: string): Promise<void> => {
  const rows = await ctx.tx.query(
    'UPDATE training_record SET verified = true WHERE party_id = $1 AND NOT verified RETURNING id',
    [partyId],
  );
  if (rows.length === 0) throw notFound('Training waiting to be verified');
  await closeWorkItem(ctx, 'CREDENTIAL', partyId, 'Verified');
  await audit(ctx, {
    action: 'TRAINING_VERIFIED',
    subject: ['party', partyId],
    summary: `${rows.length} course${rows.length === 1 ? '' : 's'} verified`,
  });
  await advanceCase(ctx, ports, partyId);
  await retryHeldFor(ctx, partyId);
};

/** Orders both checks. False when the service did not answer, and then nothing counts as clear. */
const screen = async (
  ctx: Ctx,
  ports: Ports,
  party: { readonly id: string; readonly npn: string; readonly name: string },
): Promise<boolean> => {
  const { tx } = ctx;
  const results = await ports.screening
    .order({ npn: party.npn, name: party.name })
    .catch(() => null);
  if (!results) {
    // No answer is never a clear result. They wait, and we ask again.
    for (const kind of ['BACKGROUND', 'SANCTIONS'])
      await tx.query(
        `INSERT INTO credential_check (party_id, kind, result, detail) VALUES ($1, $2, 'PENDING', 'The screening service did not answer. We ask again.')
             ON CONFLICT (tenant_id, party_id, kind) DO UPDATE SET updated_at = now(),
               result = CASE WHEN credential_check.result IN ('REVIEW', 'FAILED') THEN credential_check.result ELSE 'PENDING' END,
               detail = CASE WHEN credential_check.result IN ('REVIEW', 'FAILED') THEN credential_check.detail ELSE EXCLUDED.detail END`,
        [party.id, kind],
      );
    await openWorkItem(ctx, {
      type: 'SYNC_FAILED',
      title: `Background check not done: ${party.name}`,
      detail: 'The screening service did not answer. We ask again every day, or check again now.',
      subject: ['party', party.id],
      blocksProducer: true,
    });
    return false;
  }
  for (const [kind, check] of [
    ['BACKGROUND', results.background],
    ['SANCTIONS', results.sanctions],
  ] as const) {
    await tx.query(
      `INSERT INTO credential_check (party_id, kind, result, detail, findings) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (tenant_id, party_id, kind) DO UPDATE SET updated_at = now(),
             findings = credential_check.findings || EXCLUDED.findings,
             -- A clear result never wipes out a finding a person has not decided.
             result = CASE WHEN credential_check.result IN ('REVIEW', 'FAILED')
                           THEN credential_check.result ELSE EXCLUDED.result END,
             detail = CASE WHEN credential_check.result IN ('REVIEW', 'FAILED')
                           THEN credential_check.detail || ' ' || EXCLUDED.detail ELSE EXCLUDED.detail END`,
      [
        party.id,
        kind,
        check.result,
        check.detail,
        JSON.stringify('findings' in check ? (check.findings ?? []) : []),
      ],
    );
    if (check.result === 'REVIEW') {
      await openWorkItem(ctx, {
        type: 'COMPLIANCE_REVIEW',
        title: `${kind === 'BACKGROUND' ? 'Background finding' : 'Sanctions match'}: ${party.name}`,
        detail: check.detail,
        subject: ['party', party.id],
        blocksProducer: true,
      });
    }
  }
  return true;
};

/** Screens everyone whose check could not be done, or only one of them. */
export const screenWaiting = async (
  ctx: Ctx,
  ports: Ports,
  partyId: string | null = null,
): Promise<{ readonly done: number; readonly waiting: number }> => {
  const waiting = await ctx.tx.query<{ id: string; npn: string; name: string }>(
    `SELECT DISTINCT p.id, p.npn, p.name FROM credential_check c JOIN party p ON p.id = c.party_id
     WHERE c.kind IN ('BACKGROUND', 'SANCTIONS') AND c.result = 'PENDING' AND p.npn IS NOT NULL
       AND ($1::uuid IS NULL OR p.id = $1) ORDER BY p.name LIMIT 200`,
    [partyId],
  );
  let done = 0;
  for (const party of waiting) {
    if (!(await screen(ctx, ports, party))) continue;
    done += 1;
    await closeWorkItem(ctx, 'SYNC_FAILED', party.id, 'Checked');
    await advanceCase(ctx, ports, party.id);
    await retryHeldFor(ctx, party.id);
  }
  return { done, waiting: waiting.length - done };
};

/** FIX-33: every day the providers are asked about everyone, so nobody types a course. */
export const lookUpAllTraining = async (ctx: Ctx, ports: Ports): Promise<number> => {
  const parties = await ctx.tx.query<{ id: string }>(
    "SELECT id FROM party WHERE status <> 'TERMINATED' AND npn IS NOT NULL ORDER BY name",
  );
  let added = 0;
  for (const { id } of parties) added += await lookUpTraining(ctx, ports, id);
  return added;
};

/** FIX-33: asks the provider again, and lets go whatever was waiting for the course. */
export const lookUpTraining = async (ctx: Ctx, ports: Ports, partyId: string): Promise<number> => {
  const [party] = await ctx.tx.query<{ npn: string }>('SELECT npn FROM party WHERE id = $1', [
    partyId,
  ]);
  if (!party) throw notFound('That producer');
  const added = await syncTraining(ctx, ports, { id: partyId, npn: party.npn });
  if (added > 0) {
    await closeWorkItem(ctx, 'CREDENTIAL', partyId, 'Confirmed by the provider');
    await advanceCase(ctx, ports, partyId);
    await retryHeldFor(ctx, partyId);
  }
  return added;
};

/** Operations saw the proof, so it counts at once and releases what was waiting for it. */
export const addTraining = async (
  ctx: Ctx,
  ports: Ports,
  partyId: string,
  /** Null when the course is already on file and has just been verified. */
  record: {
    readonly course: string;
    readonly provider: string;
    readonly completedOn: string;
  } | null,
): Promise<void> => {
  if (record) {
    await ctx.tx.query(
      `INSERT INTO training_record (party_id, course, provider, completed_on, verified) VALUES ($1, $2, $3, $4, true)`,
      [partyId, record.course, record.provider, record.completedOn],
    );
    await audit(ctx, {
      action: 'TRAINING_ADDED',
      subject: ['party', partyId],
      summary: `${record.course}, ${record.provider || 'provider not given'}, completed ${formatDate(record.completedOn)}`,
    });
  }
  await advanceCase(ctx, ports, partyId);
  await retryHeldFor(ctx, partyId);
};

/** BGC-4, BGC-5: only a named person clears or fails a finding, with a reason. */
export const decideCheck = async (
  ctx: Ctx,
  ports: Ports,
  partyId: string,
  decision: {
    readonly kind: 'BACKGROUND' | 'SANCTIONS';
    readonly clear: boolean;
    readonly reason: string;
  },
): Promise<void> => {
  if (!seesSensitive(ctx)) {
    throw forbidden('Only someone with access to sensitive records decides a finding.');
  }
  const [check] = await ctx.tx.query<{ notice_on: string | null }>(
    `SELECT notice_on FROM credential_check WHERE party_id = $1 AND kind = $2 AND result = 'REVIEW'`,
    [partyId, decision.kind],
  );
  if (!check) throw notFound('A finding waiting for a decision');
  if (!decision.clear) {
    if (!check.notice_on) throw conflict('Send the first notice before you turn them down.');
    const { adverse_wait_days: wait } = await loadParameters(ctx);
    const earliest = plusWorkingDays(check.notice_on, wait);
    if (ctx.today < earliest)
      throw conflict(`They have until ${formatDate(earliest)} to answer the first notice.`);
  }
  const [row] = await ctx.tx.query(
    `UPDATE credential_check SET result = $3, detail = $4, decided_by = $5, updated_at = now()
     WHERE party_id = $1 AND kind = $2 AND result = 'REVIEW' RETURNING id`,
    [partyId, decision.kind, decision.clear ? 'CLEAR' : 'FAILED', decision.reason, ctx.actor.name],
  );
  if (!row) throw notFound('A finding waiting for a decision');
  await closeWorkItem(
    ctx,
    'COMPLIANCE_REVIEW',
    partyId,
    decision.clear ? 'Cleared' : 'Not cleared',
  );
  await audit(ctx, {
    action: 'CHECK_DECIDED',
    subject: ['party', partyId],
    summary: `${decision.kind === 'BACKGROUND' ? 'Background check' : 'Sanctions match'} ${
      decision.clear ? 'cleared' : 'not cleared'
    }: ${decision.reason}`,
  });
  if (!decision.clear) {
    await ctx.tx.query(
      `UPDATE onboarding_case SET status = 'DECLINED', updated_at = now(), decided_at = now(),
         decision_reason = 'Not cleared'
       WHERE party_id = $1 AND status NOT IN ('APPROVED', 'DECLINED')`,
      [partyId],
    );
    await sendMessage(ctx, ports, {
      partyId,
      subject: 'Our decision on your application',
      body: 'SAMPLE WORDING. We cannot approve you because of your background check. You can ask the company that made the report for a free copy and dispute anything that is wrong.',
    });
    return;
  }
  // A decision can be the last thing an application, or held commission, was waiting for.
  await advanceCase(ctx, ports, partyId);
  await retryHeldFor(ctx, partyId);
};

/** The first of the two notices an adverse decision needs. The wording is a sample for compliance to replace. */
export const sendFirstNotice = async (
  ctx: Ctx,
  ports: Ports,
  partyId: string,
  kind: 'BACKGROUND' | 'SANCTIONS',
): Promise<void> => {
  if (!seesSensitive(ctx))
    throw forbidden('Only someone with access to sensitive records does this.');
  const [row] = await ctx.tx.query(
    `UPDATE credential_check SET notice_on = $3 WHERE party_id = $1 AND kind = $2 AND result = 'REVIEW'
       AND notice_on IS NULL RETURNING id`,
    [partyId, kind, ctx.today],
  );
  if (!row) throw conflict('The first notice was already sent, or nothing is waiting.');
  await sendMessage(ctx, ports, {
    partyId,
    subject: 'Before we decide on your application',
    body: 'SAMPLE WORDING. Something in your background check may stop us from approving you. A copy of the report and a summary of your rights come with this notice. Tell us if anything is wrong.',
  });
  await audit(ctx, {
    action: 'FIRST_NOTICE_SENT',
    subject: ['party', partyId],
    summary: 'First notice sent before a possible refusal',
  });
};

export interface Funnel {
  readonly stages: { readonly key: string; readonly label: string; readonly count: number }[];
  readonly averageDays: string | null;
  readonly stuck: number;
}

/** Where applicants are now, how long approval takes, and who is stuck. */
export const onboardingFunnel = async (ctx: Ctx): Promise<Funnel> => {
  const [row] = await ctx.tx.query<{
    applied: number;
    licensed: number;
    verified: number;
    approved: number;
    appointed: number;
    days: string | null;
    stuck: number;
  }>(
    `WITH c AS (
       SELECT o.*, 
         EXISTS (SELECT 1 FROM license l WHERE l.party_id = o.party_id AND l.status = 'ACTIVE') AS licensed,
         (SELECT count(*) FROM credential_check k WHERE k.party_id = o.party_id
            AND k.kind IN ('BACKGROUND', 'SANCTIONS') AND k.result = 'CLEAR') = 2 AS verified,
         EXISTS (SELECT 1 FROM appointment a WHERE a.party_id = o.party_id AND a.status = 'ACTIVE') AS appointed
       FROM onboarding_case o)
     SELECT count(*)::int AS applied, (count(*) FILTER (WHERE licensed))::int AS licensed,
            (count(*) FILTER (WHERE licensed AND verified))::int AS verified,
            (count(*) FILTER (WHERE status = 'APPROVED'))::int AS approved,
            (count(*) FILTER (WHERE status = 'APPROVED' AND appointed))::int AS appointed,
            round((avg(extract(epoch FROM updated_at - created_at) / 86400)
              FILTER (WHERE status = 'APPROVED'))::numeric, 1)::text AS days,
            (count(*) FILTER (WHERE status NOT IN ('APPROVED', 'DECLINED')
              AND created_at < now() - interval '7 days'))::int AS stuck
     FROM c`,
  );
  return {
    stages: [
      { key: 'applied', label: 'Applied', count: row?.applied ?? 0 },
      { key: 'licensed', label: 'Licenses found', count: row?.licensed ?? 0 },
      { key: 'verified', label: 'Checks clear', count: row?.verified ?? 0 },
      { key: 'approved', label: 'Approved', count: row?.approved ?? 0 },
      { key: 'appointed', label: 'Ready to sell', count: row?.appointed ?? 0 },
    ],
    averageDays: row?.days ?? null,
    stuck: row?.stuck ?? 0,
  };
};
