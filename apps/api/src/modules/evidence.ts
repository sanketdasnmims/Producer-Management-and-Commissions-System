import { profitResults } from './profit.js';
import { stepEvidence } from './workflows.js';
import { type ProductLine, formatDate, formatMoney, plusWorkingDays } from '@pmc/domain';
import { notFound } from '../http/errors.js';
import { LINE_LABELS, eligibilityFor } from './clearance.js';
import { type Ctx, seesSensitive } from './context.js';
import type { ScreeningFinding } from '../ports/registry.js';
import { getCase } from './onboarding.js';
import { loadParameters } from './parameters.js';

/** One rule that is not met, for whom and where, so a fix can be prepared. */
export interface Blocker {
  readonly text: string;
  readonly fix: string;
  readonly to: string;
  readonly code: string;
  readonly partyId: string;
  readonly partyName: string;
  readonly state: string;
  readonly lineOfAuthority: string;
}

export interface Evidence {
  /** What a person needs to decide, already looked up. */
  readonly facts: { readonly label: string; readonly value: string }[];
  /** What still blocks it, each with the page that fixes it. */
  readonly blockers: Blocker[];
  readonly documentId: string | null;
  readonly partyId: string | null;
  /** For a refusal: when the first notice went out, and the first day a refusal may follow. */
  readonly noticeOn: string | null;
  readonly refuseFrom: string | null;
}

const EMPTY: Evidence = {
  facts: [],
  blockers: [],
  documentId: null,
  partyId: null,
  noticeOn: null,
  refuseFrom: null,
};

const FIXES: Record<string, readonly [label: string, tab: string]> = {
  AUTHORITY: ['Approve this state and line', 'compliance?do=authority'],
  LICENSE: ['Check licenses', 'compliance'],
  APPOINTMENT: ['Appoint in this state', 'compliance?do=appoint'],
  TRAINING: ['Add the training', 'compliance?do=training'],
  BACKGROUND: ['See the check', 'compliance'],
  SANCTIONS: ['See the check', 'compliance'],
  INSURANCE: ['Add the certificate', 'documents?do=document'],
  CONTRACT: ['Set the contract', 'overview?do=contract'],
};

/** UX-04: the facts behind one task, so nobody has to go looking for them. */
export const evidenceFor = async (ctx: Ctx, taskId: string): Promise<Evidence> => {
  const { tx } = ctx;
  const [task] = await tx.query<{ type: string; subject_id: string; title: string }>(
    'SELECT type, subject_id, title FROM work_item WHERE id = $1',
    [taskId],
  );
  if (!task) throw notFound('That task');
  const id = task.subject_id;
  switch (task.type) {
    case 'HELD_COMMISSION': {
      const [policy] = await tx.query<{
        number: string;
        customer: string;
        state: string;
        line: ProductLine;
        authority: string;
        sold: string;
        held: string;
        reasons: string[];
      }>(
        `SELECT y.number, y.customer, y.state, d.product_line AS line, d.line_of_authority AS authority, y.sale_date AS sold,
                (SELECT coalesce(sum(amount), 0)::text FROM commission_line WHERE policy_id = y.id AND status = 'HELD') AS held,
                (SELECT coalesce(array_agg(DISTINCT hold_reason), '{}') FROM commission_line WHERE policy_id = y.id AND status = 'HELD') AS reasons
         FROM policy y JOIN product d ON d.id = y.product_id WHERE y.id = $1`,
        [id],
      );
      if (!policy) return EMPTY;
      const sellers = await tx.query<{ id: string; name: string }>(
        'SELECT p.id, p.name FROM policy_holder h JOIN party p ON p.id = h.party_id WHERE h.policy_id = $1',
        [id],
      );
      const blockers: Blocker[] = [];
      for (const seller of sellers) {
        const { requirements } = await eligibilityFor(ctx, seller.id, {
          productLine: policy.line,
          lineOfAuthority: policy.authority,
          state: policy.state,
          date: policy.sold,
        });
        for (const rule of requirements.filter((item) => !item.met)) {
          const [fix, tab] = FIXES[rule.code] ?? ['Open the producer', 'compliance'];
          blockers.push({
            text: `${seller.name}: ${rule.reason}`,
            fix,
            to: `/production/producers/${seller.id}/${tab}`,
            code: rule.code,
            partyId: seller.id,
            partyName: seller.name,
            state: policy.state,
            lineOfAuthority: policy.authority,
          });
        }
      }
      return {
        ...EMPTY,
        partyId: sellers[0]?.id ?? null,
        facts: [
          { label: 'Policy', value: `${policy.number}, ${policy.customer}` },
          {
            label: 'Sold',
            value: `${formatDate(policy.sold)}, ${LINE_LABELS[policy.line]} in ${policy.state}`,
          },
          { label: 'Held', value: formatMoney(policy.held) },
          // With nothing left to fix for the seller, the reason is a rate, plan or limit.
          ...(blockers.length === 0
            ? policy.reasons.map((value) => ({ label: 'Held because', value }))
            : []),
        ],
        blockers,
      };
    }
    case 'PAYEE_REVIEW': {
      const [row] = await tx.query<{
        party: string;
        name: string;
        holder: string;
        bank: string;
        ending: string;
        on: string;
        by: string;
        match: string | null;
      }>(
        `SELECT m.party_id AS party, p.name, m.holder, m.bank_name AS bank, m.account_last4 AS ending,
                m.added_at::date::text AS "on", m.added_by AS by,
                (SELECT o.name || ', NPN ' || coalesce(o.npn, 'none') || ', ' || lower(o.status) FROM party o
                 WHERE lower(o.name) = lower(m.holder) LIMIT 1) AS match
         FROM payment_method m JOIN party p ON p.id = m.party_id WHERE m.id = $1`,
        [id],
      );
      if (!row) return EMPTY;
      return {
        ...EMPTY,
        partyId: row.party,
        facts: [
          { label: 'Producer', value: row.name },
          { label: 'Payee', value: row.holder },
          { label: 'Account', value: `${row.bank}, ending ${row.ending}` },
          { label: 'Added', value: `${formatDate(row.on)} by ${row.by}` },
          { label: 'In our records', value: row.match ?? 'No producer has that name' },
        ],
      };
    }
    case 'SIGNATURE_REVIEW': {
      const row = await getCase(ctx, id);
      return {
        ...EMPTY,
        partyId: row.partyId,
        facts: [
          { label: 'On the application', value: row.signature?.legal ?? row.name },
          { label: 'Signed as', value: row.signature?.signed ?? '' },
          { label: 'Their reason', value: row.signature?.reason ?? '' },
        ],
      };
    }
    case 'COMPLIANCE_REVIEW': {
      if (!seesSensitive(ctx)) return { ...EMPTY, partyId: id };
      const checks = await tx.query<{
        kind: string;
        detail: string;
        on: string;
        notice: string | null;
        findings: ScreeningFinding[];
      }>(
        `SELECT kind, detail, findings, updated_at::date::text AS "on", notice_on AS notice FROM credential_check
         WHERE party_id = $1 AND result = 'REVIEW' AND kind <> 'INSURANCE'`,
        [id],
      );
      const [party] = await tx.query<{ name: string; npn: string | null; home: string | null }>(
        'SELECT name, npn, home_state AS home FROM party WHERE id = $1',
        [id],
      );
      const [report] = await tx.query<{ id: string }>(
        `SELECT id FROM document WHERE party_id = $1 AND kind = 'BACKGROUND' ORDER BY uploaded_at DESC LIMIT 1`,
        [id],
      );
      const notice = checks.find((check) => check.notice)?.notice ?? null;
      const { adverse_wait_days: wait } = await loadParameters(ctx);
      return {
        ...EMPTY,
        partyId: id,
        documentId: report?.id ?? null,
        noticeOn: notice,
        refuseFrom: notice ? plusWorkingDays(notice, wait) : null,
        facts: [
          { label: 'Producer', value: `${party?.name ?? ''}, NPN ${party?.npn ?? 'none'}` },
          ...checks.flatMap((check) => [
            {
              label: check.kind === 'SANCTIONS' ? 'Sanctions screening' : 'Background check',
              value: check.detail,
            },
            { label: 'Reported to us', value: formatDate(check.on) },
            ...check.findings.flatMap((item) => [
              { label: 'What', value: item.what },
              { label: 'Where', value: item.where },
              { label: 'When', value: formatDate(item.on) },
              { label: 'How it ended', value: item.outcome },
              { label: 'Case', value: item.caseNumber },
              { label: 'Matched on', value: item.matchedOn },
            ]),
          ]),
        ],
      };
    }
    case 'INSURANCE_REVIEW': {
      const [cover] = await tx.query<{
        insurer: string;
        limit: string;
        ends: string;
        doc: string | null;
      }>(
        `SELECT detail AS insurer, limit_amount::text AS "limit", expires_on AS ends,
                (SELECT id FROM document d WHERE d.party_id = c.party_id AND kind = 'INSURANCE' AND status = 'WAITING'
                 ORDER BY uploaded_at DESC LIMIT 1) AS doc
         FROM credential_check c WHERE party_id = $1 AND kind = 'INSURANCE'`,
        [id],
      );
      const { eo_limit_min: minimum } = await loadParameters(ctx);
      return {
        ...EMPTY,
        partyId: id,
        documentId: cover?.doc ?? null,
        facts: cover
          ? [
              { label: 'Insurer', value: cover.insurer },
              {
                label: 'Limit typed',
                value: `${formatMoney(cover.limit)}, needs ${formatMoney(String(minimum))}`,
              },
              { label: 'Ends', value: formatDate(cover.ends) },
              { label: 'Certificate', value: cover.doc ? 'Added' : 'None' },
            ]
          : [],
      };
    }
    case 'CONDITION_LATE': {
      const [row] = await tx.query<{ party_id: string; label: string; due: string; by: string }>(
        'SELECT party_id, label, due_on AS due, set_by AS by FROM approval_condition WHERE id = $1',
        [id],
      );
      return row
        ? {
            ...EMPTY,
            partyId: row.party_id,
            facts: [
              { label: row.label, value: `Was due ${formatDate(row.due)}` },
              { label: 'Approved by', value: row.by },
            ],
          }
        : EMPTY;
    }
    case 'AGREEMENT_APPROVAL': {
      const [row] = await tx.query<{ party_id: string; by: string; reason: string }>(
        'SELECT g.party_id, u.name AS by, g.reason FROM pay_agreement g JOIN app_user u ON u.id = g.asked_by WHERE g.id = $1',
        [id],
      );
      return row
        ? {
            ...EMPTY,
            partyId: row.party_id,
            facts: [
              { label: 'Asked by', value: row.by },
              { label: 'Why', value: row.reason },
            ],
          }
        : EMPTY;
    }
    case 'PROFIT_APPROVAL': {
      const [row] = await tx.query<{ party_id: string; program_id: string }>(
        'SELECT party_id, program_id FROM profit_result WHERE id = $1',
        [id],
      );
      const result = row
        ? (await profitResults(ctx, row.program_id)).find((item) => item.id === id)
        : undefined;
      return row && result
        ? {
            ...EMPTY,
            partyId: row.party_id,
            facts: [
              { label: 'Entered by', value: result.enteredBy },
              ...result.steps.map((step) => ({ label: step.label, value: step.value })),
            ],
          }
        : EMPTY;
    }
    case 'WORKFLOW_STEP': {
      const found = await stepEvidence(ctx, id);
      return found ? { ...EMPTY, ...found } : EMPTY;
    }
    case 'DOCUMENT': {
      const [file] = await tx.query<{
        party_id: string;
        name: string;
        by: string;
        reading: { result?: Record<string, { value: string | null }> } | null;
      }>('SELECT party_id, name, uploaded_by AS by, reading FROM document WHERE id = $1', [id]);
      return {
        ...EMPTY,
        partyId: file?.party_id ?? null,
        documentId: id,
        facts: [
          { label: 'File', value: file?.name ?? '' },
          { label: 'Added by', value: file?.by ?? '' },
          ...Object.entries(file?.reading?.result ?? {}).flatMap(([label, item]) =>
            item.value
              ? [
                  {
                    label: `Read: ${label.replace(/([A-Z])/g, ' $1').toLowerCase()}`,
                    value: item.value,
                  },
                ]
              : [],
          ),
        ],
      };
    }
    case 'AUTHORITY': {
      const [ask] = await tx.query<{
        party_id: string;
        state: string;
        line: ProductLine;
        by: string;
        license: string | null;
      }>(
        `SELECT a.party_id, a.state, a.product_line AS line, a.asked_by AS by,
                (SELECT max(expires_on)::text FROM license l WHERE l.party_id = a.party_id AND l.state = a.state AND l.status = 'ACTIVE'
                 AND l.line_of_authority = CASE a.product_line WHEN 'PC' THEN 'PROPERTY_CASUALTY' WHEN 'GROUP' THEN 'HEALTH' ELSE 'LIFE' END) AS license
         FROM selling_authority a WHERE id = $1`,
        [id],
      );
      return ask
        ? {
            ...EMPTY,
            partyId: ask.party_id,
            facts: [
              { label: 'Wants to sell', value: `${LINE_LABELS[ask.line]} in ${ask.state}` },
              {
                label: 'License',
                value: ask.license
                  ? `Active until ${formatDate(ask.license)}`
                  : 'None there for this line',
              },
              { label: 'Asked by', value: ask.by },
            ],
          }
        : EMPTY;
    }
    case 'RECOVERY_APPROVAL': {
      const [ask] = await tx.query<{
        party_id: string;
        number: string;
        owed: string;
        reason: string;
        by: string;
      }>(
        `SELECT a.party_id, y.number, (a.advanced - a.repaid - a.recovered - a.written_off)::text AS owed, q.reason, u.name AS by
         FROM recovery_request q JOIN advance_account a ON a.id = q.account_id JOIN policy y ON y.id = a.policy_id
         JOIN app_user u ON u.id = q.asked_by WHERE q.id = $1`,
        [id],
      );
      return ask
        ? {
            ...EMPTY,
            partyId: ask.party_id,
            facts: [
              { label: 'Policy', value: ask.number },
              { label: 'Still owed', value: formatMoney(ask.owed) },
              { label: 'Asked by', value: ask.by },
              { label: 'Why', value: ask.reason },
            ],
          }
        : EMPTY;
    }
    default: {
      const [party] = await tx.query('SELECT 1 FROM party WHERE id = $1', [id]);
      return { ...EMPTY, partyId: party ? id : null };
    }
  }
};
