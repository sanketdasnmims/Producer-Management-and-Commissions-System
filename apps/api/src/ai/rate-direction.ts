import { dec, formatMoney } from '@pmc/domain';
import type { DraftChange } from './plan-schema.js';

type Dec = ReturnType<typeof dec>;

/**
 * A rate change read against the rates there are now (FIX-38): what it was, whether it goes the way
 * the person said, and whether an upline would be left with nothing. Plans from rules and from a
 * model are checked alike.
 */
export interface RateNow {
  readonly planCode: string;
  readonly level: string;
  readonly state: string | null;
  readonly productCode?: string | null;
  readonly yearFrom: number;
  readonly yearTo: number;
  readonly value: string;
  readonly effectiveTo: string | null;
}
interface RateSetup {
  readonly plans: readonly {
    readonly code: string;
    readonly name: string;
    readonly method?: string;
  }[];
  readonly rates: readonly RateNow[];
  readonly names: Readonly<Record<string, string>>;
}
type RateChange = Extract<DraftChange, { type: 'SET_RATE' }>;
type Place = Pick<RateChange, 'planCode' | 'level' | 'state' | 'productCode'>;

const ratesOf = (changes: readonly DraftChange[]): RateChange[] =>
  changes.filter((change) => change.type === 'SET_RATE');

/** The closest rates there are: for this state and product, then for one of them, then the general one. */
export const nearestRates = (
  rates: readonly RateNow[],
  { planCode, level, state, productCode }: Place,
  year: number | null,
): RateNow[] => {
  const near = (row: RateNow): number =>
    (row.state === (state ?? null) ? 2 : row.state === null ? 0 : -9) +
    ((row.productCode ?? null) === (productCode ?? null) ? 1 : row.productCode ? -9 : 0);
  const rows = rates.filter(
    (row) =>
      row.planCode === planCode &&
      row.level === level &&
      row.effectiveTo === null &&
      (year === null || (row.yearFrom <= year && year <= row.yearTo)),
  );
  const best = Math.max(...rows.map(near));
  return best < 0 ? [] : rows.filter((row) => near(row) === best);
};

const nowOf = (change: RateChange, setup: RateSetup): Dec | null => {
  const [row] = nearestRates(setup.rates, change, change.yearFrom);
  return row ? dec(row.value) : null;
};

/** 80% in most plans, and $5.50 in one that pays for each employee. */
const shown = (value: Dec | number, planCode: string, setup: RateSetup): string => {
  const plan = setup.plans.find((item) => item.code === planCode);
  return plan?.method === 'PEPM' ? formatMoney(value) : `${dec(value).toString()}%`;
};

/** "80% to 70%" for a step, or the new rate alone where there was none. */
export const rateStep = (change: RateChange, setup: RateSetup): string => {
  const now = nowOf(change, setup);
  const value = shown(change.value, change.planCode, setup);
  if (now === null) return value;
  return now.equals(change.value)
    ? `stays at ${value}`
    : `${shown(now, change.planCode, setup)} to ${value}`;
};

const UP =
  /\b(rais(?:e|es|ing)|increas(?:e|es|ing)|boost|lift|bump|higher|more(?! than)|(?:go|goes|move|put|push|take|bring)\b.{0,40}?\bup\b(?!.front))\b/gi;
const DOWN =
  /\b(lower(?:s|ing)?|decreas(?:e|es|ing)|cut|cuts|cutting|reduc(?:e|es|ing)|drop|trim|less(?! than)|(?:bump|go|goes|move|bring|take|put)\b.{0,40}?\bdown)\b/gi;
export type Direction = 'UP' | 'DOWN';
/** Which way the words point, or null when they do not say or say both. */
export const directionIn = (text: string): Direction | null => {
  const down = DOWN.test(text);
  DOWN.lastIndex = 0;
  // "Bump down" holds an up word, so the down words are taken out first.
  const up = UP.test(text.replace(DOWN, ' '));
  UP.lastIndex = 0;
  return up === down ? null : up ? 'UP' : 'DOWN';
};

/** Put into the request once someone says yes, so the question is not asked again. */
export const CONFIRMED = 'yes, those rates are meant';
export const OTHER_RATE = 'no, another rate';
const QUESTION_END = 'or did you mean another rate?';

/** An answer to the question below, in words the planner knows. Null when it is no answer. */
export const answerToDirection = (question: string, answer: string): string | null => {
  if (!question.endsWith(QUESTION_END)) return null;
  const given = /\d+(?:\.\d+)?(?=[^\d]*$)/.exec(answer)?.[0];
  const no =
    /^\s*(no|nope|nah|not|neither|wrong|cancel|don[’']?t|do not)\b|\b(another|different|other) rate\b/i;
  const offered = [...question.matchAll(/(\d+(?:\.\d+)?)%?(?= is a | from | to |[,.?]|$)/g)].map(
    ([, value]) => Number(value),
  );
  const target = offered.at(-1);
  if (given && Number(given) !== target) return `make it ${given}%`;
  if (no.test(answer)) return OTHER_RATE;
  const way = directionIn(answer);
  const wanted = directionIn(/Do you want to (lower|raise)/.exec(question)?.[1] ?? '');
  if (way && wanted && way !== wanted) return OTHER_RATE;
  return given ||
    way ||
    /\b(yes|yeah|yep|ok|okay|sure|correct|right|confirm\w*|go ahead|do it|please do|that is (what|right)|i do|fine)\b/i.test(
      answer,
    )
    ? CONFIRMED
    : null;
};

const list = (items: readonly string[]): string =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1) ?? ''}`;

export interface Worded {
  readonly change: RateChange;
  /** The way the words around this rate point. */
  readonly direction: Direction | null;
}
/**
 * A question when "bump" would cut pay or "lower" would raise it. The person may have the current
 * rate wrong, and only they know which of the two they meant.
 */
export const againstTheWords = (worded: readonly Worded[], setup: RateSetup): string | null => {
  const moves = worded.flatMap(({ change, direction }) => {
    const now = nowOf(change, setup);
    if (now === null) return [];
    const step = dec(change.value).comparedTo(now);
    return [
      {
        change,
        now,
        way: step > 0 ? ('UP' as const) : step < 0 ? ('DOWN' as const) : null,
        direction,
      },
    ];
  });
  const wrong = moves.filter(({ way, direction }) => direction && way && way !== direction);
  const [first] = wrong;
  if (!first) {
    // "Bump to 80%" where it is 80% already asks for something this would not do.
    const same = moves.filter(({ way, direction }) => direction && way === null);
    const [one] = same;
    return one && same.length === moves.length
      ? `${list([...new Set(same.map(({ change }) => setup.names[change.level] ?? change.level))])} ${same.length > 1 ? 'are' : 'is'} already at ${shown(one.now, one.change.planCode, setup)}. What should the new rate be?`
      : null;
  }
  const differs = (pick: (change: RateChange) => unknown): boolean =>
    new Set(moves.map(({ change }) => pick(change))).size > 1;
  const nameOf = (change: RateChange): string =>
    [
      setup.names[change.level] ?? change.level,
      ...(differs((item) => item.state) ? [change.state ?? 'all states'] : []),
      ...(differs((item) => item.productCode) && change.productCode
        ? [setup.names[change.productCode] ?? change.productCode]
        : []),
      ...(differs((item) => item.yearFrom)
        ? [change.yearFrom === 1 ? 'first year' : `year ${change.yearFrom} and later`]
        : []),
    ].join(', ');
  const rate = ({ change }: (typeof moves)[number], value: Dec | number): string =>
    shown(value, change.planCode, setup);
  const oneRate = new Set(moves.map(({ change }) => change.value)).size === 1;
  if (wrong.length === moves.length && oneRate && new Set(wrong.map(({ way }) => way)).size === 1) {
    const [does, verb] = first.way === 'DOWN' ? ['cut', 'lower'] : ['raise', 'raise'];
    const value = rate(first, first.change.value);
    const one = moves.length === 1;
    return `${list(moves.map((move) => `${nameOf(move.change)} is at ${rate(move, move.now)}`))} now, so ${value} is a ${does}${one ? '' : ' for all of them'}. Do you want to ${verb} ${one ? 'it' : 'them'} to ${value}, ${QUESTION_END}`;
  }
  const lines = moves.map((move) =>
    move.way === null
      ? `${nameOf(move.change)} would stay at ${rate(move, move.now)}.`
      : `${nameOf(move.change)} would go ${move.way === 'UP' ? 'up' : 'down'} from ${rate(move, move.now)} to ${rate(move, move.change.value)}.`,
  );
  return `${lines.join(' ')} Do you want these rates, ${QUESTION_END}`;
};

/** An upline earns the gap between its rate and the highest below it. This says when a gap closes. */
export const lostOverrides = (drafted: readonly DraftChange[], setup: RateSetup): string[] => {
  const changes = ratesOf(drafted);
  const warnings = new Set<string>();
  for (const change of changes) {
    const levels = [
      ...new Set(
        setup.rates.filter((row) => row.planCode === change.planCode).map((row) => row.level),
      ),
    ].flatMap((level) => {
      const place = { ...change, level };
      const now = nowOf(place, setup);
      const changed = changes.find(
        (item) =>
          item.level === level &&
          item.planCode === change.planCode &&
          (item.state ?? null) === (change.state ?? null) &&
          (item.productCode ?? null) === (change.productCode ?? null) &&
          item.yearFrom <= change.yearFrom &&
          change.yearFrom <= item.yearTo,
      );
      return now === null ? [] : [{ level, now, then: changed ? dec(changed.value) : now }];
    });
    const closed = levels.flatMap((upper) => {
      const under = levels.filter(
        (lower) => upper.now.greaterThan(lower.now) && !upper.then.greaterThan(lower.then),
      );
      return under.length > 0 ? [{ upper, under }] : [];
    });
    if (closed.length === 0) continue;
    if (levels.every(({ then }) => then.equals(levels[0]?.then ?? 0))) {
      warnings.add(
        'Every level would have the same rate, so uplines earn no override on these sales.',
      );
      continue;
    }
    const name = (level: string): string => setup.names[level] ?? level;
    for (const { upper, under } of closed)
      warnings.add(
        `${name(upper.level)} would earn no override on sales by ${list(under.map(({ level }) => name(level)))}, because its rate would be no higher.`,
      );
  }
  return [...warnings];
};
