import {
  type IsoDate,
  type ProductLine,
  type ProgramLevel,
  ZERO,
  addMonths,
  dec,
  evaluateProgram,
  money,
  formatDate,
} from '@pmc/domain';
import { z } from 'zod';
import { invalid, notFound } from '../http/errors.js';
import { incentiveLevels, projectTerms } from './changes.js';
import { LINE_LABELS } from './clearance.js';
import { calculate } from './commissions.js';
import { type Ctx, audit } from './context.js';
import { listPrograms, measureOn } from './incentives.js';
import { type Terms, loadTerms } from './terms.js';

const percent = z.coerce.number().min(0).max(200);

/** What a scenario can change. It is data in the scenario, so live plans are never touched. */
export const scenarioChangeSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('RATE'),
    planCode: z.string().min(1),
    productCode: z.string().nullable().default(null),
    state: z.string().length(2).nullable().default(null),
    level: z.string().min(1),
    yearFrom: z.number().int().min(1).max(99),
    yearTo: z.number().int().min(1).max(99),
    value: percent,
  }),
  z.object({
    type: z.literal('TIERS'),
    planCode: z.string().min(1),
    bands: z
      .array(
        z.object({
          upTo: z
            .string()
            .regex(/^\d+(\.\d+)?$/)
            .nullable(),
          ratePct: z.string().regex(/^\d+(\.\d+)?$/),
        }),
      )
      .min(1)
      .refine((bands) => bands.at(-1)?.upTo === null, 'The last tier has no upper limit.'),
  }),
  z.object({ type: z.literal('BONUS'), programId: z.uuid(), levels: incentiveLevels }),
]);
export type ScenarioChange = z.infer<typeof scenarioChangeSchema>;

export const assumptionsSchema = z.object({
  months: z.number().int().min(1).max(60),
  growthPct: z.number().min(-100).max(500),
  lapsePct: z.number().min(0).max(100),
});
export type Assumptions = z.infer<typeof assumptionsSchema>;

export interface Comparison {
  readonly name: string;
  readonly actual: string;
  readonly scenario: string;
  readonly difference: string;
}

export interface ScenarioResult {
  readonly events: number;
  readonly total: Comparison;
  readonly commission: Comparison;
  readonly bonus: Comparison;
  readonly byLine: Comparison[];
  readonly byLevel: Comparison[];
  readonly producers: Comparison[];
  /** What was really posted for the same events, to prove the calculation reproduces it. */
  readonly posted: string;
  readonly reproduces: boolean;
  readonly forecast: { readonly actual: string; readonly scenario: string; readonly how: string };
}

export interface Scenario {
  readonly id: string;
  readonly name: string;
  readonly periodFrom: IsoDate;
  readonly periodTo: IsoDate;
  readonly changes: ScenarioChange[];
  readonly assumptions: Assumptions;
  readonly result: ScenarioResult | null;
  readonly createdBy: string;
  readonly createdAt: string;
}

const SCENARIO = `SELECT id, name, period_from AS "periodFrom", period_to AS "periodTo", changes,
    assumptions, result, created_by AS "createdBy", created_at::text AS "createdAt" FROM scenario`;

export const listScenarios = (ctx: Ctx): Promise<Scenario[]> =>
  ctx.tx.query<Scenario>(`${SCENARIO} ORDER BY created_at DESC`);

export const getScenario = async (ctx: Ctx, id: string): Promise<Scenario> => {
  const [row] = await ctx.tx.query<Scenario>(`${SCENARIO} WHERE id = $1`, [id]);
  if (!row) throw notFound('That scenario');
  return row;
};

export const createScenario = async (
  ctx: Ctx,
  input: { readonly name: string; readonly periodFrom: IsoDate; readonly periodTo: IsoDate },
): Promise<string> => {
  if (input.periodFrom > input.periodTo) throw invalid('The period must end after it starts.');
  if (input.periodTo > ctx.today) throw invalid('Choose a period that has already happened.');
  const [row] = await ctx.tx.query<{ id: string }>(
    'INSERT INTO scenario (name, period_from, period_to, created_by) VALUES ($1, $2, $3, $4) RETURNING id',
    [input.name, input.periodFrom, input.periodTo, ctx.actor.name],
  );
  await audit(ctx, {
    action: 'SCENARIO_CREATED',
    subject: ['scenario', row?.id ?? ''],
    summary: `${input.name}, ${formatDate(input.periodFrom)} to ${formatDate(input.periodTo)}`,
  });
  return row?.id ?? '';
};

export const saveScenario = async (
  ctx: Ctx,
  id: string,
  next: { readonly changes: readonly ScenarioChange[]; readonly assumptions: Assumptions },
): Promise<Scenario> => {
  const before = await getScenario(ctx, id);
  await ctx.tx.query(
    'UPDATE scenario SET changes = $2, assumptions = $3, result = NULL WHERE id = $1',
    [id, JSON.stringify(next.changes), JSON.stringify(next.assumptions)],
  );
  await audit(ctx, {
    action: 'SCENARIO_CHANGED',
    subject: ['scenario', id],
    summary: before.name,
    before: { changes: before.changes, assumptions: before.assumptions },
    after: next,
  });
  return getScenario(ctx, id);
};

export const deleteScenario = async (ctx: Ctx, id: string): Promise<void> => {
  const scenario = await getScenario(ctx, id);
  await ctx.tx.query('DELETE FROM scenario WHERE id = $1', [id]);
  await audit(ctx, {
    action: 'SCENARIO_DELETED',
    subject: ['scenario', id],
    summary: scenario.name,
    before: scenario,
  });
};

const project = (terms: Terms, changes: readonly ScenarioChange[]): Terms =>
  changes.reduce<Terms>((now, change) => {
    if (change.type === 'RATE') {
      return projectTerms(now, { ...change, type: 'SET_RATE', effectiveFrom: '1900-01-01' });
    }
    if (change.type === 'TIERS') {
      return {
        ...now,
        plans: now.plans.map((plan) =>
          plan.code === change.planCode ? { ...plan, bands: change.bands } : plan,
        ),
      };
    }
    return now;
  }, terms);

class Totals {
  private readonly rows = new Map<string, { actual: typeof ZERO; scenario: typeof ZERO }>();
  add(name: string, side: 'actual' | 'scenario', amount: string): void {
    const row = this.rows.get(name) ?? { actual: ZERO, scenario: ZERO };
    this.rows.set(name, { ...row, [side]: row[side].plus(amount) });
  }
  list(label: (key: string) => string = (key) => key): Comparison[] {
    return [...this.rows].map(([key, row]) => ({
      name: label(key),
      actual: money(row.actual),
      scenario: money(row.scenario),
      difference: money(row.scenario.minus(row.actual)),
    }));
  }
}

const sumOf = (name: string, rows: readonly Comparison[]): Comparison => {
  const add = (key: 'actual' | 'scenario' | 'difference'): string =>
    money(rows.reduce((total, row) => total.plus(row[key]), ZERO));
  return { name, actual: add('actual'), scenario: add('scenario'), difference: add('difference') };
};

/** RAT-10, RAT-11: works out a past period under both sets of terms. Only the result is saved. */
export const runScenario = async (ctx: Ctx, id: string): Promise<Scenario> => {
  const scenario = await getScenario(ctx, id);
  const live = await loadTerms(ctx);
  const changed = project(live, scenario.changes);
  const same = !scenario.changes.some((change) => change.type !== 'BONUS');
  const events = await ctx.tx.query<{
    id: string;
    seq: string;
    policy_id: string;
    kind: never;
    amount: string;
    event_date: IsoDate;
    line: ProductLine;
  }>(
    `SELECT e.*, d.product_line AS line FROM premium_event e JOIN policy y ON y.id = e.policy_id
     JOIN product d ON d.id = y.product_id
     WHERE e.status = 'POSTED' AND e.event_date BETWEEN $1 AND $2
       AND e.kind IN ('ISSUED', 'COLLECTED', 'ENROLLMENT', 'ACCOUNT_VALUE') ORDER BY e.seq`,
    [scenario.periodFrom, scenario.periodTo],
  );
  const held = new Set(
    (
      await ctx.tx.query<{ key: string }>(
        `SELECT DISTINCT l.event_id || ':' || l.seller_id AS key FROM commission_line l
         JOIN premium_event e ON e.id = l.event_id
         WHERE l.status = 'HELD' AND e.event_date BETWEEN $1 AND $2`,
        [scenario.periodFrom, scenario.periodTo],
      )
    ).map((row) => row.key),
  );
  const names = new Map(
    (await ctx.tx.query<{ id: string; name: string }>('SELECT id, name FROM party')).map((row) => [
      row.id,
      row.name,
    ]),
  );
  const levelOf = (partyId: string, date: IsoDate): string =>
    live.contracts.find(
      (contract) =>
        contract.partyId === partyId &&
        contract.effectiveFrom <= date &&
        (contract.effectiveTo === null || contract.effectiveTo >= date),
    )?.level ?? 'None';
  const byLine = new Totals();
  const byLevel = new Totals();
  const byProducer = new Totals();
  for (const event of events) {
    for (const [side, terms] of [
      ['actual', live],
      ['scenario', changed],
    ] as const) {
      const lines = await calculate(ctx, event, terms);
      const earned = lines.filter(
        (line) =>
          line.kind !== 'ADVANCE' && !line.holdReason && !held.has(`${event.id}:${line.sellerId}`),
      );
      for (const line of earned) {
        for (const into of same ? (['actual', 'scenario'] as const) : [side]) {
          byLine.add(event.line, into, line.amount);
          byLevel.add(levelOf(line.partyId, event.event_date), into, line.amount);
          byProducer.add(line.partyId, into, line.amount);
        }
      }
      if (same) break; // The terms are the live ones, so one calculation serves both sides.
    }
  }
  const bonus = await compareBonuses(ctx, scenario, byProducer, byLevel, byLine, levelOf);
  const [posted] = await ctx.tx.query<{ total: string }>(
    `SELECT coalesce(sum(l.amount), 0)::text AS total FROM commission_line l
     JOIN premium_event e ON e.id = l.event_id
     WHERE l.status = 'READY' AND e.event_date BETWEEN $1 AND $2
       AND e.kind IN ('ISSUED', 'COLLECTED', 'ENROLLMENT', 'ACCOUNT_VALUE')
       AND (l.kind IN ('COMMISSION', 'OVERRIDE')
         OR (l.kind = 'ADJUSTMENT' AND l.trace @> '[{"label": "Correction"}]'))`,
    [scenario.periodFrom, scenario.periodTo],
  );
  const lines = byLine.list((line) => LINE_LABELS[line as ProductLine]);
  const total = sumOf('Total', lines);
  const commission: Comparison = {
    name: 'Commission and overrides',
    actual: money(dec(total.actual).minus(bonus.actual)),
    scenario: money(dec(total.scenario).minus(bonus.scenario)),
    difference: money(dec(total.difference).minus(bonus.difference)),
  };
  const producers = byProducer
    .list((partyId) => names.get(partyId) ?? '')
    .sort((a, b) => dec(b.difference).abs().minus(dec(a.difference).abs()).toNumber());
  const result: ScenarioResult = {
    events: events.length,
    total,
    commission,
    bonus,
    byLine: lines,
    byLevel: byLevel.list().sort((a, b) => dec(b.actual).minus(a.actual).toNumber()),
    producers,
    posted: posted?.total ?? '0.00',
    reproduces: dec(posted?.total ?? 0).equals(commission.actual),
    forecast: forecast(scenario, total),
  };
  await ctx.tx.query('UPDATE scenario SET result = $2 WHERE id = $1', [id, JSON.stringify(result)]);
  return getScenario(ctx, id);
};

const compareBonuses = async (
  ctx: Ctx,
  scenario: Scenario,
  byProducer: Totals,
  byLevel: Totals,
  byLine: Totals,
  levelOf: (partyId: string, date: IsoDate) => string,
): Promise<Comparison> => {
  const totals = new Totals();
  const parties = await ctx.tx.query<{ id: string }>(
    "SELECT id FROM party WHERE status = 'ACTIVE'",
  );
  for (const program of await listPrograms(ctx)) {
    // A bonus belongs to the period its program ends in, or is still running through.
    if (program.periodStart > scenario.periodTo || program.periodEnd < scenario.periodFrom)
      continue;
    const change = scenario.changes.findLast(
      (item): item is Extract<ScenarioChange, { type: 'BONUS' }> =>
        item.type === 'BONUS' && item.programId === program.id,
    );
    for (const party of parties) {
      const measures = await measureOn(ctx, program, party.id, scenario.periodTo);
      for (const [side, levels] of [
        ['actual', program.levels],
        ['scenario', change?.levels ?? program.levels],
      ] as const) {
        const { payout } = evaluateProgram(levels as ProgramLevel[], measures);
        if (payout.isZero()) continue;
        const amount = money(payout);
        totals.add('Bonuses', side, amount);
        byProducer.add(party.id, side, amount);
        byLevel.add(levelOf(party.id, scenario.periodTo), side, amount);
        byLine.add(program.productLine ?? 'LIFE', side, amount);
      }
    }
  }
  return (
    totals.list()[0] ?? { name: 'Bonuses', actual: '0.00', scenario: '0.00', difference: '0.00' }
  );
};

/** Average month, times months, with growth and lapses. Plain on purpose, so it can be checked. */
const forecast = (scenario: Scenario, total: Comparison): ScenarioResult['forecast'] => {
  const { months, growthPct, lapsePct } = scenario.assumptions;
  let length = 1;
  while (addMonths(scenario.periodFrom, length) <= scenario.periodTo) length += 1;
  const project = (amount: string): string =>
    money(
      dec(amount)
        .dividedBy(length)
        .times(months)
        .times(dec(100).plus(growthPct).dividedBy(100))
        .times(dec(100).minus(lapsePct).dividedBy(100)),
    );
  return {
    actual: project(total.actual),
    scenario: project(total.scenario),
    how: `The average month of this period (${length} ${length === 1 ? 'month' : 'months'}), times ${months}, with ${growthPct}% growth and ${lapsePct}% lost to lapses.`,
  };
};
