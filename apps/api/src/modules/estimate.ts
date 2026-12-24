import { type ProductLine, dec, money, sum } from '@pmc/domain';
import { invalid, notFound } from '../http/errors.js';
import type { Ctx } from './context.js';
import { openStandings } from './incentives.js';
import { EVENTS, tryPlan } from './what-if.js';

export interface EstimateInput {
  readonly productCode: string;
  readonly state: string;
  readonly premium: string;
  readonly employees: string;
  readonly insuredAge?: number | null | undefined;
  readonly faceAmount?: string | undefined;
}

interface Choice {
  readonly code: string;
  readonly name: string;
  readonly line: ProductLine;
  readonly plan: string;
  readonly planCode: string;
  readonly basis: string;
  readonly method: string;
}

/** Products they have a plan for today. Nothing else can pay them. */
const productsFor = (ctx: Ctx, partyId: string): Promise<Choice[]> =>
  ctx.tx.query<Choice>(
    `SELECT DISTINCT ON (d.name, d.code) d.code, d.name, d.product_line AS line, c.name AS plan, c.code AS "planCode", c.basis, c.method
     FROM plan_assignment a JOIN product d ON d.product_line = a.product_line JOIN commission_plan c ON c.code = a.plan_code
     WHERE a.party_id = $1 AND a.effective_from <= $2 AND (a.effective_to IS NULL OR a.effective_to >= $2)
     ORDER BY d.name, d.code, a.effective_from DESC`,
    [partyId, ctx.today],
  );

export const estimateChoices = async (ctx: Ctx, partyId: string) => ({
  products: (await productsFor(ctx, partyId)).map(({ planCode: _, ...choice }) => choice),
  states: (
    await ctx.tx.query<{ state: string }>(
      `SELECT state FROM license WHERE party_id = $1 AND status = 'ACTIVE' AND expires_on >= $2
       UNION SELECT state FROM selling_authority WHERE party_id = $1 ORDER BY state`,
      [partyId, ctx.today],
    )
  ).map((row) => row.state),
});

/** Premium already credited this year on the same plan, as the real calculation counts it. */
const yearToDate = async (ctx: Ctx, partyId: string, choice: Choice): Promise<string> => {
  if (choice.line === 'GROUP') return '0'; // A new group starts its own scale.
  const [row] = await ctx.tx.query<{ amount: string }>(
    `SELECT coalesce(sum(e.amount * s.premium_pct / 100), 0)::numeric(14,2)::text AS amount
     FROM premium_event e JOIN policy_seller s ON s.policy_id = e.policy_id
     WHERE s.party_id = $1 AND s.plan_code = $2 AND e.kind = $3
       AND date_trunc('year', e.event_date) = date_trunc('year', $4::date)`,
    [partyId, choice.planCode, EVENTS[choice.basis] ?? 'COLLECTED', ctx.today],
  );
  return row?.amount ?? '0';
};

export interface Estimate {
  readonly product: string;
  readonly plan: string;
  readonly firstYear: string;
  /** The rate that set it, such as 90 for 90%. */
  readonly rate: string | null;
  /** Set when it is paid in twelve parts through the year. */
  readonly eachMonth: string | null;
  readonly secondYear: string;
  readonly bonuses: {
    readonly program: string;
    readonly levelNow: string | null;
    readonly levelAfter: string | null;
    readonly payNow: string;
    readonly payAfter: string;
    readonly more: string;
  }[];
  readonly total: string;
  readonly notes: string[];
}

/**
 * FIX-42: what one sale would earn them, by the same calculator and rates as real pay, and what
 * it would add to a bonus. Only their own share is shown, never what someone above them earns.
 */
export const estimateSale = async (
  ctx: Ctx,
  partyId: string,
  input: EstimateInput,
): Promise<Estimate> => {
  const [party] = await ctx.tx.query<{ name: string }>('SELECT name FROM party WHERE id = $1', [
    partyId,
  ]);
  if (!party) throw notFound('That producer');
  const choice = (await productsFor(ctx, partyId)).find((item) => item.code === input.productCode);
  if (!choice) throw invalid('You have no commission plan for this product yet.');
  if (choice.basis === 'LIVES' && dec(input.employees).lessThanOrEqualTo(0))
    throw invalid('Enter how many employees enroll. This product pays for each one.');
  const already = await yearToDate(ctx, partyId, choice);
  // These pay every month on the employees enrolled or the account's value.
  const payments = choice.method === 'PEPM' || choice.method === 'TRAIL' ? 12 : 1;
  const inYear = async (policyYear: number) => {
    const { now, notes } = await tryPlan(
      ctx,
      {
        ...input,
        policyYear,
        sellers: [
          {
            partyId,
            planCode: choice.planCode,
            pct: '100',
            yearToDate: policyYear === 1 ? already : '0',
          },
        ],
      },
      null,
    );
    const lines = now.lines.filter((line) => line.partyId === partyId);
    const once = sum(lines.map((line) => line.amount));
    return {
      rate: lines[0]?.rate ?? null,
      notes,
      once: money(once),
      total: money(once.times(payments)),
    };
  };
  const first = await inYear(1);
  // A single premium is paid in once, so it is not earned again a year later.
  const second =
    choice.line === 'ANNUITY' && choice.basis === 'WRITTEN' ? '0.00' : (await inYear(2)).total;
  const who = { id: partyId, name: party.name };
  const now = await openStandings(ctx, who);
  const after = await openStandings(ctx, who, {
    premium: input.premium,
    productLine: choice.line,
    productCode: choice.code,
    state: input.state,
  });
  const bonuses = now.map((standing, index) => {
    const next = after[index] ?? standing;
    return {
      program: standing.program.name,
      levelNow: standing.level,
      levelAfter: next.level,
      payNow: standing.payout,
      payAfter: next.payout,
      more: money(dec(next.payout).minus(standing.payout)),
    };
  });
  return {
    product: choice.name,
    plan: choice.plan,
    firstYear: first.total,
    rate: first.rate,
    eachMonth: payments === 12 ? first.once : null,
    secondYear: second,
    bonuses,
    total: money(sum([first.total, ...bonuses.map((bonus) => bonus.more)])),
    notes: first.notes.map((note) => note.replace(`${party.name} could not`, 'You could not')),
  };
};
