import {
  type IsoDate,
  type Measures,
  type ProductLine,
  type ProgramLevel,
  type ProgramOutcome,
  addMonths,
  dec,
  evaluateProgram,
  formatMoney,
  growth,
  money,
  persistency,
} from '@pmc/domain';
import { conflict, notFound } from '../http/errors.js';
import { insertLine } from './commissions.js';
import { type Ctx, audit } from './context.js';

export interface Program {
  readonly id: string;
  readonly name: string;
  readonly productLine: ProductLine | null;
  readonly periodStart: IsoDate;
  readonly periodEnd: IsoDate;
  readonly levels: ProgramLevel[];
  readonly finalizedOn: IsoDate | null;
}

export const listPrograms = (ctx: Ctx): Promise<Program[]> =>
  ctx.tx.query<Program>(
    `SELECT id, name, product_line AS "productLine", period_start AS "periodStart",
            period_end AS "periodEnd", levels, finalized_on AS "finalizedOn"
     FROM incentive_program ORDER BY period_end DESC, name`,
  );

/**
 * Persistency follows one group of policies: those that had their 13th month within the last year.
 * Growth compares issued premium with the same days last year, so a part-year is fair.
 */
export const measureOn = async (
  ctx: Ctx,
  program: Program,
  partyId: string,
  asOf: IsoDate,
): Promise<Measures> => {
  const cutoff = asOf < program.periodEnd ? asOf : program.periodEnd;
  const [row] = await ctx.tx.query<{
    kept: string;
    cohort: string;
    premium: string;
    previous: string;
    policies: number;
  }>(
    `WITH own AS (
       SELECT y.*, y.annual_premium * s.credit_pct / 100 AS credited
       FROM policy y JOIN policy_seller s ON s.policy_id = y.id JOIN product d ON d.id = y.product_id
       WHERE s.party_id = $1 AND ($2::text IS NULL OR d.product_line = $2)
         AND y.end_reason IS DISTINCT FROM 'FREE_LOOK')
     SELECT
       coalesce(sum(credited) FILTER (WHERE effective_on > $5::date AND effective_on <= $6::date
         AND (ended_on IS NULL OR ended_on >= effective_on + interval '13 months')), 0)::text AS kept,
       coalesce(sum(credited) FILTER (WHERE effective_on > $5::date AND effective_on <= $6::date), 0)::text AS cohort,
       coalesce(sum(credited) FILTER (WHERE sale_date BETWEEN $3::date AND $4::date), 0)::text AS premium,
       coalesce(sum(credited) FILTER (WHERE sale_date BETWEEN $7::date AND $8::date), 0)::text AS previous,
       (count(*) FILTER (WHERE sale_date BETWEEN $3::date AND $4::date))::int AS policies
     FROM own`,
    [
      partyId,
      program.productLine,
      program.periodStart,
      cutoff,
      addMonths(cutoff, -25),
      addMonths(cutoff, -13),
      addMonths(program.periodStart, -12),
      addMonths(cutoff, -12),
    ],
  );
  return {
    PERSISTENCY_13: persistency(row?.kept ?? 0, row?.cohort ?? 0),
    GROWTH: growth(row?.premium ?? 0, row?.previous ?? 0),
    PREMIUM: dec(row?.premium ?? 0),
    POLICY_COUNT: dec(row?.policies ?? 0),
  };
};

export interface ProgramStanding extends ProgramOutcome {
  readonly program: Program;
  readonly partyId: string;
  readonly partyName: string;
  readonly premium: string;
}

export const standingFor = async (
  ctx: Ctx,
  program: Program,
  party: { readonly id: string; readonly name: string },
): Promise<ProgramStanding> => {
  const measures = await measureOn(ctx, program, party.id, ctx.today);
  return {
    ...evaluateProgram(program.levels, measures),
    program,
    partyId: party.id,
    partyName: party.name,
    premium: money(measures.PREMIUM ?? 0),
  };
};

export const programStandings = async (ctx: Ctx, programId: string): Promise<ProgramStanding[]> => {
  const program = (await listPrograms(ctx)).find((item) => item.id === programId);
  if (!program) throw notFound('That program');
  const parties = await ctx.tx.query<{ id: string; name: string }>(
    `SELECT DISTINCT p.id, p.name FROM party p JOIN policy_seller s ON s.party_id = p.id
     JOIN policy y ON y.id = s.policy_id JOIN product d ON d.id = y.product_id
     WHERE p.status = 'ACTIVE' AND ($1::text IS NULL OR d.product_line = $1) ORDER BY p.name`,
    [program.productLine],
  );
  const standings: ProgramStanding[] = [];
  for (const party of parties) standings.push(await standingFor(ctx, program, party));
  return standings.sort((a, b) => b.payout.minus(a.payout).toNumber());
};

/** INC-5: freezes the results and posts the bonuses. It can only happen once, after the period. */
export const finalizeProgram = async (ctx: Ctx, programId: string): Promise<{ paid: number }> => {
  await ctx.tx.query('SELECT 1 FROM incentive_program WHERE id = $1 FOR UPDATE', [programId]);
  const standings = await programStandings(ctx, programId);
  const program = (await listPrograms(ctx)).find((item) => item.id === programId);
  if (!program) throw notFound('That program');
  if (program.finalizedOn) throw conflict('This program is already final.');
  if (ctx.today <= program.periodEnd) {
    throw conflict(`The period ends on ${program.periodEnd}. Finalize it after that.`);
  }
  const winners = standings.filter((standing) => standing.payout.greaterThan(0));
  for (const winner of winners) {
    await insertLine(ctx, {
      partyId: winner.partyId,
      policyId: null,
      kind: 'BONUS',
      amount: money(winner.payout),
      trace: [
        ...winner.gates.map((gate) => ({
          label: gate.measure,
          detail: `At least ${gate.atLeast}`,
          value: gate.actual ?? '',
        })),
        {
          label: `${program.name}, ${winner.level ?? ''}`,
          detail: `On ${formatMoney(winner.premium)}`,
          value: formatMoney(winner.payout),
        },
      ],
      earnedOn: ctx.today,
    });
  }
  await ctx.tx.query('UPDATE incentive_program SET finalized_on = $2 WHERE id = $1', [
    programId,
    ctx.today,
  ]);
  await audit(ctx, {
    action: 'PROGRAM_FINALIZED',
    subject: ['incentive_program', programId],
    summary: `${program.name}: ${winners.length} paid`,
  });
  return { paid: winners.length };
};

/** Where one producer stands in every program that is still open. */
export const openStandings = async (
  ctx: Ctx,
  party: { readonly id: string; readonly name: string },
) => {
  const standings = [];
  for (const program of (await listPrograms(ctx)).filter((item) => !item.finalizedOn)) {
    const standing = await standingFor(ctx, program, party);
    standings.push({ ...standing, payout: standing.payout.toFixed(2) });
  }
  return standings;
};
