import type { Decimal } from 'decimal.js';
import { type Numeric, dec, formatMoney } from './money.js';

export type ScoreKey = 'PRODUCTION' | 'PLACEMENT' | 'PERSISTENCY' | 'RECRUITING';

export interface ScoreFacts {
  /** Premium credited in the last twelve months. */
  readonly premium: Numeric;
  /** Policies sold in the last twelve months that had time to start, and those that did and stayed. */
  readonly sold: number;
  readonly placed: number;
  /** Premium that is old enough to measure at 13 months, and what lasted. */
  readonly cohort: Numeric;
  readonly kept: Numeric;
  /** People who joined directly under them in the last twelve months, and those who made a sale. */
  readonly joined: number;
  readonly joinedAndSold: number;
}

export interface ScoreRules {
  /** The premium in a year that earns a full production score. */
  readonly premiumGoal: number;
  /** The recruiting credits in a year that earn a full recruiting score. */
  readonly recruitGoal: number;
  readonly weights: Readonly<Record<ScoreKey, number>>;
}

export interface ScorePart {
  readonly key: ScoreKey;
  readonly label: string;
  /** 0 to 100, or null when there is not enough to measure. A null part is left out, never a zero. */
  readonly score: string | null;
  readonly weight: number;
  /** Production credits and recruiting credits are counted, so each has a number of its own. */
  readonly credits: string | null;
  readonly why: string;
  readonly improve: string;
}

export interface Score {
  readonly index: string | null;
  readonly parts: readonly ScorePart[];
}

const HUNDRED = dec(100);
const share = (part: Numeric, whole: Numeric): Decimal | null =>
  dec(whole).lessThanOrEqualTo(0)
    ? null
    : dec(part).dividedBy(whole).times(100).clampedTo(0, HUNDRED);
const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** One credit for every $1,000 of premium credited to them. */
export const productionCredits = (premium: Numeric): Decimal =>
  dec(premium).dividedBy(1000).toDecimalPlaces(1);

/** One credit when someone joins, and one more once that person has sold something. */
export const recruitingCredits = (joined: number, joinedAndSold: number): number =>
  joined + joinedAndSold;

const production = ({ premium }: ScoreFacts, rules: ScoreRules) => {
  const score = share(premium, rules.premiumGoal);
  const short = dec(rules.premiumGoal).minus(premium);
  return {
    label: 'Production',
    score,
    credits: productionCredits(premium).toString(),
    why: `${formatMoney(premium)} of premium in 12 months, against ${formatMoney(rules.premiumGoal)} for a full score.`,
    improve: short.greaterThan(0)
      ? `${formatMoney(short)} more premium in 12 months brings this to 100.`
      : 'This is at its highest. Keep selling at this pace.',
  };
};

const placement = ({ sold, placed }: ScoreFacts) => {
  const lost = sold - placed;
  return {
    label: 'Placement',
    score: share(placed, sold),
    credits: null,
    why:
      sold === 0
        ? 'No policy sold in the last 12 months has had 30 days to start.'
        : `${placed} of ${count(sold, 'policy', 'policies')} started and were kept past the free-look period.`,
    improve:
      sold === 0
        ? 'It is measured from 30 days after a sale.'
        : lost === 0
          ? 'This is at its highest. Every policy sold was placed.'
          : `${count(lost, 'policy was', 'policies were')} not taken up or sent back. Go through the policy with the customer when it arrives.`,
  };
};

const persisting = ({ kept, cohort }: ScoreFacts) => {
  const lost = dec(cohort).minus(kept);
  return {
    label: 'Persistency',
    score: share(kept, cohort),
    credits: null,
    why: dec(cohort).isZero()
      ? 'No policy is 13 months old yet.'
      : `${formatMoney(kept)} of ${formatMoney(cohort)} of premium was still in force after 13 months.`,
    improve: dec(cohort).isZero()
      ? 'It is measured once a policy is 13 months old.'
      : lost.isZero()
        ? 'This is at its highest. Every policy lasted 13 months.'
        : `${formatMoney(lost)} of premium ended early. Call customers as soon as a payment is missed.`,
  };
};

const recruiting = ({ joined, joinedAndSold }: ScoreFacts, rules: ScoreRules) => {
  const credits = recruitingCredits(joined, joinedAndSold);
  const waiting = joined - joinedAndSold;
  return {
    label: 'Recruiting',
    // Not everyone recruits, so nobody loses points for not doing it.
    score: joined === 0 ? null : share(credits, rules.recruitGoal),
    credits: String(credits),
    why:
      joined === 0
        ? 'Nobody joined in the last 12 months, so this does not count.'
        : `${count(joined, 'person', 'people')} joined in the last 12 months and ${joinedAndSold} made a sale. ${rules.recruitGoal} credits earn a full score.`,
    improve:
      joined === 0
        ? 'Inviting someone who then joins earns 1 credit, and 1 more once they sell.'
        : credits >= rules.recruitGoal
          ? 'This is at its highest.'
          : waiting > 0
            ? `Help ${count(waiting, 'new person', 'new people')} make a first sale. Each one earns 1 more credit.`
            : 'Each new person who joins earns 1 credit, and 1 more once they sell.',
  };
};

/** FIX-15: every part says how it was worked out and what would raise it. */
export const performanceScore = (facts: ScoreFacts, rules: ScoreRules): Score => {
  const parts = (
    [
      ['PRODUCTION', production(facts, rules)],
      ['PLACEMENT', placement(facts)],
      ['PERSISTENCY', persisting(facts)],
      ['RECRUITING', recruiting(facts, rules)],
    ] as const
  ).map(([key, part]) => ({ key, weight: rules.weights[key], ...part }));
  const counted = parts.filter((part) => part.score !== null && part.weight > 0);
  const weight = counted.reduce((total, part) => total + part.weight, 0);
  return {
    index:
      weight === 0
        ? null
        : counted
            .reduce((total, part) => total.plus((part.score ?? dec(0)).times(part.weight)), dec(0))
            .dividedBy(weight)
            .toFixed(0),
    parts: parts.map((part) => ({ ...part, score: part.score?.toFixed(0) ?? null })),
  };
};
