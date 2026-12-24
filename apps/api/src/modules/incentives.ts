import {
  type IsoDate,
  type Measures,
  type ProductLine,
  type ProgramException,
  type ProgramLevel,
  type ProgramOutcome,
  addDays,
  addMonths,
  dec,
  evaluateProgram,
  formatDate,
  formatMoney,
  growth,
  money,
  persistency,
} from '@pmc/domain';
import { conflict, forbidden, invalid, notFound } from '../http/errors.js';
import { insertLine } from './commissions.js';
import { type Ctx, audit } from './context.js';
import { closeWorkItem, openWorkItem } from './work-items.js';

export interface Program {
  readonly id: string;
  readonly name: string;
  readonly productLine: ProductLine | null;
  readonly periodStart: IsoDate;
  readonly periodEnd: IsoDate;
  readonly levels: ProgramLevel[];
  readonly finalizedOn: IsoDate | null;
  readonly paySchedule: 'ONCE' | 'MONTHLY' | 'QUARTERLY';
  readonly finalAfterDays: number;
  readonly paidThrough: IsoDate | null;
  readonly filters: {
    readonly levels: string[];
    readonly states: string[];
    readonly productCodes: string[];
    readonly npns: string[];
  };
}

const NO_FILTERS: Program['filters'] = { levels: [], states: [], productCodes: [], npns: [] };

export const listPrograms = async (ctx: Ctx): Promise<Program[]> => {
  const rows = await ctx.tx.query<Program>(
    `SELECT id, name, product_line AS "productLine", period_start AS "periodStart",
            period_end AS "periodEnd", levels, finalized_on AS "finalizedOn",
            pay_schedule AS "paySchedule", final_after_days AS "finalAfterDays", paid_through AS "paidThrough", filters
     FROM incentive_program ORDER BY period_end DESC, name`,
  );
  return rows.map((row) => ({ ...row, filters: { ...NO_FILTERS, ...row.filters } }));
};

const getProgram = async (ctx: Ctx, id: string): Promise<Program> => {
  const program = (await listPrograms(ctx)).find((item) => item.id === id);
  if (!program) throw notFound('That program');
  return program;
};

/** A sale that has not happened, to see what it would do to a bonus (FIX-42). */
export interface ExtraSale {
  readonly premium: string;
  readonly productLine: string;
  readonly productCode: string;
  readonly state: string;
}

/**
 * Persistency follows one group of policies: those that had their 13th month within the last year.
 * Growth compares issued premium with the same days last year, so a part-year is fair.
 */
export const measureOn = async (
  ctx: Ctx,
  program: Program,
  partyId: string,
  asOf: IsoDate,
  sale: ExtraSale | null = null,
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
         AND (cardinality($9::text[]) = 0 OR y.state = ANY($9)) AND (cardinality($10::text[]) = 0 OR d.code = ANY($10))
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
      program.filters.states,
      program.filters.productCodes,
    ],
  );
  const counts =
    sale !== null &&
    ctx.today >= program.periodStart &&
    ctx.today <= program.periodEnd &&
    (program.productLine === null || program.productLine === sale.productLine) &&
    (program.filters.states.length === 0 || program.filters.states.includes(sale.state)) &&
    (program.filters.productCodes.length === 0 ||
      program.filters.productCodes.includes(sale.productCode));
  const premium = dec(row?.premium ?? 0).plus(counts ? sale.premium : 0);
  return {
    PERSISTENCY_13: persistency(row?.kept ?? 0, row?.cohort ?? 0),
    GROWTH: growth(premium, row?.previous ?? 0),
    PREMIUM: premium,
    POLICY_COUNT: dec(row?.policies ?? 0).plus(counts ? 1 : 0),
  };
};

export interface ProgramStanding extends ProgramOutcome {
  readonly program: Program;
  readonly partyId: string;
  readonly partyName: string;
  readonly premium: string;
  /** What this program has already paid them. */
  readonly paidSoFar: string;
  readonly exception:
    | (ProgramException & {
        readonly id: string;
        readonly reason: string;
        readonly status: 'WAITING' | 'APPROVED';
        readonly askedBy: string;
      })
    | null;
}

export const standingFor = async (
  ctx: Ctx,
  program: Program,
  party: { readonly id: string; readonly name: string },
  asOf: IsoDate = ctx.today,
  sale: ExtraSale | null = null,
): Promise<ProgramStanding> => {
  const measures = await measureOn(ctx, program, party.id, asOf, sale);
  const [exception] = await ctx.tx.query<NonNullable<ProgramStanding['exception']>>(
    `SELECT x.id, x.kind, x.value, x.reason, x.status, u.name AS "askedBy" FROM incentive_exception x
     JOIN app_user u ON u.id = x.asked_by
     WHERE x.program_id = $1 AND x.party_id = $2 AND x.status <> 'DECLINED'`,
    [program.id, party.id],
  );
  const [soFar] = await ctx.tx.query<{ paid: string }>(
    'SELECT coalesce(sum(amount), 0)::text AS paid FROM incentive_payout WHERE program_id = $1 AND party_id = $2',
    [program.id, party.id],
  );
  return {
    ...evaluateProgram(
      program.levels,
      measures,
      exception?.status === 'APPROVED' ? exception : null,
    ),
    paidSoFar: soFar?.paid ?? '0',
    exception: exception ?? null,
    program,
    partyId: party.id,
    partyName: party.name,
    premium: money(measures.PREMIUM ?? 0),
  };
};

/** Everyone who sold something the program counts, or who has an exception. */
export const programStandings = async (
  ctx: Ctx,
  programId: string,
  asOf: IsoDate = ctx.today,
): Promise<ProgramStanding[]> => {
  const program = await getProgram(ctx, programId);
  const { levels, npns, states, productCodes } = program.filters;
  const parties = await ctx.tx.query<{ id: string; name: string }>(
    `SELECT p.id, p.name FROM party p
     WHERE (cardinality($2::text[]) = 0 OR p.npn = ANY($2))
       AND (cardinality($3::text[]) = 0 OR EXISTS (SELECT 1 FROM contract c WHERE c.party_id = p.id AND c.level = ANY($3)
         AND c.effective_from <= $6 AND (c.effective_to IS NULL OR c.effective_to >= $6)))
       AND (EXISTS (SELECT 1 FROM incentive_exception x WHERE x.party_id = p.id AND x.program_id = $7 AND x.status = 'APPROVED')
         OR EXISTS (SELECT 1 FROM incentive_payout o WHERE o.party_id = p.id AND o.program_id = $7)
         OR (p.status = 'ACTIVE' AND EXISTS (SELECT 1 FROM policy_seller s JOIN policy y ON y.id = s.policy_id
           JOIN product d ON d.id = y.product_id
           WHERE s.party_id = p.id AND ($1::text IS NULL OR d.product_line = $1)
             AND (cardinality($4::text[]) = 0 OR y.state = ANY($4))
             AND (cardinality($5::text[]) = 0 OR d.code = ANY($5)))))
     ORDER BY p.name`,
    [program.productLine, npns, levels, states, productCodes, asOf, programId],
  );
  const standings: ProgramStanding[] = [];
  for (const party of parties) standings.push(await standingFor(ctx, program, party, asOf));
  return standings.sort((a, b) => b.payout.minus(a.payout).toNumber());
};

/** The day results stop moving: the end of the period, plus the days the program waits. */
export const finalOn = (program: Program): IsoDate =>
  addDays(program.periodEnd, program.finalAfterDays);

/**
 * Posts what each producer has earned so far, less what this program already paid. Before the end
 * a result can fall again, so nothing is taken back until it is final.
 */
const postPayouts = async (
  ctx: Ctx,
  program: Program,
  through: IsoDate,
  final: boolean,
): Promise<number> => {
  let paid = 0;
  for (const standing of await programStandings(ctx, program.id, through)) {
    const due = standing.payout.minus(standing.paidSoFar);
    if (due.isZero() || (!final && due.isNegative())) continue;
    await insertLine(ctx, {
      partyId: standing.partyId,
      policyId: null,
      kind: 'BONUS',
      amount: money(due),
      trace: [
        ...standing.gates.map((gate) => ({
          label: gate.measure,
          detail: `At least ${gate.atLeast}`,
          value: gate.actual ?? '',
        })),
        ...(standing.exception
          ? [{ label: 'Agreed exception', detail: standing.exception.reason, value: '' }]
          : []),
        {
          label: `${program.name}, ${standing.level ?? 'no level'}`,
          detail: `On ${formatMoney(standing.premium)} up to ${formatDate(through)}${final ? ', final' : ''}`,
          value: formatMoney(standing.payout),
        },
        ...(dec(standing.paidSoFar).isZero()
          ? []
          : [
              {
                label: 'Already paid',
                detail: 'By this program',
                value: formatMoney(dec(standing.paidSoFar).negated()),
              },
            ]),
      ],
      earnedOn: ctx.today,
    });
    await ctx.tx.query(
      `INSERT INTO incentive_payout (program_id, party_id, through, level, amount, is_final)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [program.id, standing.partyId, through, standing.level, money(due), final],
    );
    paid += 1;
  }
  await ctx.tx.query(
    `UPDATE incentive_program SET paid_through = $2, finalized_on = CASE WHEN $3 THEN $4::date END WHERE id = $1`,
    [program.id, through, final, ctx.today],
  );
  await audit(ctx, {
    action: final ? 'PROGRAM_FINALIZED' : 'PROGRAM_PAID',
    subject: ['incentive_program', program.id],
    summary: `${program.name}, up to ${formatDate(through)}: ${paid} paid`,
  });
  return paid;
};

/** INC-5: freezes the results and posts what is left to pay. It happens once, after the period. */
export const finalizeProgram = async (ctx: Ctx, programId: string): Promise<{ paid: number }> => {
  await ctx.tx.query('SELECT 1 FROM incentive_program WHERE id = $1 FOR UPDATE', [programId]);
  const program = await getProgram(ctx, programId);
  if (program.finalizedOn) throw conflict('This program is already final.');
  if (ctx.today <= finalOn(program))
    throw conflict(`Results are final on ${formatDate(finalOn(program))}. Finalize it after that.`);
  const [open] = await ctx.tx.query(
    "SELECT 1 FROM incentive_exception WHERE program_id = $1 AND status = 'WAITING'",
    [programId],
  );
  if (open) throw conflict('An exception still waits for a second person. Decide it first.');
  return { paid: await postPayouts(ctx, program, program.periodEnd, true) };
};

/** The last month or quarter that ended before today and is not paid yet, or null. */
export const nextInstallment = (program: Program, today: IsoDate): IsoDate | null => {
  if (program.paySchedule === 'ONCE' || program.finalizedOn) return null;
  const step = program.paySchedule === 'MONTHLY' ? 1 : 3;
  let due: IsoDate | null = null;
  for (let count = step; ; count += step) {
    const end = addDays(addMonths(program.periodStart, count), -1);
    // The last one is the final result, which has its own day.
    if (end >= program.periodEnd || end >= today) break;
    due = end;
  }
  return due !== null && (program.paidThrough === null || due > program.paidThrough) ? due : null;
};

/** FIX-17: part of the daily job. The lines then go through a payment run like any other pay. */
export const payProgramsDue = async (ctx: Ctx): Promise<number> => {
  let paid = 0;
  for (const program of await listPrograms(ctx)) {
    const through = nextInstallment(program, ctx.today);
    if (through) paid += await postPayouts(ctx, program, through, false);
  }
  return paid;
};

/** Where one producer stands in every program that is still open to them. */
export const openStandings = async (
  ctx: Ctx,
  party: { readonly id: string; readonly name: string },
  sale: ExtraSale | null = null,
) => {
  const [facts] = await ctx.tx.query<{ npn: string | null; level: string | null }>(
    `SELECT npn, (SELECT level FROM contract WHERE party_id = party.id AND effective_from <= $2
       AND (effective_to IS NULL OR effective_to >= $2) LIMIT 1) AS level FROM party WHERE id = $1`,
    [party.id, ctx.today],
  );
  const standings = [];
  for (const program of (await listPrograms(ctx)).filter((item) => !item.finalizedOn)) {
    const { npns, levels } = program.filters;
    if (npns.length > 0 && !npns.includes(facts?.npn ?? '')) continue;
    if (levels.length > 0 && !levels.includes(facts?.level ?? '')) continue;
    const standing = await standingFor(ctx, program, party, ctx.today, sale);
    standings.push({ ...standing, payout: standing.payout.toFixed(2) });
  }
  return standings;
};

export const askException = async (
  ctx: Ctx,
  programId: string,
  input: ProgramException & { readonly partyId: string; readonly reason: string },
): Promise<void> => {
  if (ctx.via === 'AGENT') throw forbidden('A person asks for an exception.');
  const program = await getProgram(ctx, programId);
  if (program.finalizedOn) throw conflict('This program is already final.');
  if (input.kind === 'LEVEL' && !program.levels.some((level) => level.name === input.value))
    throw invalid('Choose one of the program’s levels.');
  if (input.kind === 'AMOUNT' && !/^\d{1,9}(\.\d{1,2})?$/.test(input.value))
    throw invalid('Enter an amount like 500.');
  const [party] = await ctx.tx.query<{ name: string }>('SELECT name FROM party WHERE id = $1', [
    input.partyId,
  ]);
  if (!party) throw notFound('That producer');
  const [saved] = await ctx.tx.query<{ id: string }>(
    `INSERT INTO incentive_exception (program_id, party_id, kind, value, reason, asked_by)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (tenant_id, program_id, party_id) WHERE status <> 'DECLINED' DO NOTHING RETURNING id`,
    [programId, input.partyId, input.kind, input.value, input.reason, ctx.actor.id],
  );
  if (!saved) throw conflict('This producer already has an exception in this program.');
  const summary = `${party.name}, ${program.name}: ${describeException(input)}`;
  await openWorkItem(ctx, {
    type: 'BONUS_EXCEPTION',
    title: `Bonus exception for ${party.name}`,
    detail: `${ctx.actor.name} asks: ${describeException(input)}. ${input.reason}`,
    subject: ['incentive_exception', saved.id],
    notFor: ctx.actor.id,
  });
  await audit(ctx, {
    action: 'BONUS_EXCEPTION_ASKED',
    subject: ['party', input.partyId],
    summary: `${summary}. ${input.reason}`,
  });
};

export const describeException = ({ kind, value }: ProgramException): string =>
  kind === 'LEAVE_OUT'
    ? 'leave them out'
    : kind === 'LEVEL'
      ? `put them on ${value}`
      : `pay ${formatMoney(value)}`;

/** A second person agrees, as for every change to pay. */
export const decideException = async (ctx: Ctx, id: string, approve: boolean): Promise<void> => {
  const [row] = await ctx.tx.query<{ asked_by: string; party_id: string; status: string }>(
    'SELECT asked_by, party_id, status FROM incentive_exception WHERE id = $1 FOR UPDATE',
    [id],
  );
  if (!row || row.status !== 'WAITING') throw notFound('An exception waiting for a decision');
  if (row.asked_by === ctx.actor.id || ctx.via === 'AGENT')
    throw forbidden('You asked for this, so someone else must decide.');
  const status = approve ? 'APPROVED' : 'DECLINED';
  await ctx.tx.query('UPDATE incentive_exception SET status = $2, decided_by = $3 WHERE id = $1', [
    id,
    status,
    ctx.actor.id,
  ]);
  await closeWorkItem(ctx, 'BONUS_EXCEPTION', id, approve ? 'Approved' : 'Declined');
  await audit(ctx, {
    action: `BONUS_EXCEPTION_${status}`,
    subject: ['party', row.party_id],
    summary: approve ? 'Bonus exception approved' : 'Bonus exception declined',
  });
};
