import {
  type HierarchyLink,
  type IsoDate,
  type VestingStep,
  addDays,
  formatDate,
  isActiveOn,
} from '@pmc/domain';
import { forbidden, invalid, notFound } from '../http/errors.js';
import type { FileSealer } from '../ports/registry.js';
import { type ClearanceCell, clearanceMap } from './clearance.js';
import { type Ctx, audit, seesSensitive } from './context.js';
import { type Condition, listConditions } from './conditions.js';
import { type ExtraContact, listContacts } from './person-record.js';
import { type EducationStatus, educationFor } from './people.js';
import { loadLinks } from './hierarchy.js';
import { levelNames } from './levels.js';

export interface ProducerSummary {
  readonly id: string;
  readonly name: string;
  readonly kind: 'PERSON' | 'BUSINESS';
  readonly npn: string | null;
  readonly channel: string;
  readonly status: string;
  readonly level: string | null;
  readonly upline: string | null;
  readonly policies: number;
  readonly premium: string;
}

export const listProducers = (ctx: Ctx, search: string, limit = 200): Promise<ProducerSummary[]> =>
  ctx.tx.query<ProducerSummary>(
    // Everyone's policies are added up once. Looking them up per producer took seconds with many policies.
    `WITH shown AS (
       SELECT * FROM party WHERE $1 = '' OR name ILIKE '%' || $1 || '%' OR npn LIKE $1 || '%' ORDER BY name LIMIT $3),
     held AS MATERIALIZED (
       SELECT s.party_id, count(*)::int AS policies,
              coalesce(sum(y.annual_premium * s.premium_pct / 100) FILTER (WHERE y.status = 'IN_FORCE'), 0) AS premium
       FROM policy_holder s JOIN policy y ON y.id = s.policy_id GROUP BY 1)
     SELECT p.id, p.name, p.kind, p.npn, p.channel, p.status,
            (SELECT c.level FROM contract c WHERE c.party_id = p.id AND c.effective_from <= $2
               AND (c.effective_to IS NULL OR c.effective_to >= $2) LIMIT 1) AS level,
            (SELECT u.name FROM hierarchy_link h JOIN party u ON u.id = h.upper_id
             WHERE h.lower_id = p.id AND h.kind = 'COMPENSATION' AND h.effective_from <= $2
               AND (h.effective_to IS NULL OR h.effective_to >= $2)
             ORDER BY h.product_line NULLS FIRST LIMIT 1) AS upline,
            coalesce(held.policies, 0) AS policies, coalesce(held.premium, 0)::numeric(14,2) AS premium
     FROM shown p LEFT JOIN held ON held.party_id = p.id ORDER BY p.name`,
    [search, ctx.today, limit],
  );

export interface ProducerDetail {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly npn: string | null;
  readonly email: string | null;
  readonly channel: string;
  readonly status: string;
  readonly payFrequency: string;
  readonly bankLast4: string | null;
  readonly phone: string | null;
  readonly addressLine: string | null;
  readonly taxIdEnding: string | null;
  readonly city: string | null;
  readonly homeState: string | null;
  readonly postalCode: string | null;
  readonly contactBy: string;
  readonly bankChangedOn: IsoDate | null;
  readonly birthDate: IsoDate | null;
  readonly contacts: ExtraContact[];
  readonly conditions: Condition[];
  readonly payHold: string | null;
  readonly taxTreatment: 'REPORTED' | 'NOT_REPORTED' | 'WITHHELD';
  readonly syncedAt: string | null;
  readonly syncSource: string | null;
  readonly syncProblem: string | null;
  readonly endedOn: IsoDate | null;
  readonly endedReason: string | null;
  readonly renewalsEndOn: IsoDate | null;
  readonly requests: object[];
  readonly owed: string;
  readonly since: IsoDate | null;
  readonly education: EducationStatus[];
  readonly courses: object[];
  readonly clearance: ClearanceCell[];
  readonly licenses: object[];
  readonly appointments: object[];
  readonly training: object[];
  readonly checks: object[];
  readonly contracts: object[];
  readonly uplines: { kind: string; productLine: string | null; name: string; from: IsoDate }[];
  readonly timeline: object[];
}

export const getProducer = async (ctx: Ctx, id: string): Promise<ProducerDetail> => {
  const { tx } = ctx;
  const [party] = await tx.query<
    Omit<
      ProducerDetail,
      | 'clearance'
      | 'licenses'
      | 'appointments'
      | 'training'
      | 'checks'
      | 'contracts'
      | 'uplines'
      | 'timeline'
      | 'education'
      | 'courses'
      | 'requests'
      | 'contacts'
      | 'conditions'
    >
  >(
    `SELECT id, name, kind, npn, email, channel, status, pay_frequency AS "payFrequency",
            bank_last4 AS "bankLast4", phone, address_line AS "addressLine", city, home_state AS "homeState",
            postal_code AS "postalCode", contact_by AS "contactBy", mailing_address AS "mailingAddress", tax_id_last4 AS "taxIdEnding", birth_date AS "birthDate", bank_changed_on AS "bankChangedOn",
            pay_hold_reason AS "payHold", tax_treatment AS "taxTreatment", synced_at::text AS "syncedAt", sync_source AS "syncSource",
            sync_problem AS "syncProblem", ended_on AS "endedOn", ended_reason AS "endedReason", renewals_end_on AS "renewalsEndOn",
            (SELECT coalesce(sum(advanced - repaid - recovered - written_off), 0) FROM advance_account
             WHERE party_id = party.id)::text AS owed,
            (SELECT min(effective_from) FROM contract WHERE party_id = party.id) AS since
     FROM party WHERE id = $1`,
    [id],
  );
  if (!party) throw notFound('That producer');
  const names = new Map(
    (await tx.query<{ id: string; name: string }>('SELECT id, name FROM party')).map((row) => [
      row.id,
      row.name,
    ]),
  );
  const links = (await loadLinks(ctx)).filter(
    (link) => link.lowerId === id && isActiveOn(link, ctx.today),
  );
  return {
    ...party,
    // A birth date is as private as a tax number. Others see only that it is on file.
    birthDate: seesSensitive(ctx) || ctx.actor.partyId === id ? party.birthDate : null,
    contacts: await listContacts(ctx, id),
    conditions: await listConditions(ctx, id),
    clearance: await clearanceMap(ctx, id),
    requests: await tx.query(
      `SELECT id, state, product_line AS "productLine", status, reason, asked_at::text AS "askedAt" FROM selling_authority
       WHERE party_id = $1 AND status IN ('REQUESTED', 'DECLINED') ORDER BY asked_at DESC`,
      [id],
    ),
    licenses: await tx.query(
      `SELECT id, state, number, line_of_authority AS "lineOfAuthority", status,
              expires_on AS "expiresOn" FROM license WHERE party_id = $1 ORDER BY state`,
      [id],
    ),
    appointments: await tx.query(
      `SELECT id, state, line_of_authority AS "lineOfAuthority", status,
              effective_from AS "effectiveFrom", renews_on AS "renewsOn", reference, note
       FROM appointment WHERE party_id = $1 ORDER BY state`,
      [id],
    ),
    training: await tx.query(
      `SELECT id, course, provider, completed_on AS "completedOn", verified, source
       FROM training_record WHERE party_id = $1 ORDER BY completed_on DESC`,
      [id],
    ),
    checks: await tx.query(
      `SELECT kind, result,
              CASE WHEN $2 OR kind = 'INSURANCE' THEN detail ELSE '' END AS detail,
              limit_amount AS "limit", expires_on AS "expiresOn", notice_on AS "noticeOn"
       FROM credential_check WHERE party_id = $1 ORDER BY kind`,
      // INB-2 and NFR-6: without access to sensitive records, a person sees that a check is under review, never the finding.
      [id, seesSensitive(ctx)],
    ),
    contracts: await tx.query(
      `SELECT id, level, advance_months AS "advanceMonths", recovery_pct AS "recoveryPct",
              advance_cap::text AS "advanceCap", advance_cap_months AS "advanceCapMonths", vesting, vesting_lost_for_cause AS "vestingLostForCause",
              effective_from AS "effectiveFrom", effective_to AS "effectiveTo"
       FROM contract WHERE party_id = $1 ORDER BY effective_from DESC`,
      [id],
    ),
    education: await educationFor(ctx, id),
    courses: await tx.query(
      `SELECT id, state, course, provider, hours::float AS hours, kind, source, completed_on AS "completedOn"
       FROM education_credit WHERE party_id = $1 ORDER BY completed_on DESC LIMIT 100`,
      [id],
    ),
    uplines: links.map((link: HierarchyLink) => ({
      kind: link.kind,
      productLine: link.productLine,
      name: names.get(link.upperId) ?? '',
      from: link.effectiveFrom,
    })),
    timeline: await tx.query(
      `SELECT at::text, actor, via, action, summary, before, after FROM audit_event
       WHERE subject_type = 'party' AND subject_id = $1 AND ($2 OR action NOT IN ('CHECK_DECIDED', 'REGULATORY_ACTION'))
       ORDER BY id DESC LIMIT 100`,
      [id, seesSensitive(ctx)],
    ),
  };
};

/** CON-3: a new level or term starts a new version; the old one ends the day before. */
export const setContract = async (
  ctx: Ctx,
  partyId: string,
  terms: {
    readonly level: string;
    readonly advanceMonths: number;
    readonly recoveryPct: number;
    readonly advanceCap?: string | null | undefined;
    readonly advanceCapMonths?: number | undefined;
    /** Null keeps everything after an ending. Left out, the scale on file stays. */
    readonly vesting?: readonly VestingStep[] | null | undefined;
    readonly vestingLostForCause?: boolean | undefined;
    readonly effectiveFrom: IsoDate;
  },
): Promise<void> => {
  const [current] = await ctx.tx.query<{
    id: string;
    effective_from: IsoDate;
    level: string;
    vesting: VestingStep[] | null;
    vesting_lost_for_cause: boolean;
  }>(
    'SELECT id, effective_from, level, vesting, vesting_lost_for_cause FROM contract WHERE party_id = $1 AND effective_to IS NULL',
    [partyId],
  );
  if (current) {
    if (current.effective_from >= terms.effectiveFrom) {
      throw invalid(
        `The current contract starts on ${formatDate(current.effective_from)}. Choose a later date.`,
      );
    }
    await ctx.tx.query('UPDATE contract SET effective_to = $2 WHERE id = $1', [
      current.id,
      addDays(terms.effectiveFrom, -1),
    ]);
  }
  await ctx.tx.query(
    `INSERT INTO contract (party_id, level, advance_months, recovery_pct, effective_from, advance_cap, advance_cap_months,
                           vesting, vesting_lost_for_cause)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      partyId,
      terms.level,
      terms.advanceMonths,
      terms.recoveryPct,
      terms.effectiveFrom,
      terms.advanceCap ?? null,
      terms.advanceCapMonths ?? 12,
      JSON.stringify(terms.vesting === undefined ? (current?.vesting ?? null) : terms.vesting),
      terms.vestingLostForCause ?? current?.vesting_lost_for_cause ?? true,
    ],
  );
  await audit(ctx, {
    action: 'CONTRACT_SET',
    subject: ['party', partyId],
    summary: `${(await levelNames(ctx))[terms.level] ?? terms.level} from ${formatDate(terms.effectiveFrom)}`,
    before: current ?? null,
    after: terms,
  });
};

/** FIX-05: the whole tax ID, for the few who may see it. Every look is recorded. */
export const revealTaxId = async (
  ctx: Ctx,
  files: FileSealer,
  id: string,
): Promise<{ readonly taxId: string }> => {
  if (!seesSensitive(ctx) || ctx.via === 'AGENT')
    throw forbidden('Only someone with access to sensitive records can see a tax ID.');
  const [party] = await ctx.tx.query<{ name: string; tax_id: Buffer | null }>(
    'SELECT name, tax_id FROM party WHERE id = $1',
    [id],
  );
  if (!party?.tax_id) throw notFound('A tax ID');
  await audit(ctx, {
    action: 'TAX_ID_OPENED',
    subject: ['party', id],
    summary: `Looked at the tax ID of ${party.name}`,
  });
  const digits = files.open(party.tax_id).toString('utf8');
  return { taxId: `${digits.slice(0, 2)}-${digits.slice(2)}` };
};
