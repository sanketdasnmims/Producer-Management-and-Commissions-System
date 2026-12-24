import {
  type HierarchyLink,
  type IsoDate,
  type ProductLine,
  addMonths,
  dec,
  isActiveOn,
  persistency,
  uplineChain,
} from '@pmc/domain';
import { notFound } from '../http/errors.js';
import { type LineDetail, listLines } from './commissions.js';
import { type Ctx, isOperations } from './context.js';
import { loadLinks } from './hierarchy.js';
import { openStandings } from './incentives.js';
import { educationGaps } from './people.js';
import { listPayments, nextPay } from './runs.js';
import { listExpiries } from './sync.js';

export interface ChainStep {
  readonly id: string;
  readonly name: string;
  readonly level: string | null;
  readonly since: IsoDate | null;
}

/** From the top of the hierarchy down to the producer, on one day. */
export const chainFor = async (
  ctx: Ctx,
  partyId: string,
  line: ProductLine,
  date: IsoDate,
  links?: readonly HierarchyLink[],
): Promise<ChainStep[]> => {
  const all = links ?? (await loadLinks(ctx));
  const ids = [...uplineChain(all, partyId, 'COMPENSATION', line, date).reverse(), partyId];
  const rows = await ctx.tx.query<{
    id: string;
    name: string;
    level: string | null;
    since: IsoDate | null;
  }>(
    `SELECT p.id, p.name, c.level, c.effective_from AS since FROM party p LEFT JOIN LATERAL
       (SELECT level, effective_from FROM contract WHERE party_id = p.id AND effective_from <= $2
          AND (effective_to IS NULL OR effective_to >= $2) LIMIT 1) c ON true WHERE p.id = ANY($1)`,
    [ids, date],
  );
  return ids.flatMap((id) => rows.find((row) => row.id === id) ?? []);
};

/** One card per product line the producer is paid on, with who is above them (HIE-1, HIE-2). */
export const hierarchiesFor = async (ctx: Ctx, partyId: string, date: IsoDate) => {
  const links = await loadLinks(ctx);
  const plans = await ctx.tx.query<{ line: ProductLine; plan: string; from: IsoDate }>(
    `SELECT a.product_line AS line, c.name AS plan, a.effective_from AS "from" FROM plan_assignment a
     JOIN commission_plan c ON c.code = a.plan_code
     WHERE a.party_id = $1 AND a.effective_from <= $2 AND (a.effective_to IS NULL OR a.effective_to >= $2)
     ORDER BY a.product_line`,
    [partyId, date],
  );
  const [terms] = await ctx.tx.query<{ level: string; months: number }>(
    `SELECT level, advance_months AS months FROM contract WHERE party_id = $1 AND effective_from <= $2
       AND (effective_to IS NULL OR effective_to >= $2) LIMIT 1`,
    [partyId, date],
  );
  const lines: { line: ProductLine; plan: string | null; from: IsoDate | null }[] =
    plans.length > 0 ? plans : [{ line: 'LIFE', plan: null, from: null }];
  const cards = [];
  for (const item of lines) {
    const link = links.find(
      (one) =>
        one.lowerId === partyId &&
        one.kind === 'COMPENSATION' &&
        isActiveOn(one, date) &&
        (one.productLine === null || one.productLine === item.line),
    );
    cards.push({
      ...item,
      level: terms?.level ?? null,
      advanceMonths: terms?.months ?? 0,
      uplineSince: link?.effectiveFrom ?? null,
      chain: await chainFor(ctx, partyId, item.line, date, links),
    });
  }
  return cards;
};

export interface PolicyRecord {
  readonly id: string;
  readonly number: string;
  readonly status: string;
  readonly product: string;
  readonly productLine: ProductLine;
  readonly customer: string;
  readonly state: string;
  readonly saleDate: IsoDate;
  readonly effectiveOn: IsoDate;
  readonly termEndsOn: IsoDate;
  readonly endedOn: IsoDate | null;
  readonly endReason: string | null;
  readonly annualPremium: string;
  readonly monthlyPremium: string;
  readonly insuredAge: number | null;
  readonly faceAmount: string | null;
  readonly premiumMode: string | null;
  readonly paidBy: string | null;
  readonly servicingId: string | null;
  readonly servicingAgent: string | null;
  readonly paidTo: IsoDate | null;
  readonly sellers: {
    readonly partyId: string;
    readonly name: string;
    readonly pct: string;
    readonly plan: string;
    readonly problems: string[];
    readonly chain: ChainStep[];
  }[];
  readonly balances: Record<
    'premium' | 'earned' | 'held' | 'waiting' | 'paid' | 'chargebacks',
    string
  >;
  readonly debts: {
    readonly id: string;
    readonly partyId: string;
    readonly name: string;
    readonly advanced: string;
    readonly owed: string;
    readonly writtenOff: string;
    readonly secured: boolean;
  }[];
  readonly events: {
    readonly id: string;
    readonly sourceEventId: string;
    readonly kind: string;
    readonly amount: string;
    readonly date: IsoDate;
    readonly earned: string;
    readonly payable: string;
  }[];
  readonly lines: LineDetail[];
  readonly activity: { readonly at: string; readonly actor: string; readonly summary: string }[];
}

export const getPolicy = async (ctx: Ctx, id: string): Promise<PolicyRecord> => {
  const { tx } = ctx;
  const [policy] = await tx.query<
    Omit<PolicyRecord, 'sellers' | 'balances' | 'debts' | 'events' | 'lines' | 'activity'>
  >(
    `SELECT y.id, y.number, y.status, d.name AS product, d.product_line AS "productLine", y.customer, y.state,
            y.sale_date AS "saleDate", y.effective_on AS "effectiveOn", y.term_ends_on AS "termEndsOn",
            y.ended_on AS "endedOn", y.end_reason AS "endReason", y.annual_premium::text AS "annualPremium",
            y.monthly_premium::text AS "monthlyPremium", y.insured_age AS "insuredAge", y.face_amount::text AS "faceAmount",
            y.premium_mode AS "premiumMode", y.paid_by AS "paidBy",
            y.servicing_id AS "servicingId", (SELECT name FROM party WHERE id = y.servicing_id) AS "servicingAgent",
            (SELECT max(event_date) FROM premium_event e WHERE e.policy_id = y.id AND e.kind = 'COLLECTED') AS "paidTo"
     FROM policy y JOIN product d ON d.id = y.product_id WHERE y.id = $1`,
    [id],
  );
  if (!policy) throw notFound('That policy');
  const sellers = await tx.query<{
    partyId: string;
    name: string;
    pct: string;
    plan: string;
    problems: string[];
  }>(
    `SELECT s.party_id AS "partyId", p.name, s.premium_pct::float::text AS pct, c.name AS plan, s.ineligible_because AS problems
     FROM policy_seller s JOIN party p ON p.id = s.party_id JOIN commission_plan c ON c.code = s.plan_code
     WHERE s.policy_id = $1 ORDER BY s.premium_pct DESC, p.name`,
    [id],
  );
  const links = await loadLinks(ctx);
  const withChains: PolicyRecord['sellers'][number][] = [];
  for (const seller of sellers) {
    withChains.push({
      ...seller,
      chain: await chainFor(ctx, seller.partyId, policy.productLine, policy.saleDate, links),
    });
  }
  const [balances] = await tx.query<PolicyRecord['balances']>(
    `SELECT (SELECT coalesce(sum(amount), 0) FROM premium_event WHERE policy_id = $1 AND status = 'POSTED'
               AND kind = CASE WHEN EXISTS (SELECT 1 FROM premium_event WHERE policy_id = $1 AND kind = 'COLLECTED')
                               THEN 'COLLECTED' ELSE 'ISSUED' END)::text AS premium,
            coalesce(sum(l.amount) FILTER (WHERE l.status = 'READY' AND l.kind IN ('COMMISSION', 'OVERRIDE', 'ADJUSTMENT')), 0)::text AS earned,
            coalesce(sum(l.amount) FILTER (WHERE l.status = 'HELD'), 0)::text AS held,
            coalesce(sum(l.amount) FILTER (WHERE l.status = 'READY' AND r.status IS DISTINCT FROM 'PAID'), 0)::text AS waiting,
            coalesce(sum(l.amount) FILTER (WHERE l.status = 'READY' AND r.status = 'PAID'), 0)::text AS paid,
            coalesce(sum(l.amount) FILTER (WHERE l.status = 'READY' AND l.kind = 'CHARGEBACK'), 0)::text AS chargebacks
     FROM commission_line l LEFT JOIN commission_run r ON r.id = l.run_id WHERE l.policy_id = $1`,
    [id],
  );
  return {
    ...policy,
    sellers: withChains,
    balances: balances ?? {
      premium: '0',
      earned: '0',
      held: '0',
      waiting: '0',
      paid: '0',
      chargebacks: '0',
    },
    debts: await tx.query(
      `SELECT a.id, a.party_id AS "partyId", p.name, a.advanced::text, a.written_off::text AS "writtenOff",
              (a.advanced - a.repaid - a.recovered - a.written_off)::text AS owed, $2 <> 'ENDED' AS secured
       FROM advance_account a JOIN party p ON p.id = a.party_id WHERE a.policy_id = $1`,
      [id, policy.status],
    ),
    events: await tx.query(
      `SELECT e.id, e.source_event_id AS "sourceEventId", e.kind, e.amount::text, e.event_date AS date,
              coalesce((SELECT sum(amount) FROM commission_line l WHERE l.event_id = e.id AND l.status = 'READY'
                 AND l.kind NOT IN ('ADVANCE', 'RECOVERY', 'LOAN', 'LOAN_REPAID', 'DRAW', 'DRAW_REPAID')), 0)::text AS earned,
              coalesce((SELECT sum(amount) FROM commission_line l WHERE l.event_id = e.id AND l.status = 'READY'), 0)::text AS payable
       FROM premium_event e WHERE e.policy_id = $1 AND e.status = 'POSTED' ORDER BY e.seq DESC`,
      [id],
    ),
    lines: await listLines(ctx, { policyId: id, limit: 2000 }),
    activity: await tx.query(
      `SELECT at::text, actor, summary FROM audit_event WHERE subject_type = 'policy' AND subject_id = $1 ORDER BY id DESC LIMIT 50`,
      [id],
    ),
  };
};

export interface DebtStep {
  readonly date: IsoDate;
  readonly what: string;
  readonly amount: string;
  readonly balance: string;
}

/** How one advance was paid out and paid back, with what is owed after each step. */
export const advanceHistory = async (ctx: Ctx, accountId: string): Promise<DebtStep[]> => {
  const [account] = await ctx.tx.query<{
    policy_id: string;
    party_id: string;
    written_off: string;
  }>('SELECT policy_id, party_id, written_off FROM advance_account WHERE id = $1', [accountId]);
  if (!account || (!isOperations(ctx) && account.party_id !== ctx.actor.partyId))
    throw notFound('That advance');
  const lines = await ctx.tx.query<{ date: IsoDate; kind: string; amount: string }>(
    `SELECT earned_on AS date, kind, amount::text FROM commission_line
     WHERE policy_id = $1 AND party_id = $2 AND kind IN ('ADVANCE', 'RECOVERY') AND status = 'READY' ORDER BY seq`,
    [account.policy_id, account.party_id],
  );
  let balance = dec(0);
  const steps = lines.map((line) => {
    balance = balance.plus(line.amount);
    return {
      date: line.date,
      what: line.kind === 'ADVANCE' ? 'Advance paid' : 'Paid back',
      amount: line.amount,
      balance: balance.toFixed(2),
    };
  });
  if (!dec(account.written_off).isZero()) {
    balance = balance.minus(account.written_off);
    steps.push({
      date: ctx.today,
      what: 'Written off',
      amount: dec(account.written_off).negated().toFixed(2),
      balance: balance.toFixed(2),
    });
  }
  return steps;
};

const change = (now: string | number, before: string | number): string | null =>
  dec(before).isZero()
    ? null
    : dec(now).minus(before).dividedBy(dec(before).abs()).times(100).toFixed(1);

/** One producer's year against the year before. Each measure is shown as it is, not as a score. */
export const scorecardFor = async (ctx: Ctx, partyId: string) => {
  const { tx, today } = ctx;
  const year = addMonths(today, -12);
  const before = addMonths(today, -24);
  const [row] = await tx.query<Record<string, string>>(
    `WITH own AS (
       SELECT y.*, y.annual_premium * s.credit_pct / 100 AS credited, d.product_line FROM policy y
       JOIN policy_seller s ON s.policy_id = y.id JOIN product d ON d.id = y.product_id WHERE s.party_id = $1)
     SELECT coalesce(sum(credited) FILTER (WHERE sale_date > $2), 0)::numeric(14,2)::text AS premium,
            coalesce(sum(credited) FILTER (WHERE sale_date > $3 AND sale_date <= $2), 0)::numeric(14,2)::text AS "premiumBefore",
            (count(*) FILTER (WHERE sale_date > $2))::text AS policies,
            (count(*) FILTER (WHERE sale_date > $3 AND sale_date <= $2))::text AS "policiesBefore",
            coalesce(sum(credited) FILTER (WHERE effective_on > $4 AND effective_on <= $5), 0)::text AS cohort,
            coalesce(sum(credited) FILTER (WHERE effective_on > $4 AND effective_on <= $5
              AND (ended_on IS NULL OR ended_on >= effective_on + interval '13 months')), 0)::text AS kept,
            coalesce((SELECT sum(amount) FROM commission_line WHERE party_id = $1 AND status = 'READY'
              AND kind NOT IN ('ADVANCE', 'RECOVERY', 'LOAN', 'LOAN_REPAID', 'DRAW', 'DRAW_REPAID') AND earned_on > $2), 0)::text AS earned,
            coalesce((SELECT sum(amount) FROM commission_line WHERE party_id = $1 AND status = 'READY'
              AND kind NOT IN ('ADVANCE', 'RECOVERY', 'LOAN', 'LOAN_REPAID', 'DRAW', 'DRAW_REPAID') AND earned_on > $3 AND earned_on <= $2), 0)::text AS "earnedBefore",
            coalesce((SELECT -sum(amount) FROM commission_line WHERE party_id = $1 AND status = 'READY'
              AND kind = 'CHARGEBACK' AND earned_on > $2), 0)::text AS chargebacks,
            coalesce((SELECT sum(advanced - repaid - recovered - written_off) FROM advance_account WHERE party_id = $1), 0)::text AS debt
     FROM own`,
    [partyId, year, before, addMonths(today, -25), addMonths(today, -13)],
  );
  const value = (key: string): string => row?.[key] ?? '0';
  const months = await tx.query<{
    month: string;
    premium: string;
    policies: number;
    earned: string;
    advanced: string;
  }>(
    `SELECT to_char(m, 'YYYY-MM') AS month,
            (SELECT coalesce(sum(y.annual_premium * s.credit_pct / 100), 0) FROM policy y JOIN policy_seller s ON s.policy_id = y.id
               WHERE s.party_id = $1 AND date_trunc('month', y.sale_date) = m)::numeric(14,2)::text AS premium,
            (SELECT count(*) FROM policy y JOIN policy_seller s ON s.policy_id = y.id
               WHERE s.party_id = $1 AND date_trunc('month', y.sale_date) = m)::int AS policies,
            (SELECT coalesce(sum(amount), 0) FROM commission_line WHERE party_id = $1 AND status = 'READY'
               AND kind NOT IN ('ADVANCE', 'RECOVERY', 'LOAN', 'LOAN_REPAID', 'DRAW', 'DRAW_REPAID') AND date_trunc('month', earned_on) = m)::text AS earned,
            (SELECT coalesce(sum(amount), 0) FROM commission_line WHERE party_id = $1 AND status = 'READY'
               AND kind = 'ADVANCE' AND date_trunc('month', earned_on) = m)::text AS advanced
     FROM generate_series(date_trunc('month', $2::date) - interval '11 months', date_trunc('month', $2::date), interval '1 month') m ORDER BY m`,
    [partyId, today],
  );
  return {
    premium: { value: value('premium'), change: change(value('premium'), value('premiumBefore')) },
    policies: {
      value: value('policies'),
      change: change(value('policies'), value('policiesBefore')),
    },
    earned: { value: value('earned'), change: change(value('earned'), value('earnedBefore')) },
    persistency: persistency(value('kept'), value('cohort'))?.toFixed(1) ?? null,
    chargebacks: value('chargebacks'),
    debt: value('debt'),
    months,
    byLine: await tx.query(
      `SELECT d.product_line AS line, sum(y.annual_premium * s.credit_pct / 100)::numeric(14,2)::text AS amount
       FROM policy y JOIN policy_seller s ON s.policy_id = y.id JOIN product d ON d.id = y.product_id
       WHERE s.party_id = $1 AND y.sale_date > $2 GROUP BY 1 ORDER BY 2 DESC`,
      [partyId, year],
    ),
  };
};

/** The home page: ten figures, who is selling, and who owes most. */
export const homeFigures = async (ctx: Ctx) => {
  const { tx, today } = ctx;
  const month = `${today.slice(0, 7)}-01`;
  const [row] = await tx.query<Record<string, string>>(
    `SELECT
      (SELECT coalesce(sum(p.paid), 0) FROM payment p JOIN commission_run r ON r.id = p.run_id WHERE r.status = 'PAID'
         AND r.period_end >= $2::date - interval '1 month' AND r.period_end < $2)::text AS paid,
      (SELECT coalesce(sum(p.paid), 0) FROM payment p JOIN commission_run r ON r.id = p.run_id WHERE r.status = 'PAID'
         AND r.period_end >= $2::date - interval '2 months' AND r.period_end < $2::date - interval '1 month')::text AS "paidBefore",
      (SELECT count(*) FROM onboarding_case WHERE status NOT IN ('APPROVED', 'DECLINED'))::text AS onboarding,
      (SELECT count(*) FROM party WHERE status = 'ACTIVE')::text AS producers,
      (SELECT coalesce(sum(annual_premium), 0) FROM policy WHERE sale_date >= date_trunc('year', $1::date) AND sale_date <= $1)::text AS premium,
      (SELECT coalesce(sum(annual_premium), 0) FROM policy WHERE sale_date >= date_trunc('year', $1::date) - interval '1 year'
         AND sale_date <= $1::date - interval '1 year')::text AS "premiumBefore",
      (SELECT count(*) FROM policy WHERE sale_date > $1::date - 30 AND sale_date <= $1)::text AS issued,
      (SELECT count(*) FROM policy WHERE sale_date > $1::date - 60 AND sale_date <= $1::date - 30)::text AS "issuedBefore",
      (SELECT count(DISTINCT s.party_id) FROM policy_seller s JOIN policy y ON y.id = s.policy_id
         WHERE y.sale_date > $1::date - interval '6 months')::text AS writing,
      (SELECT count(DISTINCT s.party_id) FROM policy_seller s JOIN policy y ON y.id = s.policy_id
         WHERE y.sale_date > $1::date - interval '12 months' AND y.sale_date <= $1::date - interval '6 months')::text AS "writingBefore",
      (SELECT coalesce(sum(advanced - repaid - recovered - written_off), 0) FROM advance_account)::text AS debt,
      (SELECT coalesce(sum(advanced), 0) FROM advance_account)::text AS advanced,
      (SELECT coalesce(sum(amount), 0) FROM commission_line WHERE status = 'HELD')::text AS held,
      (SELECT count(DISTINCT policy_id) FROM commission_line WHERE status = 'HELD')::text AS "heldPolicies"`,
    [today, month],
  );
  const value = (key: string): string => row?.[key] ?? '0';
  const expiring = await listExpiries(ctx, { days: 90 });
  const gaps = await educationGaps(ctx, 365);
  return {
    paid: { value: value('paid'), change: change(value('paid'), value('paidBefore')) },
    paidByMonth: await tx.query(
      `SELECT to_char(r.period_end, 'YYYY-MM') AS month, sum(p.paid)::text AS amount
       FROM commission_run r JOIN payment p ON p.run_id = r.id
       WHERE r.status = 'PAID' AND r.period_end > ($1::date - interval '13 months') GROUP BY 1 ORDER BY 1`,
      [today],
    ),
    onboarding: Number(value('onboarding')),
    producers: Number(value('producers')),
    premium: { value: value('premium'), change: change(value('premium'), value('premiumBefore')) },
    issued: { value: value('issued'), change: change(value('issued'), value('issuedBefore')) },
    writing: { value: value('writing'), change: change(value('writing'), value('writingBefore')) },
    insurance: expiring.filter((item) => item.kind === 'INSURANCE').length,
    licenses: new Set(
      expiring
        .filter((item) => item.kind === 'LICENSE')
        .map((item) => `${item.partyId}${item.state}`),
    ).size,
    education: new Set(gaps.map((gap) => gap.partyId)).size,
    debt: value('debt'),
    advanced: value('advanced'),
    held: value('held'),
    heldPolicies: Number(value('heldPolicies')),
    momentum: await tx.query(
      `SELECT p.id, p.name,
              coalesce(sum(y.annual_premium * s.credit_pct / 100) FILTER (WHERE y.sale_date > $1::date - interval '6 months'), 0)::numeric(14,2)::text AS now,
              coalesce(sum(y.annual_premium * s.credit_pct / 100) FILTER (WHERE y.sale_date <= $1::date - interval '6 months'), 0)::numeric(14,2)::text AS before
       FROM policy y JOIN policy_seller s ON s.policy_id = y.id JOIN party p ON p.id = s.party_id
       WHERE y.sale_date > $1::date - interval '12 months' AND y.sale_date <= $1
       GROUP BY p.id, p.name ORDER BY sum(y.annual_premium * s.credit_pct / 100) DESC LIMIT 6`,
      [today],
    ),
    debts: await listDebts(ctx, 8),
  };
};

export interface Debt {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly owed: string;
  /** Owed on policies that have ended, so only other pay can bring it back. */
  readonly unsecured: string;
  readonly policies: number;
  readonly oldestDays: number;
}

export const listDebts = (ctx: Ctx, limit = 500): Promise<Debt[]> =>
  ctx.tx.query<Debt>(
    `SELECT p.id, p.name, p.kind, sum(x.owed)::text AS owed,
            coalesce(sum(x.owed) FILTER (WHERE x.status = 'ENDED'), 0)::text AS unsecured, count(*)::int AS policies,
            max($1::date - x.opened_on)::int AS "oldestDays"
     FROM (SELECT a.party_id, a.opened_on, y.status, a.advanced - a.repaid - a.recovered - a.written_off AS owed
           FROM advance_account a JOIN policy y ON y.id = a.policy_id) x
     JOIN party p ON p.id = x.party_id WHERE x.owed > 0 GROUP BY p.id, p.name, p.kind ORDER BY sum(x.owed) DESC LIMIT $2`,
    [ctx.today, limit],
  );

export interface Payee {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly payFrequency: string;
  readonly bankName: string | null;
  readonly bankLast4: string | null;
  readonly bankChangedOn: IsoDate | null;
  readonly hold: string | null;
  readonly lastPaid: string | null;
  readonly lastPaidOn: IsoDate | null;
  readonly balance: string;
}

export const listPayees = (ctx: Ctx): Promise<Payee[]> =>
  ctx.tx.query<Payee>(
    `SELECT p.id, p.name, p.kind, p.pay_frequency AS "payFrequency", m.bank_name AS "bankName", p.bank_last4 AS "bankLast4",
            p.bank_changed_on AS "bankChangedOn", p.pay_hold_reason AS hold, l.paid::text AS "lastPaid",
            l.paid_on AS "lastPaidOn", coalesce(b.closing_balance, 0)::text AS balance
     FROM party p LEFT JOIN payment_method m ON m.party_id = p.id AND m.ended_at IS NULL AND m.is_main
     LEFT JOIN LATERAL (SELECT y.paid, r.paid_on FROM payment y JOIN commission_run r ON r.id = y.run_id
       WHERE y.party_id = p.id AND r.status = 'PAID' AND y.paid > 0 ORDER BY r.period_end DESC LIMIT 1) l ON true
     LEFT JOIN LATERAL (SELECT y.closing_balance FROM payment y JOIN commission_run r ON r.id = y.run_id
       WHERE y.party_id = p.id AND r.status = 'PAID' ORDER BY r.period_end DESC LIMIT 1) b ON true
     WHERE p.status <> 'PROSPECT' ORDER BY p.name`,
  );

export interface HeldPolicy {
  readonly policyId: string;
  readonly number: string;
  readonly producers: string;
  readonly amount: string;
  readonly reasons: string[];
  readonly since: IsoDate;
}

export const listHeld = (ctx: Ctx): Promise<HeldPolicy[]> =>
  ctx.tx.query<HeldPolicy>(
    `SELECT l.policy_id AS "policyId", y.number, string_agg(DISTINCT s.name, ', ') AS producers, sum(l.amount)::text AS amount,
            array_agg(DISTINCT l.hold_reason) AS reasons, min(l.earned_on) AS since
     FROM commission_line l JOIN policy y ON y.id = l.policy_id LEFT JOIN party s ON s.id = l.seller_id
     WHERE l.status = 'HELD' GROUP BY 1, 2 ORDER BY min(l.earned_on)`,
  );

export interface Found {
  readonly kind: 'PRODUCER' | 'POLICY' | 'APPLICATION' | 'PLAN';
  readonly id: string;
  readonly title: string;
  readonly detail: string;
}

/** UX-4: one box for producers, policies, applications and plans. */
export const search = async (ctx: Ctx, text: string): Promise<Found[]> => {
  const like = `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
  return ctx.tx.query<Found>(
    `(SELECT 'PRODUCER' AS kind, id::text, name AS title, coalesce('NPN ' || npn, '') AS detail FROM party
        WHERE name ILIKE $1 OR npn LIKE $1 OR email ILIKE $1 ORDER BY name LIMIT 6)
     UNION ALL (SELECT 'POLICY', y.id::text, y.number, y.customer || ', ' || d.name FROM policy y JOIN product d ON d.id = y.product_id
        WHERE y.number ILIKE $1 OR y.customer ILIKE $1 ORDER BY y.sale_date DESC LIMIT 6)
     UNION ALL (SELECT 'APPLICATION', c.id::text, p.name, 'Application' FROM onboarding_case c JOIN party p ON p.id = c.party_id
        WHERE c.status NOT IN ('APPROVED', 'DECLINED') AND p.name ILIKE $1 ORDER BY p.name LIMIT 4)
     UNION ALL (SELECT 'PLAN', code, name, 'Commission plan' FROM commission_plan WHERE name ILIKE $1 OR code ILIKE $1 ORDER BY name LIMIT 4)`,
    [like],
  );
};

/** One producer's pay: the next payment, every payment before it, and open bonus programs. */
export const payFor = async (ctx: Ctx, partyId: string) => {
  const [party] = await ctx.tx.query<{ name: string }>('SELECT name FROM party WHERE id = $1', [
    partyId,
  ]);
  if (!party) throw notFound('That producer');
  return {
    next: await nextPay(ctx, partyId),
    payments: await listPayments(ctx, { partyId }),
    standings: await openStandings(ctx, { id: partyId, name: party.name }),
  };
};
