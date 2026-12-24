import { type IsoDate, dec, formatDate, formatMoney, money, profitPay } from '@pmc/domain';
import { z } from 'zod';
import { conflict, forbidden, invalid, notFound } from '../http/errors.js';
import { insertLine } from './commissions.js';
import { type Ctx, audit } from './context.js';
import { closeWorkItem, openWorkItem } from './work-items.js';

const percent = z.string().regex(/^\d{1,3}(\.\d{1,4})?$/, 'Use a percent like 60.');
const amount = z.string().regex(/^\d{1,12}(\.\d{1,2})?$/, 'Use an amount like 125.50.');

export const profitRules = z
  .object({
    method: z.enum(['LOSS_RATIO', 'PROFIT_SHARE']),
    minimumPremium: amount.default('0'),
    bands: z
      .array(
        z.object({
          lossRatioUpTo: percent,
          growthAtLeast: percent.nullable().default(null),
          pct: percent,
        }),
      )
      .max(20)
      .default([]),
    expensePct: percent.default('0'),
    sharePct: percent.default('0'),
    carriesLoss: z.boolean().default(false),
    mostPaid: amount.nullable().default(null),
  })
  .refine(
    (rules) => rules.method !== 'LOSS_RATIO' || rules.bands.length > 0,
    'Add at least one loss ratio band.',
  )
  .refine(
    (rules) => rules.method !== 'PROFIT_SHARE' || Number(rules.sharePct) > 0,
    'Enter the share of profit to pay.',
  );
type Rules = z.infer<typeof profitRules>;

export interface ProfitProgramRow {
  readonly id: string;
  readonly name: string;
  readonly periodStart: IsoDate;
  readonly periodEnd: IsoDate;
  readonly rules: Rules;
}

export const listProfitPrograms = (ctx: Ctx): Promise<ProfitProgramRow[]> =>
  ctx.tx.query<ProfitProgramRow>(
    `SELECT id, name, period_start AS "periodStart", period_end AS "periodEnd", rules FROM profit_program
     ORDER BY period_start DESC, name`,
  );

interface ResultRow {
  readonly id: string;
  readonly partyId: string;
  readonly partyName: string;
  readonly earnedPremium: string;
  readonly priorPremium: string;
  readonly incurredLosses: string;
  readonly carriedLoss: string;
  readonly enteredBy: string;
  readonly paid: boolean;
}
export interface ProfitResultRow extends ResultRow {
  readonly amount: string;
  readonly lossRatio: string | null;
  readonly steps: ReturnType<typeof profitPay>['steps'];
}

const RESULT = `SELECT r.id, r.party_id AS "partyId", p.name AS "partyName", r.earned_premium::text AS "earnedPremium",
    r.prior_premium::text AS "priorPremium", r.incurred_losses::text AS "incurredLosses", r.carried_loss::text AS "carriedLoss",
    u.name AS "enteredBy", r.line_id IS NOT NULL AS paid
  FROM profit_result r JOIN party p ON p.id = r.party_id JOIN app_user u ON u.id = r.entered_by`;

const program = async (ctx: Ctx, id: string): Promise<ProfitProgramRow> => {
  const row = (await listProfitPrograms(ctx)).find((item) => item.id === id);
  if (!row) throw notFound('That program');
  return row;
};
const worked = (rules: Rules, row: ResultRow): ProfitResultRow => {
  const outcome = profitPay(rules, row);
  return {
    ...row,
    amount: money(outcome.amount),
    lossRatio: outcome.lossRatio?.toFixed(1) ?? null,
    steps: outcome.steps,
  };
};

export const profitResults = async (ctx: Ctx, id: string): Promise<ProfitResultRow[]> => {
  const { rules } = await program(ctx, id);
  const rows = await ctx.tx.query<ResultRow>(`${RESULT} WHERE r.program_id = $1 ORDER BY p.name`, [
    id,
  ]);
  return rows.map((row) => worked(rules, row));
};

/** Premium and losses come from the policy and claim systems. Typing or importing them pays nobody yet. */
export const saveProfitResult = async (
  ctx: Ctx,
  id: string,
  input: {
    readonly partyId: string;
    readonly earnedPremium: string;
    readonly priorPremium: string;
    readonly incurredLosses: string;
  },
): Promise<ProfitResultRow> => {
  if (ctx.via === 'AGENT') throw forbidden('A person enters the results.');
  const { name, periodStart, periodEnd } = await program(ctx, id);
  if (periodEnd > ctx.today) throw conflict(`This period ends on ${formatDate(periodEnd)}.`);
  const [party] = await ctx.tx.query<{ name: string }>('SELECT name FROM party WHERE id = $1', [
    input.partyId,
  ]);
  if (!party) throw notFound('That agency');
  const [paid] = await ctx.tx.query(
    'SELECT 1 FROM profit_result WHERE program_id = $1 AND party_id = $2 AND line_id IS NOT NULL',
    [id, input.partyId],
  );
  if (paid) throw conflict('This has been paid. Post a correction instead.');
  // A loss left over from the program of the period just before, when that one carries losses.
  const earlier = await ctx.tx.query<ResultRow & { rules: Rules }>(
    `${RESULT.replace('SELECT r.id', 'SELECT g.rules, r.id')} JOIN profit_program g ON g.id = r.program_id
     WHERE r.party_id = $1 AND g.period_end < $2 AND g.id <> $3 AND r.line_id IS NOT NULL AND g.name = $4
     ORDER BY g.period_end DESC LIMIT 1`,
    [input.partyId, periodStart, id, name],
  );
  const [before] = earlier;
  const carried = before ? money(profitPay(before.rules, before).carriedLoss) : '0.00';
  await ctx.tx.query(
    `INSERT INTO profit_result (program_id, party_id, earned_premium, prior_premium, incurred_losses, carried_loss, entered_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (program_id, party_id) DO UPDATE SET earned_premium = EXCLUDED.earned_premium,
       prior_premium = EXCLUDED.prior_premium, incurred_losses = EXCLUDED.incurred_losses, carried_loss = EXCLUDED.carried_loss,
       entered_by = EXCLUDED.entered_by, entered_at = now()`,
    [
      id,
      input.partyId,
      input.earnedPremium,
      input.priorPremium,
      input.incurredLosses,
      carried,
      ctx.actor.id,
    ],
  );
  const row = (await profitResults(ctx, id)).find((item) => item.partyId === input.partyId);
  if (!row) throw new Error('The result was not saved');
  await openWorkItem(ctx, {
    type: 'PROFIT_APPROVAL',
    title: `Approve ${name} for ${party.name}: ${formatMoney(row.amount)}`,
    detail: `Loss ratio ${row.lossRatio ?? 'none'}%, earned premium ${formatMoney(row.earnedPremium)}, losses ${formatMoney(row.incurredLosses)}.`,
    subject: ['profit_result', row.id],
    amount: row.amount,
    notFor: ctx.actor.id,
  });
  await audit(ctx, {
    action: 'PROFIT_RESULT',
    subject: ['party', input.partyId],
    summary: `${name}: results entered, ${formatMoney(row.amount)} to approve`,
    after: input,
  });
  return row;
};

export const approveProfit = async (ctx: Ctx, resultId: string): Promise<void> => {
  if (ctx.via === 'AGENT') throw forbidden('A person approves pay.');
  const [found] = await ctx.tx.query<{
    program_id: string;
    entered_by: string;
    line_id: string | null;
  }>('SELECT program_id, entered_by, line_id FROM profit_result WHERE id = $1 FOR UPDATE', [
    resultId,
  ]);
  if (!found) throw notFound('That result');
  if (found.line_id) throw conflict('This has already been paid.');
  if (found.entered_by === ctx.actor.id)
    throw forbidden('You entered these results, so someone else must approve them.');
  const { name, periodEnd } = await program(ctx, found.program_id);
  const row = (await profitResults(ctx, found.program_id)).find((item) => item.id === resultId);
  if (!row) throw notFound('That result');
  if (dec(row.amount).isNegative()) throw invalid('This cannot be paid.');
  // A line is posted even when it pays nothing, so the producer can read why.
  const line = await insertLine(ctx, {
    partyId: row.partyId,
    policyId: null,
    kind: 'BONUS',
    amount: row.amount,
    basisAmount: row.earnedPremium,
    trace: [{ label: 'Program', detail: `To ${formatDate(periodEnd)}`, value: name }, ...row.steps],
    earnedOn: ctx.today,
  });
  await ctx.tx.query('UPDATE profit_result SET line_id = $2, approved_by = $3 WHERE id = $1', [
    resultId,
    line,
    ctx.actor.id,
  ]);
  await closeWorkItem(ctx, 'PROFIT_APPROVAL', resultId, 'Approved');
  await audit(ctx, {
    action: 'PROFIT_APPROVED',
    subject: ['party', row.partyId],
    summary: `${name}: ${formatMoney(row.amount)} joins the next payment`,
  });
};
