import { type IsoDate, type ProductLine, addDays, dec, money } from '@pmc/domain';
import { LINE_LABELS } from './clearance.js';
import type { Ctx } from './context.js';
import { teamOf } from './hierarchy.js';
import { listExpiries } from './expiries.js';
import { yearEndTotals } from './statements.js';

export interface Filters {
  readonly from: IsoDate;
  readonly to: IsoDate;
  readonly line: ProductLine | null;
  readonly state: string | null;
  readonly level: string | null;
  readonly partyId: string | null;
  /** Counts everyone below the chosen producer too. */
  readonly team: boolean;
}
/** The same filters with the producer turned into everyone they stand for. */
export type Resolved = Omit<Filters, 'partyId' | 'team'> & {
  readonly partyIds: readonly string[] | null;
};

export type Kind = 'text' | 'money' | 'number' | 'date' | 'percent';
export interface Report {
  readonly key: string;
  readonly title: string;
  readonly about: string;
  readonly columns: { readonly key: string; readonly label: string; readonly kind: Kind }[];
  readonly rows: Record<string, unknown>[];
  readonly total: Record<string, unknown> | null;
  /** How the figures were checked against payment runs and the ledger. */
  readonly ties: { readonly label: string; readonly amount: string; readonly ok: boolean | null }[];
}

export const column = (key: string, label: string, kind: Kind = 'text') => ({ key, label, kind });
export const params = (filters: Resolved): unknown[] => [
  filters.from,
  filters.to,
  filters.line,
  filters.state,
  filters.level,
  filters.partyIds,
];
export const resolve = async (
  ctx: Ctx,
  { partyId, team, ...rest }: Filters,
): Promise<Resolved> => ({
  ...rest,
  partyIds: partyId === null ? null : team ? [partyId, ...(await teamOf(ctx, partyId))] : [partyId],
});

/** Level on a date, so a report about last year uses last year's level. */
export const levelOn = (party: string, date: string): string =>
  `(SELECT c.level FROM contract c WHERE c.party_id = ${party} AND c.effective_from <= ${date}
     AND (c.effective_to IS NULL OR c.effective_to >= ${date}) LIMIT 1)`;
/** Policies a filter keeps. Used by every report about policies, so they agree. */
export const POLICY_FILTER = `($3::text IS NULL OR d.product_line = $3) AND ($4::text IS NULL OR y.state = $4)
  AND ($5::text IS NULL OR ${levelOn('s.party_id', 'y.sale_date')} = $5) AND ($6::uuid[] IS NULL OR s.party_id = ANY($6))`;
/** Commission lines a filter keeps. Bonuses have no policy, so a state filter leaves them out. */
export const LINE_FILTER = `l.earned_on BETWEEN $1 AND $2 AND l.status = 'READY'
  AND ($3::text IS NULL OR d.product_line = $3) AND ($4::text IS NULL OR y.state = $4)
  AND ($5::text IS NULL OR ${levelOn('l.party_id', 'l.earned_on')} = $5) AND ($6::uuid[] IS NULL OR l.party_id = ANY($6))`;
export const LINES = `commission_line l LEFT JOIN policy y ON y.id = l.policy_id LEFT JOIN product d ON d.id = y.product_id
  LEFT JOIN commission_run r ON r.id = l.run_id JOIN party p ON p.id = l.party_id`;

const sum = (rows: readonly Record<string, unknown>[], key: string): string =>
  money(rows.reduce((total, row) => total.plus(String(row[key] ?? 0)), dec(0)));

const commissionByLine = async (ctx: Ctx, filters: Resolved): Promise<Omit<Report, 'key'>> => {
  const rows = await ctx.tx.query<Record<string, string>>(
    `SELECT coalesce(d.product_line, 'NONE') AS line,
            coalesce(sum(l.amount) FILTER (WHERE l.kind IN ('COMMISSION', 'ADJUSTMENT', 'TOP_UP')), 0)::text AS commission,
            coalesce(sum(l.amount) FILTER (WHERE l.kind = 'OVERRIDE'), 0)::text AS overrides,
            coalesce(sum(l.amount) FILTER (WHERE l.kind = 'BONUS'), 0)::text AS bonus,
            coalesce(sum(l.amount) FILTER (WHERE l.kind = 'CHARGEBACK'), 0)::text AS chargebacks,
            coalesce(sum(l.amount) FILTER (WHERE l.kind IN ('ADVANCE', 'RECOVERY', 'LOAN', 'LOAN_REPAID', 'DRAW', 'DRAW_REPAID')), 0)::text AS advances,
            sum(l.amount)::text AS total,
            coalesce(sum(l.amount) FILTER (WHERE r.status = 'PAID'), 0)::text AS "inRuns",
            coalesce(sum(l.amount) FILTER (WHERE r.status IS DISTINCT FROM 'PAID'), 0)::text AS waiting
     FROM ${LINES} WHERE ${LINE_FILTER} GROUP BY 1 ORDER BY sum(l.amount) DESC`,
    params(filters),
  );
  const money = [
    'commission',
    'overrides',
    'bonus',
    'chargebacks',
    'advances',
    'total',
    'inRuns',
    'waiting',
  ];
  return {
    title: 'Commission by line',
    about: 'What was earned, by product line, and how much has been through a payment run.',
    columns: [
      column('line', 'Product line'),
      column('commission', 'Commission', 'money'),
      column('overrides', 'Overrides', 'money'),
      column('bonus', 'Bonuses', 'money'),
      column('chargebacks', 'Chargebacks', 'money'),
      column('advances', 'Advances and loans', 'money'),
      column('total', 'Total', 'money'),
      column('inRuns', 'In paid runs', 'money'),
      column('waiting', 'Waiting for a run', 'money'),
    ],
    rows: rows.map((row) => ({
      ...row,
      line: LINE_LABELS[row.line as ProductLine] ?? 'No policy',
    })),
    total: Object.fromEntries([['line', 'Total'], ...money.map((key) => [key, sum(rows, key)])]),
    ties: await tieToLedger(ctx),
  };
};

/** Two sides of the same money, compared over everything ever posted. */
const tieToLedger = async (ctx: Ctx): Promise<Report['ties']> => {
  const [row] = await ctx.tx.query<Record<'activity' | 'ledger' | 'paid' | 'cash', string>>(
    `SELECT (SELECT coalesce(sum(l.amount), 0) FROM commission_line l JOIN commission_run r ON r.id = l.run_id
               WHERE r.status = 'PAID')::text AS activity,
            (SELECT coalesce(sum(debit - credit), 0) FROM journal_entry
               WHERE run_id IS NOT NULL AND account IN ('Commission expense', 'Agent advances receivable', 'Loans and draws receivable'))::text AS ledger,
            (SELECT coalesce(sum(p.paid), 0) FROM payment p JOIN commission_run r ON r.id = p.run_id
               WHERE r.status = 'PAID')::text AS paid,
            (SELECT coalesce(sum(credit - debit), 0) FROM journal_entry WHERE account IN ('Cash clearing', 'Tax withheld payable'))::text AS cash`,
  );
  if (!row) return [];
  return [
    { label: 'All lines in paid runs', amount: row.activity, ok: null },
    {
      label: 'Expense and advances in the ledger',
      amount: row.ledger,
      ok: dec(row.activity).equals(row.ledger),
    },
    { label: 'Paid in all runs', amount: row.paid, ok: null },
    {
      label: 'Cash and tax withheld in the ledger',
      amount: row.cash,
      ok: dec(row.paid).equals(row.cash),
    },
  ];
};

const persistencyReport = async (ctx: Ctx, filters: Resolved): Promise<Omit<Report, 'key'>> => {
  const rows = await ctx.tx.query<Record<string, string>>(
    `SELECT p.name AS producer, count(*)::int AS policies,
            sum(y.annual_premium * s.credit_pct / 100)::numeric(14,2)::text AS issued,
            coalesce(sum(y.annual_premium * s.credit_pct / 100) FILTER
              (WHERE y.ended_on IS NULL OR y.ended_on >= y.effective_on + interval '13 months'), 0)::numeric(14,2)::text AS kept
     FROM policy y JOIN policy_seller s ON s.policy_id = y.id JOIN party p ON p.id = s.party_id
     JOIN product d ON d.id = y.product_id
     WHERE y.effective_on BETWEEN $1 AND $2 AND y.effective_on <= $7::date - interval '13 months'
       AND y.end_reason IS DISTINCT FROM 'FREE_LOOK' AND ${POLICY_FILTER}
     GROUP BY p.name ORDER BY p.name`,
    [...params(filters), ctx.today],
  );
  const share = (kept: string, issued: string): string | null =>
    dec(issued).isZero() ? null : dec(kept).dividedBy(issued).times(100).toFixed(1);
  const [issued, kept] = [sum(rows, 'issued'), sum(rows, 'kept')];
  return {
    title: 'Persistency',
    about:
      'Of the policies that started in this period and are at least 13 months old, how much premium lasted 13 months.',
    columns: [
      column('producer', 'Producer'),
      column('policies', 'Policies', 'number'),
      column('issued', 'Premium issued', 'money'),
      column('kept', 'Still in force at 13 months', 'money'),
      column('persistency', 'Persistency', 'percent'),
    ],
    rows: rows.map((row) => ({ ...row, persistency: share(row.kept ?? '0', row.issued ?? '0') })),
    total: {
      producer: 'Total',
      policies: rows.reduce((n, row) => n + Number(row.policies), 0),
      issued,
      kept,
      persistency: share(kept, issued),
    },
    ties: [],
  };
};

const chargebackReport = async (ctx: Ctx, filters: Resolved): Promise<Omit<Report, 'key'>> => {
  const rows = await ctx.tx.query<Record<string, string>>(
    `SELECT l.earned_on AS date, p.name AS producer, y.number AS policy, y.end_reason AS reason, l.amount::text AS amount,
            CASE WHEN r.status = 'PAID' THEN r.period_end END AS run
     FROM ${LINES} WHERE l.kind = 'CHARGEBACK' AND ${LINE_FILTER} ORDER BY l.earned_on DESC, p.name LIMIT 5000`,
    params(filters),
  );
  return {
    title: 'Chargebacks',
    about: 'Commission taken back because a policy ended early.',
    columns: [
      column('date', 'Date', 'date'),
      column('producer', 'Producer'),
      column('policy', 'Policy'),
      column('reason', 'Why'),
      column('run', 'In run to', 'date'),
      column('amount', 'Amount', 'money'),
    ],
    rows: rows.map((row) => ({
      ...row,
      reason: (row.reason ?? '').toLowerCase().replace('_', ' '),
    })),
    total: { date: 'Total', amount: sum(rows, 'amount') },
    ties: [],
  };
};

const advanceReport = async (ctx: Ctx, filters: Resolved): Promise<Omit<Report, 'key'>> => {
  const rows = await ctx.tx.query<Record<string, string>>(
    `SELECT p.name AS producer, y.number AS policy, a.opened_on AS opened, y.status, a.advanced::text,
            (a.repaid + a.recovered)::text AS repaid, a.written_off::text AS "writtenOff",
            (a.advanced - a.repaid - a.recovered - a.written_off)::text AS owed
     FROM advance_account a JOIN party p ON p.id = a.party_id JOIN policy y ON y.id = a.policy_id
     JOIN product d ON d.id = y.product_id JOIN LATERAL (SELECT a.party_id) s ON true
     WHERE a.opened_on BETWEEN $1 AND $2 AND ${POLICY_FILTER} AND a.advanced - a.repaid - a.recovered - a.written_off > 0
     ORDER BY a.advanced - a.repaid - a.recovered - a.written_off DESC`,
    params(filters),
  );
  const [tie] = await ctx.tx.query<{ owed: string; ledger: string; waiting: string }>(
    `SELECT (SELECT coalesce(sum(advanced - repaid - recovered - written_off), 0) FROM advance_account)::text AS owed,
            (SELECT coalesce(sum(debit - credit), 0) FROM journal_entry WHERE account = 'Agent advances receivable')::text AS ledger,
            (SELECT coalesce(sum(l.amount), 0) FROM commission_line l LEFT JOIN commission_run r ON r.id = l.run_id
               WHERE l.kind IN ('ADVANCE', 'RECOVERY') AND l.status = 'READY' AND r.status IS DISTINCT FROM 'PAID')::text AS waiting`,
  );
  return {
    title: 'Advances owed',
    about: 'Commission paid early and not yet earned back.',
    columns: [
      column('producer', 'Producer'),
      column('policy', 'Policy'),
      column('status', 'Policy status'),
      column('opened', 'Opened', 'date'),
      column('advanced', 'Advanced', 'money'),
      column('repaid', 'Paid back', 'money'),
      column('writtenOff', 'Written off', 'money'),
      column('owed', 'Still owed', 'money'),
    ],
    rows: rows.map((row) => ({ ...row, status: row.status === 'ENDED' ? 'Ended' : 'In force' })),
    total: {
      producer: 'Total',
      ...Object.fromEntries(
        ['advanced', 'repaid', 'writtenOff', 'owed'].map((key) => [key, sum(rows, key)]),
      ),
    },
    ties: tie
      ? [
          { label: 'Owed on every account', amount: tie.owed, ok: null },
          { label: 'Advances in the ledger', amount: tie.ledger, ok: null },
          {
            label: 'Waiting for the next run',
            amount: tie.waiting,
            ok: dec(tie.ledger).plus(tie.waiting).equals(tie.owed),
          },
        ]
      : [],
  };
};

const expiringReport = async (ctx: Ctx, filters: Resolved): Promise<Omit<Report, 'key'>> => {
  const days = Math.max(
    0,
    Math.round((Date.parse(filters.to) - Date.parse(ctx.today)) / 86_400_000),
  );
  const rows = (await listExpiries(ctx, { days }))
    .filter((row) => !filters.partyIds || filters.partyIds.includes(row.partyId))
    .filter((row) => !filters.state || row.state === null || row.state === filters.state);
  const names = {
    LICENSE: 'License',
    APPOINTMENT: 'Appointment',
    INSURANCE: 'E&O cover',
    DOCUMENT: 'Document',
  };
  return {
    title: 'Expiring licenses',
    about:
      'Licenses, appointments, cover and documents that end by the last day chosen, soonest first.',
    columns: [
      column('expiresOn', 'Ends', 'date'),
      column('producer', 'Producer'),
      column('what', 'What'),
      column('state', 'State'),
      column('detail', 'Detail'),
    ],
    rows: rows.map((row) => ({
      expiresOn: row.expiresOn,
      producer: row.partyName,
      what: names[row.kind],
      state: row.state ?? '',
      detail:
        row.kind === 'INSURANCE' || row.kind === 'DOCUMENT'
          ? row.detail
          : row.detail.toLowerCase().replaceAll('_', ' '),
    })),
    total: null,
    ties: [],
  };
};

const onboardingReport = async (ctx: Ctx, filters: Resolved): Promise<Omit<Report, 'key'>> => {
  const rows = await ctx.tx.query<Record<string, string>>(
    `SELECT p.name AS producer, c.source, c.status, c.created_at::date::text AS started, c.submitted_at::date::text AS submitted,
            c.decided_at::date::text AS decided, u.name AS owner,
            round((extract(epoch FROM coalesce(c.decided_at, now()) - c.created_at) / 86400)::numeric, 1)::text AS days
     FROM onboarding_case c JOIN party p ON p.id = c.party_id LEFT JOIN app_user u ON u.id = c.owner_id
     WHERE c.created_at::date BETWEEN $1 AND $2 AND ($3::text IS NULL OR $3 = ANY(c.requested_lines))
       AND ($4::text IS NULL OR $4 = ANY(c.requested_states)) AND ($5::text IS NULL OR ${levelOn('c.party_id', 'current_date')} = $5)
       AND ($6::uuid[] IS NULL OR c.party_id = ANY($6)) ORDER BY c.created_at DESC`,
    params(filters),
  );
  const approved = rows
    .filter((row) => row.status === 'APPROVED')
    .map((row) => Number(row.days))
    .sort((a, b) => a - b);
  const middle = approved.length ? (approved[Math.floor((approved.length - 1) / 2)] ?? 0) : null;
  return {
    title: 'Time to onboard',
    about:
      middle === null
        ? 'No application in this period has been approved.'
        : `Half of the approved applications took ${middle} days or less.`,
    columns: [
      column('producer', 'Producer'),
      column('source', 'Came from'),
      column('status', 'Status'),
      column('owner', 'Owner'),
      column('started', 'Started', 'date'),
      column('submitted', 'Submitted', 'date'),
      column('decided', 'Decided', 'date'),
      column('days', 'Days', 'number'),
    ],
    rows: rows.map((row) => ({
      ...row,
      source: row.source === 'INVITATION' ? 'Invitation' : 'Public link',
      status:
        (
          { APPROVED: 'Approved', DECLINED: 'Closed', IN_PROGRESS: 'In progress' } as Record<
            string,
            string
          >
        )[row.status ?? ''] ?? 'In review',
    })),
    total: null,
    ties: [],
  };
};

const yearEndReport = async (ctx: Ctx, filters: Resolved): Promise<Omit<Report, 'key'>> => {
  const year = Number(filters.to.slice(0, 4));
  const rows = (await yearEndTotals(ctx, year)).filter(
    (row) => !filters.partyIds || filters.partyIds.includes(row.partyId),
  );
  return {
    title: 'Year-end totals',
    about: `Cash paid to each payee in ${year}, as input for 1099 preparation. It decides nothing about tax.`,
    columns: [
      column('name', 'Payee'),
      column('npn', 'NPN'),
      column('payments', 'Payments', 'number'),
      column('taxForm', 'W-9'),
      column('treatment', 'Tax treatment'),
      column('report', 'Report it'),
      column('withheld', 'Tax withheld', 'money'),
      column('paid', 'Paid in the year', 'money'),
    ],
    rows: rows.map((row) => ({
      ...row,
      treatment: { REPORTED: 'Reported', NOT_REPORTED: 'Not reported', WITHHELD: 'Withheld' }[
        row.treatment
      ],
      report: row.report ? 'Yes' : 'No',
    })),
    total: {
      name: 'Total',
      payments: rows.reduce((n, row) => n + row.payments, 0),
      withheld: sum(
        rows.map((row) => ({ ...row })),
        'withheld',
      ),
      paid: sum(
        rows.map((row) => ({ ...row })),
        'paid',
      ),
    },
    ties: [],
  };
};

const REPORTS = {
  'commission-by-line': commissionByLine,
  persistency: persistencyReport,
  chargebacks: chargebackReport,
  'advances-owed': advanceReport,
  'expiring-licenses': expiringReport,
  'time-to-onboard': onboardingReport,
  'year-end': yearEndReport,
} as const;
export type ReportKey = keyof typeof REPORTS;
export const REPORT_KEYS = Object.keys(REPORTS) as [ReportKey, ...ReportKey[]];

export const runReport = async (ctx: Ctx, key: ReportKey, filters: Filters): Promise<Report> => ({
  key,
  ...(await REPORTS[key](ctx, await resolve(ctx, filters))),
});

export interface Insights {
  readonly premiumByMonth: { readonly month: string; readonly amount: string }[];
  readonly commissionByMonth: { readonly month: string; readonly amount: string }[];
  readonly premiumByLine: { readonly line: ProductLine; readonly amount: string }[];
  readonly premiumByState: { readonly state: string; readonly amount: string }[];
  readonly producers: {
    readonly id: string;
    readonly name: string;
    readonly policies: number;
    readonly premium: string;
    readonly earned: string;
  }[];
  /** What each agency's or manager's own sales and team bring in together (FIX-16). */
  readonly teams: {
    readonly id: string;
    readonly name: string;
    readonly people: number;
    readonly policies: number;
    readonly own: string;
    readonly premium: string;
  }[];
  readonly totals: {
    readonly premium: string;
    readonly policies: number;
    readonly earned: string;
    readonly chargebacks: string;
    readonly held: string;
  };
}

/** REP-6: figures for managers, all under the same filters. */
export const insights = async (ctx: Ctx, filters: Filters): Promise<Insights> => {
  const { tx } = ctx;
  const values = params(await resolve(ctx, filters));
  const SOLD = `policy y JOIN policy_seller s ON s.policy_id = y.id JOIN product d ON d.id = y.product_id
    WHERE y.sale_date BETWEEN $1 AND $2 AND ${POLICY_FILTER}`;
  const PREMIUM = 'coalesce(sum(y.annual_premium * s.credit_pct / 100), 0)::numeric(14,2)::text';
  const [sold] = await tx.query<{ premium: string; policies: number }>(
    `SELECT ${PREMIUM} AS premium, count(DISTINCT y.id)::int AS policies FROM ${SOLD}`,
    values,
  );
  const [earned] = await tx.query<{ earned: string; chargebacks: string }>(
    `SELECT coalesce(sum(l.amount) FILTER (WHERE l.kind NOT IN ('ADVANCE', 'RECOVERY', 'LOAN', 'LOAN_REPAID', 'DRAW', 'DRAW_REPAID')), 0)::text AS earned,
            coalesce(sum(l.amount) FILTER (WHERE l.kind = 'CHARGEBACK'), 0)::text AS chargebacks
     FROM ${LINES} WHERE ${LINE_FILTER}`,
    values,
  );
  const [held] = await tx.query<{ held: string }>(
    `SELECT coalesce(sum(l.amount), 0)::text AS held FROM ${LINES} WHERE ${LINE_FILTER.replace("'READY'", "'HELD'")}`,
    values,
  );
  const months = (inner: string): Promise<{ month: string; amount: string }[]> =>
    tx.query(
      `SELECT to_char(m, 'YYYY-MM') AS month, coalesce(x.amount, 0)::numeric(14,2)::text AS amount
       FROM generate_series(date_trunc('month', $1::date), date_trunc('month', $2::date), interval '1 month') m
       LEFT JOIN (${inner}) x ON x.month = m ORDER BY m`,
      values,
    );
  return {
    totals: {
      premium: sold?.premium ?? '0',
      policies: sold?.policies ?? 0,
      earned: earned?.earned ?? '0',
      chargebacks: earned?.chargebacks ?? '0',
      held: held?.held ?? '0',
    },
    premiumByMonth: await months(
      `SELECT date_trunc('month', y.sale_date) AS month, sum(y.annual_premium * s.credit_pct / 100) AS amount FROM ${SOLD} GROUP BY 1`,
    ),
    commissionByMonth: await months(
      `SELECT date_trunc('month', l.earned_on) AS month, sum(l.amount) AS amount FROM ${LINES}
       WHERE l.kind NOT IN ('ADVANCE', 'RECOVERY', 'LOAN', 'LOAN_REPAID', 'DRAW', 'DRAW_REPAID') AND ${LINE_FILTER} GROUP BY 1`,
    ),
    premiumByLine: await tx.query(
      `SELECT d.product_line AS line, ${PREMIUM} AS amount FROM ${SOLD} GROUP BY 1 ORDER BY sum(y.annual_premium * s.credit_pct / 100) DESC`,
      values,
    ),
    premiumByState: await tx.query(
      `SELECT y.state, ${PREMIUM} AS amount FROM ${SOLD} GROUP BY 1 ORDER BY sum(y.annual_premium * s.credit_pct / 100) DESC LIMIT 10`,
      values,
    ),
    teams: await tx.query(
      // UNION keeps each pair once, so a policy sold in a team is never counted twice.
      `WITH RECURSIVE below AS (
         SELECT h.upper_id AS top, h.lower_id AS id FROM hierarchy_link h WHERE h.kind = 'COMPENSATION'
           AND h.effective_from <= $7 AND (h.effective_to IS NULL OR h.effective_to >= $7)
         UNION SELECT b.top, h.lower_id FROM below b JOIN hierarchy_link h ON h.upper_id = b.id AND h.kind = 'COMPENSATION'
           AND h.effective_from <= $7 AND (h.effective_to IS NULL OR h.effective_to >= $7)),
       members AS (SELECT top, id FROM below UNION SELECT top, top FROM below),
       sold AS (SELECT y.id, s.party_id, y.annual_premium * s.credit_pct / 100 AS premium FROM ${SOLD})
       SELECT p.id, p.name, (SELECT count(*) FROM below b WHERE b.top = p.id)::int AS people,
              count(DISTINCT sold.id)::int AS policies,
              coalesce(sum(sold.premium) FILTER (WHERE sold.party_id = p.id), 0)::numeric(14,2)::text AS own,
              sum(sold.premium)::numeric(14,2)::text AS premium
       FROM members m JOIN sold ON sold.party_id = m.id JOIN party p ON p.id = m.top
       GROUP BY p.id, p.name ORDER BY sum(sold.premium) DESC LIMIT 25`,
      [...values, ctx.today],
    ),
    producers: await tx.query(
      `SELECT p.id, p.name, x.policies, x.premium::numeric(14,2)::text AS premium,
              (SELECT coalesce(sum(l.amount), 0) FROM commission_line l WHERE l.party_id = p.id AND l.status = 'READY'
                 AND l.kind NOT IN ('ADVANCE', 'RECOVERY', 'LOAN', 'LOAN_REPAID', 'DRAW', 'DRAW_REPAID') AND l.earned_on BETWEEN $1 AND $2)::text AS earned
       FROM (SELECT s.party_id, count(*)::int AS policies, sum(y.annual_premium * s.credit_pct / 100) AS premium
             FROM ${SOLD} GROUP BY s.party_id) x JOIN party p ON p.id = x.party_id ORDER BY x.premium DESC LIMIT 25`,
      values,
    ),
  };
};

/** The filter a page starts with: the last twelve months up to today. */
export const defaultPeriod = (today: IsoDate): { from: IsoDate; to: IsoDate } => ({
  from: addDays(today, -364),
  to: today,
});
