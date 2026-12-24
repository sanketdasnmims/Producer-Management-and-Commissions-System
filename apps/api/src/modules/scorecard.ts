import {
  type Score,
  type ScoreFacts,
  addDays,
  addMonths,
  performanceScore,
  persistency,
} from '@pmc/domain';
import { conflict, invalid, notFound } from '../http/errors.js';
import { type Ctx, audit, isOperations } from './context.js';
import { teamOf } from './hierarchy.js';
import { loadParameters } from './parameters.js';
import { livePortal } from './portal.js';
import { change } from './records.js';

/** FIX-15: one number with its parts. The weights and goals are the carrier's own settings. */
const scoreFor = async (ctx: Ctx, partyId: string, ids: readonly string[]): Promise<Score> => {
  const { today } = ctx;
  const [facts] = await ctx.tx.query<ScoreFacts>(
    `WITH own AS (
       SELECT y.*, y.annual_premium * s.credit_pct / 100 AS credited FROM policy y
       JOIN policy_seller s ON s.policy_id = y.id WHERE s.party_id = ANY($1)),
     joined AS (
       SELECT DISTINCT h.lower_id AS id FROM hierarchy_link h
       WHERE h.upper_id = $2 AND h.kind = 'COMPENSATION' AND h.effective_from <= $3 AND (h.effective_to IS NULL OR h.effective_to >= $3)
         -- Someone who moved here from another team did not join the carrier this year.
         AND (SELECT min(c.effective_from) FROM contract c WHERE c.party_id = h.lower_id) > $4)
     SELECT coalesce(sum(credited) FILTER (WHERE sale_date > $4 AND sale_date <= $3), 0)::numeric(14,2)::text AS premium,
            (count(DISTINCT id) FILTER (WHERE sale_date > $4 AND sale_date <= $5))::int AS sold,
            (count(DISTINCT id) FILTER (WHERE sale_date > $4 AND sale_date <= $5 AND status <> 'PENDING'
               AND end_reason IS DISTINCT FROM 'FREE_LOOK'))::int AS placed,
            coalesce(sum(credited) FILTER (WHERE effective_on > $6 AND effective_on <= $7
               AND end_reason IS DISTINCT FROM 'FREE_LOOK'), 0)::numeric(14,2)::text AS cohort,
            coalesce(sum(credited) FILTER (WHERE effective_on > $6 AND effective_on <= $7 AND end_reason IS DISTINCT FROM 'FREE_LOOK'
               AND (ended_on IS NULL OR ended_on >= effective_on + interval '13 months')), 0)::numeric(14,2)::text AS kept,
            (SELECT count(*) FROM joined)::int AS joined,
            (SELECT count(*) FROM joined j WHERE EXISTS (SELECT 1 FROM policy_seller s WHERE s.party_id = j.id))::int AS "joinedAndSold"
     FROM own`,
    [
      ids,
      partyId,
      today,
      addMonths(today, -12),
      addDays(today, -30),
      addMonths(today, -25),
      addMonths(today, -13),
    ],
  );
  const rules = await loadParameters(ctx);
  return performanceScore(
    facts ?? { premium: 0, sold: 0, placed: 0, cohort: 0, kept: 0, joined: 0, joinedAndSold: 0 },
    {
      premiumGoal: rules.score_premium_goal,
      recruitGoal: rules.score_recruit_goal,
      weights: {
        PRODUCTION: rules.score_weight_production,
        PLACEMENT: rules.score_weight_placement,
        PERSISTENCY: rules.score_weight_persistency,
        RECRUITING: rules.score_weight_recruiting,
      },
    },
  );
};

/**
 * A year against the year before. With their team, each policy is counted once and every seller's
 * own share is added, so nothing is counted twice (FIX-16).
 */
export const scorecardFor = async (ctx: Ctx, partyId: string, withTeam: boolean) => {
  const team = await teamOf(ctx, partyId);
  const ids = withTeam ? [partyId, ...team] : [partyId];
  const { tx, today } = ctx;
  const year = addMonths(today, -12);
  const before = addMonths(today, -24);
  const [row] = await tx.query<Record<string, string>>(
    `WITH own AS (
       SELECT y.*, y.annual_premium * s.credit_pct / 100 AS credited, d.product_line FROM policy y
       JOIN policy_seller s ON s.policy_id = y.id JOIN product d ON d.id = y.product_id WHERE s.party_id = ANY($1))
     SELECT coalesce(sum(credited) FILTER (WHERE sale_date > $2), 0)::numeric(14,2)::text AS premium,
            coalesce(sum(credited) FILTER (WHERE sale_date > $3 AND sale_date <= $2), 0)::numeric(14,2)::text AS "premiumBefore",
            (count(DISTINCT id) FILTER (WHERE sale_date > $2))::text AS policies,
            (count(DISTINCT id) FILTER (WHERE sale_date > $3 AND sale_date <= $2))::text AS "policiesBefore",
            coalesce(sum(credited) FILTER (WHERE effective_on > $4 AND effective_on <= $5), 0)::text AS cohort,
            coalesce(sum(credited) FILTER (WHERE effective_on > $4 AND effective_on <= $5
              AND (ended_on IS NULL OR ended_on >= effective_on + interval '13 months')), 0)::text AS kept,
            coalesce((SELECT sum(amount) FROM commission_line WHERE party_id = ANY($1) AND status = 'READY'
              AND kind NOT IN ('ADVANCE', 'RECOVERY', 'LOAN', 'LOAN_REPAID', 'DRAW', 'DRAW_REPAID') AND earned_on > $2), 0)::text AS earned,
            coalesce((SELECT sum(amount) FROM commission_line WHERE party_id = ANY($1) AND status = 'READY'
              AND kind NOT IN ('ADVANCE', 'RECOVERY', 'LOAN', 'LOAN_REPAID', 'DRAW', 'DRAW_REPAID') AND earned_on > $3 AND earned_on <= $2), 0)::text AS "earnedBefore",
            coalesce((SELECT -sum(amount) FROM commission_line WHERE party_id = ANY($1) AND status = 'READY'
              AND kind = 'CHARGEBACK' AND earned_on > $2), 0)::text AS chargebacks,
            coalesce((SELECT sum(advanced - repaid - recovered - written_off) FROM advance_account WHERE party_id = ANY($1)), 0)::text AS debt
     FROM own`,
    [ids, year, before, addMonths(today, -25), addMonths(today, -13)],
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
               WHERE s.party_id = ANY($1) AND date_trunc('month', y.sale_date) = m)::numeric(14,2)::text AS premium,
            (SELECT count(DISTINCT y.id) FROM policy y JOIN policy_seller s ON s.policy_id = y.id
               WHERE s.party_id = ANY($1) AND date_trunc('month', y.sale_date) = m)::int AS policies,
            (SELECT coalesce(sum(amount), 0) FROM commission_line WHERE party_id = ANY($1) AND status = 'READY'
               AND kind NOT IN ('ADVANCE', 'RECOVERY', 'LOAN', 'LOAN_REPAID', 'DRAW', 'DRAW_REPAID') AND date_trunc('month', earned_on) = m)::text AS earned,
            (SELECT coalesce(sum(amount), 0) FROM commission_line WHERE party_id = ANY($1) AND status = 'READY'
               AND kind = 'ADVANCE' AND date_trunc('month', earned_on) = m)::text AS advanced
     FROM generate_series(date_trunc('month', $2::date) - interval '11 months', date_trunc('month', $2::date), interval '1 month') m ORDER BY m`,
    [ids, today],
  );
  return {
    teamSize: team.length,
    withTeam,
    score: await scoreFor(ctx, partyId, ids),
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
       WHERE s.party_id = ANY($1) AND y.sale_date > $2 GROUP BY 1 ORDER BY 2 DESC`,
      [ids, year],
    ),
  };
};

export type GoalMeasure = 'PREMIUM' | 'POLICY_COUNT';
export interface Goal {
  readonly measure: GoalMeasure;
  readonly target: string;
  readonly reached: string;
  /** Where they would be today at an even pace through the year. */
  readonly expected: string;
  readonly setBy: string;
}
export interface Ranking {
  readonly place: number;
  readonly of: number;
  readonly rows: {
    readonly place: number;
    /** Null when the carrier hides names. */
    readonly name: string | null;
    readonly premium: string;
    readonly isYou: boolean;
  }[];
}

/** An agency is measured with its team, because it sells through them. A person is not. */
const measured = async (
  ctx: Ctx,
  partyId: string,
): Promise<{ readonly isPerson: boolean; readonly ids: string[] }> => {
  const [party] = await ctx.tx.query<{ kind: string }>('SELECT kind FROM party WHERE id = $1', [
    partyId,
  ]);
  if (!party) throw notFound('That producer');
  const isPerson = party.kind === 'PERSON';
  return { isPerson, ids: isPerson ? [partyId] : [partyId, ...(await teamOf(ctx, partyId))] };
};

/** Goals for this year. An agency's goal counts what its team sells too. */
const goalsFor = async (ctx: Ctx, partyId: string, ids: readonly string[]): Promise<Goal[]> => {
  const year = Number(ctx.today.slice(0, 4));
  const passed =
    (Date.parse(ctx.today) - Date.parse(`${year}-01-01`)) /
    86_400_000 /
    (year % 4 === 0 ? 366 : 365);
  return ctx.tx.query<Goal>(
    `WITH sold AS (
       SELECT coalesce(sum(y.annual_premium * s.credit_pct / 100), 0) AS premium, count(DISTINCT y.id) AS policies
       FROM policy y JOIN policy_seller s ON s.policy_id = y.id
       WHERE s.party_id = ANY($2) AND y.sale_date BETWEEN $3 AND $4 AND y.end_reason IS DISTINCT FROM 'FREE_LOOK')
     SELECT g.measure, g.target::text, (CASE g.measure WHEN 'PREMIUM' THEN sold.premium ELSE sold.policies END)::numeric(14,2)::text AS reached,
            (g.target * $5::numeric)::numeric(14,2)::text AS expected, g.set_by AS "setBy"
     FROM goal g CROSS JOIN sold WHERE g.party_id = $1 AND g.year = $6 ORDER BY g.measure DESC`,
    [partyId, ids, `${year}-01-01`, ctx.today, passed.toFixed(6), year],
  );
};

/** Null target takes a goal away. It is a wish, so it never changes pay. */
export const setGoal = async (
  ctx: Ctx,
  partyId: string,
  input: { readonly measure: GoalMeasure; readonly target: string | null },
): Promise<void> => {
  if (!isOperations(ctx) && ctx.actor.partyId !== partyId) throw notFound('That producer');
  const year = Number(ctx.today.slice(0, 4));
  const key = [partyId, year, input.measure];
  const [before] = await ctx.tx.query<{ target: string }>(
    'SELECT target::text FROM goal WHERE party_id = $1 AND year = $2 AND measure = $3',
    key,
  );
  if (input.target === null) {
    if (!before) throw conflict('There is no such goal.');
    await ctx.tx.query('DELETE FROM goal WHERE party_id = $1 AND year = $2 AND measure = $3', key);
  } else {
    if (Number(input.target) <= 0) throw invalid('Enter a goal above zero.');
    await ctx.tx.query(
      `INSERT INTO goal (party_id, year, measure, target, set_by) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (party_id, year, measure) DO UPDATE SET target = $4, set_by = $5, set_at = now()`,
      [...key, input.target, ctx.actor.name],
    );
  }
  const what = input.measure === 'PREMIUM' ? 'Premium' : 'Policies';
  await audit(ctx, {
    action: 'GOAL_SET',
    subject: ['party', partyId],
    summary:
      input.target === null
        ? `${what} goal for ${year} removed`
        : `${what} goal for ${year}: ${input.target}`,
    before: before ?? null,
    after: input.target === null ? null : { target: input.target },
  });
};

/** Places by premium this year, among people who sell. The top five, and those next to them. */
const rankingFor = async (
  ctx: Ctx,
  partyId: string,
  showNames: boolean,
): Promise<Ranking | null> => {
  const rows = await ctx.tx.query<Ranking['rows'][number] & { readonly of: number }>(
    `WITH sold AS (
       SELECT p.id, p.name, sum(y.annual_premium * s.credit_pct / 100) AS premium
       FROM party p JOIN policy_seller s ON s.party_id = p.id JOIN policy y ON y.id = s.policy_id
       WHERE p.kind = 'PERSON' AND p.status = 'ACTIVE' AND y.sale_date BETWEEN date_trunc('year', $2::date) AND $2
         AND y.end_reason IS DISTINCT FROM 'FREE_LOOK' GROUP BY p.id, p.name),
     placed AS (SELECT *, rank() OVER (ORDER BY premium DESC)::int AS place, (count(*) OVER ())::int AS total FROM sold),
     me AS (SELECT place FROM placed WHERE id = $1)
     SELECT placed.place, placed.name, placed.premium::numeric(14,2)::text AS premium, placed.id = $1 AS "isYou", placed.total AS of
     FROM placed CROSS JOIN me WHERE placed.place <= 5 OR abs(placed.place - me.place) <= 1
     ORDER BY placed.place, placed.id = $1 DESC, placed.premium LIMIT 12`,
    [partyId, ctx.today],
  );
  const mine = rows.find((row) => row.isYou);
  if (!mine) return null;
  return {
    place: mine.place,
    of: mine.of,
    rows: rows.map(({ place, name, premium, isYou }) => ({
      place,
      name: isYou || showNames ? name : null,
      premium,
      isYou,
    })),
  };
};

/** Goals and rank together. The carrier decides whether producers see a ranking, and the names. */
export const progressFor = async (ctx: Ctx, partyId: string) => {
  const { ranking, names } = (await livePortal(ctx)).progress;
  const operations = isOperations(ctx);
  const { isPerson, ids } = await measured(ctx, partyId);
  // Only people are ranked. Operations always sees it.
  const rankingOn = isPerson && (operations || ranking);
  return {
    year: Number(ctx.today.slice(0, 4)),
    withTeam: ids.length > 1,
    score: await scoreFor(ctx, partyId, ids),
    goals: await goalsFor(ctx, partyId, ids),
    ranking: rankingOn ? await rankingFor(ctx, partyId, operations || names) : null,
    rankingOn,
  };
};
