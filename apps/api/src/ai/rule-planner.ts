import { type IsoDate, addDays, addMonths, dec } from '@pmc/domain';
import { PARAMETERS, type ParameterKey } from '../modules/parameters.js';
import type { DraftChange, DraftPlan } from './plan-schema.js';
import {
  CONFIRMED,
  type Direction,
  OTHER_RATE,
  type RateNow,
  type Worded,
  againstTheWords,
  answerToDirection,
  directionIn,
  nearestRates,
} from './rate-direction.js';
import {
  findDate,
  findLine,
  findState,
  findStates,
  firstOfNextMonth,
  inDigits,
  withoutDates,
} from './words.js';

export interface Setup {
  readonly today: IsoDate;
  readonly plans: readonly {
    readonly code: string;
    readonly name: string;
    readonly method?: string;
  }[];
  readonly rates: readonly RateNow[];
  readonly parties?: readonly { readonly name: string }[];
  readonly levels: readonly string[];
  readonly names: Readonly<Record<string, string>>;
  readonly products: readonly {
    readonly code: string;
    readonly name: string;
    readonly productLine: 'PC' | 'LIFE' | 'ANNUITY' | 'GROUP';
  }[];
  readonly stateRules: readonly {
    readonly state: string;
    readonly appointmentRule: 'BEFORE_SALE' | 'FIRST_BUSINESS' | 'NONE';
    readonly filingDays: number;
  }[];
}

type Part = {
  readonly changes?: DraftChange[];
  readonly question?: string;
  /** Something asked for that could not be kept. */
  readonly note?: string;
} | null;

const amountOf = (digits: string, unit = ''): number =>
  Number(digits.replaceAll(',', '')) *
  ({ k: 1e3, thousand: 1e3, m: 1e6, million: 1e6 }[unit.toLowerCase()] ?? 1);

const mentions = (text: string, words: string): boolean =>
  new RegExp(
    `(?<!\\w)${words.replace(/[^A-Za-z0-9 ]/g, '.').replaceAll('_', '[ _]')}s?(?!\\w)`,
    'i',
  ).test(text);

/** Words many plans share say nothing about which one is meant. */
const COMMON = new Set('life level group annuity plan per and new renewal scale single'.split(' '));
/** By code, by name, or by a word only that plan has, so "the heaped plan" is enough. */
const plansNamed = (text: string, setup: Setup): Setup['plans'][number][] => {
  const exact = setup.plans.filter(
    (plan) => mentions(text, plan.code) || mentions(text, plan.name),
  );
  if (exact.length > 0) return exact;
  const words = (name: string): string[] =>
    name
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length > 3);
  const loose = setup.plans.filter((plan) =>
    words(plan.name).some(
      (word) =>
        !COMMON.has(word) &&
        mentions(text, word) &&
        setup.plans.every((other) => other === plan || !words(other.name).includes(word)),
    ),
  );
  if (loose.length > 0) return loose;
  // "Level life" is Life level in another order.
  return setup.plans.filter(
    (plan) =>
      words(plan.name).length > 1 &&
      new RegExp(`\\b${plan.name.split(' ').reverse().join(' ')}\\b`, 'i').test(text),
  );
};
const planNamed = (text: string, setup: Setup): Setup['plans'][number] | null => {
  const [only, another] = plansNamed(text, setup);
  return only && !another ? only : null;
};

const MOVES = [
  /\b(?:move|put|place)\s+(?<who>.+?)\s+(?:under|to|below|beneath)\s+(?<upline>.+?)(?=\s+(?:from|starting|effective|on|for|as of|in)\b|[.,;]|$)/i,
  /(?:^|,\s*)(?<who>[A-Z][\w&'’. ]+?)\s+(?:should|will|must|now|needs to)\s+(?:now\s+)?(?:be under|reports? to|sit under|work under)\s+(?<upline>.+?)(?=\s+(?:from|starting|effective|on|for|as of|in|now)\b|[.,;]|$)/i,
  /\bmake\s+(?<upline>.+?)\s+(?:the\s+)?upline\s+(?:of|for)\s+(?<who>.+?)(?=\s+(?:from|starting|effective|on|for|as of|in)\b|[.,;]|$)/i,
] as const;

const planMove = (text: string, setup: Setup): Part => {
  const found = MOVES.map((pattern) => pattern.exec(text)).find((match) => match);
  const { who, upline } = found?.groups ?? {};
  if (!found || !who || !upline) return null;
  if (/%|\bpercent\b/i.test(who + upline) || planNamed(upline, setup)) return null;
  return {
    changes: [
      {
        type: 'MOVE_PRODUCER',
        partyName: who.trim(),
        uplineName: upline.trim(),
        productLine: findLine(text.replace(found[0], '')),
        effectiveFrom: findDate(text, setup.today) ?? firstOfNextMonth(setup.today),
      },
    ],
  };
};

const planStateRule = (text: string, setup: Setup): Part => {
  if (!/\bappoint/i.test(text)) return null;
  const states = findStates(text);
  if (states.length === 0) return { question: 'Which state should this appointment rule cover?' };
  const rule = /\bbefore\b/i.test(text)
    ? 'BEFORE_SALE'
    : /\bfirst (business|sale|policy)|just.in.time|with the first\b/i.test(text)
      ? 'FIRST_BUSINESS'
      : /\b(no|not|without|don[’']?t|doesn[’']?t|stop|drop)\b.*\b(need\w*|requir\w*|appoint\w*)|\bnot at all\b|\bno longer\b/i.test(
            text,
          )
        ? 'NONE'
        : null;
  const fee = /\bfee\b/i.test(text) ? text.match(/\$\s?(\d+(?:\.\d{1,2})?)/)?.[1] : undefined;
  const days = withoutDates(text).match(/\b(\d{1,2})\s*(?:-\s*)?days?\b/i)?.[1];
  const changes: DraftChange[] = [];
  for (const state of states) {
    const now = setup.stateRules.find((item) => item.state === state);
    // A fee or a number of days alone leaves the rule itself as it is.
    const appointmentRule = rule ?? (fee || days ? now?.appointmentRule : undefined);
    if (!appointmentRule)
      return {
        question: `Should ${state} appoint before the sale, with the first sale, or not at all?`,
      };
    changes.push({
      type: 'SET_STATE_RULE',
      state,
      appointmentRule,
      filingDays: Number(days ?? now?.filingDays ?? 15),
      ...(fee
        ? /\brenew/i.test(text)
          ? { renewalFee: Number(fee) }
          : { appointmentFee: Number(fee) }
        : {}),
    });
  }
  return { changes };
};

const planTraining = (text: string): Part => {
  let match =
    text.match(
      /\b(stop requiring|no longer require|don[’']t require|drop|require)\s+(?:the\s+)?["“]?(.+?)["”]?\s+(?:course|training|certification)\b/i,
    ) ??
    text.match(
      /\b(must|ha(?:s|ve) to|should|needs? to|no longer needs? to|do(?:es)?n[’']t (?:need|have) to)\s+(?:take|complete|finish|do|pass|have)\s+(?:the\s+|an?\s+)?["“]?(.+?)["”]?\s+(?:course|training|certification)\b/i,
    );
  const gone =
    /\b(remove|end|drop)\s+(?:the\s+)?["“]?(.+?)["”]?\s+(?:course|training|certification)\b/i.exec(
      text,
    );
  match ??= gone;
  if (!match?.[1] || !match[2]) return null;
  const around = text.replace(match[2], '');
  const productLine = findLine(around) ?? findLine(text);
  if (!productLine) return { question: 'Which product line needs this training?' };
  const states = findStates(around);
  const required = !/^(stop|no longer|don|do|drop|remove|end)/i.test(match[1]);
  return {
    changes: (states.length > 0 ? states : [null]).map((state) => ({
      type: 'SET_TRAINING_RULE',
      productLine,
      state,
      course: `${(match[2] ?? '').charAt(0).toUpperCase()}${(match[2] ?? '').slice(1)}`,
      required,
    })),
  };
};

const PARAMETER_WORDS: readonly (readonly [RegExp, ParameterKey])[] = [
  [
    /\b(minimum|smallest|min)\s+pay|\b(pay|paying|payments?|paychecks?)\b.*\b(under|below|less than|smaller than|at least)\s+\$/i,
    'min_payment',
  ],
  [/\bbank\b.*\b(hold|days?)\b|\b(hold|days?)\b.*\bbank\b/i, 'bank_change_hold_days'],
  [/\b(errors and omissions|e&o)\b/i, 'eo_limit_min'],
  [/\b(ai|assistant)\b.*\b(correct|dispute|post)/i, 'auto_adjust_limit'],
  [/\bdisputes?\b.*\b(answer|respond|due|days?)|\banswer\b.*\bdisputes?\b/i, 'dispute_due_days'],
  [/\bunusual\b.*\bpay/i, 'unusual_payment_factor'],
  [/\bwithhold/i, 'withholding_pct'],
  [/\b(review|decide)\b.*\bapplications?\b|\bapplications?\b.*\breview/i, 'review_days'],
];

const parameterIn = (text: string): ParameterKey | undefined =>
  PARAMETER_WORDS.find(([pattern]) => pattern.test(text))?.[1];

const planParameter = (text: string, setup: Setup): Part => {
  if (/\bauto(?:matic(?:ally)?)?[- ]?approv/i.test(text))
    return {
      changes: [
        {
          type: 'SET_PARAMETER',
          key: 'auto_approve_clean_cases',
          value: !/\b(off|stop|no|never|don[’']t|disable)\b/i.test(text),
        },
      ],
    };
  const key = parameterIn(text);
  if (!key) return null;
  const amounts = withoutDates(text).replace(/\bw-?9s?\b/gi, '');
  const number =
    /\$\s?(\d[\d,]*(?:\.\d+)?)\s*(k|thousand|m|million)?\b/i.exec(amounts) ??
    /(?<![\w-])(\d[\d,]*(?:\.\d+)?)\s*(k|thousand|m|million)?\b/i.exec(amounts);
  if (!number?.[1]) return { question: `What should "${PARAMETERS[key].label}" be?` };
  return {
    changes: [{ type: 'SET_PARAMETER', key, value: amountOf(number[1], number[2]) }],
    // Silence here would let someone believe their date was kept.
    ...(findDate(text, setup.today)
      ? {
          note: `The start date was left out. "${PARAMETERS[key].label}" has no dates and applies once it is live, so put it live on that day.`,
        }
      : {}),
  };
};

const NAME_END =
  /\s*(?:[,.;"”]|$|\b(?:that|which|paying|pays|paid|for|with|on|from|in|running|worth)\b)/i;
/** The name someone gave a new thing: in quotes, or after "called". */
const findName = (text: string): string | null => {
  const quoted = /["“]([^"”]{2,60})["”]/.exec(text)?.[1];
  if (quoted) return quoted.trim();
  const after = /\b(?:called|named|call it|name it)\s+(.+)$/i.exec(text)?.[1];
  const name = after?.split(NAME_END)[0]?.trim();
  return name && name.length >= 2 ? name.slice(0, 60) : null;
};
const codeFrom = (name: string): string =>
  name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 20);

const levelsIn = (text: string, setup: Setup, all: readonly string[]): string[] => {
  if (
    /\b(all|every|each) (of the )?levels?\b|\b(everyone|everybody|all of them)\b|\bacross the board\b/i.test(
      text,
    )
  )
    return [...all];
  let rest = text;
  // Longest names first, so "general agency" is not also "agency".
  const named = [...all]
    .sort((a, b) => (setup.names[b] ?? b).length - (setup.names[a] ?? a).length)
    .filter((level) => {
      const name = setup.names[level] ?? level;
      const plural = name.replace(/y$/i, 'ies');
      const found = [name, plural, level].filter((words) => mentions(rest, words));
      for (const words of found)
        rest = rest.replace(new RegExp(`\\b${words.replaceAll('_', '[ _]')}s?\\b`, 'gi'), ' ');
      return found.length > 0;
    });
  // "Producers at the brokerage agency level" is about that level, not two of them.
  const people = named.filter((level) => /^producer$/i.test(setup.names[level] ?? ''));
  const others = named.filter((level) => !people.includes(level));
  const chosen =
    people.length > 0 && others.length > 0 && !/\bproducers? and\b|\band producers?\b/i.test(text)
      ? others
      : named;
  return all.filter((level) => chosen.includes(level)).length > 0 || all.length !== 1
    ? all.filter((level) => chosen.includes(level))
    : [...all];
};

const YEARS =
  /\b(?:the\s+)?(first.(?:policy.)?year|1st year|year one|after (?:the )?first year|(?:second|2nd) year (?:on\w*|and (?:later|after|beyond))|years?\s+\d{1,2}(?:\s*(?:-|to|through)\s*\d{1,2}|\s*(?:\+|on(?:ward)?s?\b|and (?:later|after|beyond|up)))?|renewals?|(?:there)?after(?:wards?)?\s*$|every year|all years|each year)\b/i;
const yearsOf = (words: string): readonly [number, number] => {
  if (/renewal|after|second|2nd/i.test(words) && !/^years?\s+\d/i.test(words)) return [2, 99];
  if (/first|1st|year one/i.test(words)) return [1, 1];
  const found = /years?\s+(\d{1,2})(?:\s*(?:-|to|through)\s*(\d{1,2}))?(.*)/i.exec(words);
  if (!found?.[1]) return [1, 99];
  return [Number(found[1]), found[2] ? Number(found[2]) : found[3]?.trim() ? 99 : Number(found[1])];
};
/** "60% first year and 5% on renewals" or "first year 60%, renewals 5%". */
const ratesIn = (text: string): { years: readonly [number, number]; value: number }[] =>
  text.split(/,|;|\band\b/i).flatMap((part) => {
    const value = /(\d+(?:\.\d+)?)\s*(?:%|percent)/i.exec(part)?.[1];
    const years = YEARS.exec(part)?.[1];
    return value ? [{ years: yearsOf(years ?? 'every year'), value: Number(value) }] : [];
  });

/** Rates for a plan that has none yet. */
const planFirstRates = (
  text: string,
  plan: { readonly code: string; readonly name: string },
  setup: Setup,
): Part => {
  const rates = ratesIn(text);
  if (rates.length === 0) return { question: `What should ${plan.name} pay, and in which years?` };
  const levels = levelsIn(text, setup, setup.levels);
  if (levels.length === 0)
    return {
      question: `Which levels should ${plan.name} pay: ${setup.levels.map((level) => setup.names[level] ?? level).join(', ')}, or all levels?`,
    };
  const state = findState(text);
  const effectiveFrom = findDate(text, setup.today) ?? firstOfNextMonth(setup.today);
  return {
    changes: levels.flatMap((level) =>
      rates.map(({ years: [yearFrom, yearTo], value }): DraftChange => ({
        type: 'SET_RATE',
        planCode: plan.code,
        productCode: null,
        state,
        level,
        yearFrom,
        yearTo,
        value,
        effectiveFrom,
      })),
    ),
  };
};

const planNewPlan = (text: string, setup: Setup): Part => {
  if (
    !/\b(new|create|add|set up|make)\b/i.test(text) ||
    !/\b(?:commission |pay )?plan\b/i.test(text)
  )
    return null;
  if (!/\b(?:new|a|another)\s+(?:\w+\s+){0,3}plan\b/i.test(text)) return null;
  const name = findName(text);
  if (!name) return { question: 'What should the new plan be called?' };
  const basis = /\bcollected\b|\bas (?:it is |it's )?paid\b/i.test(text)
    ? 'COLLECTED'
    : /\bwritten\b/i.test(text)
      ? 'WRITTEN'
      : null;
  const perMember = /\bper (member|life|employee)\b/i.test(text);
  const trail = /\btrail|account value\b/i.test(text);
  if (!basis && !perMember && !trail)
    return { question: `Should ${name} pay on written premium or on collected premium?` };
  const plan = { code: codeFrom(name), name };
  const create: DraftChange = {
    type: 'CREATE_PLAN',
    ...plan,
    method: perMember ? 'PEPM' : trail ? 'TRAIL' : 'PERCENT',
    basis: perMember ? 'LIVES' : trail ? 'ACCOUNT_VALUE' : (basis ?? 'COLLECTED'),
    bands: [],
  };
  if (ratesIn(text).length === 0) return { changes: [create] };
  const rates = planFirstRates(text, plan, setup);
  // The plan and its rates belong together, so a question about one holds back both.
  return rates?.changes ? { changes: [create, ...rates.changes] } : rates;
};

const findPeriod = (text: string, today: IsoDate): readonly [IsoDate, IsoDate] | null => {
  const dates = /\bfrom\s+(.+?)\s+(?:to|through|until)\s+(.+)/i.exec(text);
  const [start, end] = [findDate(dates?.[1] ?? '', today), findDate(dates?.[2] ?? '', today)];
  if (start && end) return [start, end];
  const year = Number(
    /\b(20\d{2})\b/.exec(text)?.[1] ??
      (/\bnext year\b/i.test(text) ? Number(today.slice(0, 4)) + 1 : 0),
  );
  if (!year) return null;
  const quarter =
    /\bQ([1-4])\b/i.exec(text)?.[1] ??
    [
      /\bfirst quarter\b/i,
      /\bsecond quarter\b/i,
      /\bthird quarter\b/i,
      /\bfourth quarter\b/i,
    ].reduce<string | undefined>(
      (found, pattern, index) => (pattern.test(text) ? String(index + 1) : found),
      undefined,
    );
  if (!quarter) return [`${year}-01-01`, `${year}-12-31`];
  const first = `${year}-${String(Number(quarter) * 3 - 2).padStart(2, '0')}-01`;
  return [first, addDays(addMonths(first, 3), -1)];
};

const STEP =
  /(\$)?\s?([\d,]+(?:\.\d+)?)\s*(k|thousand|%|percent)?(?:\s+(?:bonus|more|extra))?\s+(?:for|at|when|once|over|above|if|on)\b([^$\d]*)(\$)?\s?([\d,]+(?:\.\d+)?)\s*(k|thousand|m|million)?\s*(%|percent|policies|sales)?/gi;
type Gate = 'PERSISTENCY_13' | 'GROWTH' | 'PREMIUM' | 'POLICY_COUNT';

const planBonus = (text: string, setup: Setup): Part => {
  if (
    !/\b(bonus|incentive|contest)\b/i.test(text) ||
    !/\b(new|create|add|set up|start|launch|run|make)\b/i.test(text)
  )
    return null;
  const name = findName(text);
  if (!name) return { question: 'What should the bonus program be called?' };
  const period = findPeriod(text, setup.today);
  if (!period) return { question: `When does ${name} start and end?` };
  // Dates hold numbers too, so they are taken out before the amounts are read.
  const amounts = text
    .replace(name, '')
    .replace(
      /\bfrom\s+\w+ \d{1,2}(?:, \d{4})?\s+(?:to|through|until)\s+\w+ \d{1,2}(?:, \d{4})?/gi,
      '',
    )
    .replace(/\b20\d{2}(?:-\d{2}-\d{2})?\b/g, '');
  const levels = [...amounts.matchAll(STEP)].flatMap((found, index) => {
    const [, dollar, pay = '', payUnit = '', words = '', , goal = '', goalUnit = '', kind = ''] =
      found;
    const percent = /%|percent/i.test(payUnit);
    if (!percent && !dollar) return [];
    const measure: Gate = /polic|sales/i.test(`${words}${kind}`)
      ? 'POLICY_COUNT'
      : /persist|stay|kept|keep/i.test(words)
        ? 'PERSISTENCY_13'
        : /grow/i.test(words)
          ? 'GROWTH'
          : 'PREMIUM';
    return [
      {
        name: `Level ${index + 1}`,
        bonusPct: percent ? pay : '0',
        flatAmount: percent ? null : String(amountOf(pay, payUnit)),
        gates: [{ measure, atLeast: String(amountOf(goal, goalUnit)) }],
      },
    ];
  });
  if (levels.length === 0)
    return {
      question: `What must a producer reach for ${name}, and what does it pay? For example, 2% at $100,000 of premium.`,
    };
  const state = findState(text.replace(name, ''));
  return {
    changes: [
      {
        type: 'CREATE_INCENTIVE',
        name,
        productLine: findLine(text.replace(name, '')),
        periodStart: period[0],
        periodEnd: period[1],
        levels,
        paySchedule: /\bquarterly|every quarter\b/i.test(text)
          ? 'QUARTERLY'
          : /\bmonthly|every month\b/i.test(text)
            ? 'MONTHLY'
            : 'ONCE',
        finalAfterDays: 0,
        filters: { levels: [], states: state ? [state] : [], productCodes: [], npns: [] },
      },
    ],
  };
};

const planAssign = (text: string, setup: Setup): Part => {
  const found =
    /\b(?:put|pay|move|switch)\s+(.+?)\s+(?:on|onto|to|under)\s+(?:the\s+)?(.+?)(?:\s+plan)?(?=\s+(?:from|starting|for|as of|in|next)\b|[.,;]|$)/i.exec(
      text,
    ) ??
    /(?:^|,\s*)([A-Z][\w&'’. ]+?)\s+(?:should|will|must)\s+(?:be|go|get paid|be paid)\s+(?:on|onto|under)\s+(?:the\s+)?(.+?)(?:\s+plan)?(?=\s+(?:from|starting|for|as of|in|next)\b|[.,;]|$)/i.exec(
      text,
    );
  const plan =
    found?.[2] && !/%|\d/.test(`${found[1] ?? ''}${found[2]}`) ? planNamed(found[2], setup) : null;
  if (!found?.[1] || !plan) return null;
  const productLine = findLine(text.replace(found[0], '')) ?? findLine(plan.name);
  if (!productLine)
    return { question: `Which product line should ${plan.name} pay ${found[1]} for?` };
  return {
    changes: [
      {
        type: 'ASSIGN_PLAN',
        partyName: found[1].trim(),
        productLine,
        planCode: plan.code,
        effectiveFrom: findDate(text, setup.today) ?? firstOfNextMonth(setup.today),
      },
    ],
  };
};

const planAdvance = (text: string, setup: Setup): Part => {
  if (!/\b(advanc\w*|early|ahead|up.?front)\b/i.test(text)) return null;
  const product = setup.products.find(
    (item) => mentions(text, item.name) || mentions(text, item.code),
  );
  const months = /\b(\d{1,2})\s*months?\b/i.exec(text)?.[1];
  const never = /\b(never|no|stop|don[’']t|do not)\b/i.test(text);
  if (!product) return { question: 'Which product should this cover?' };
  if (!months && !never)
    return { question: `How many months of ${product.name} may be paid early?` };
  return {
    changes: [
      {
        type: 'SET_PRODUCT',
        productCode: product.code,
        name: product.name,
        advanceMonths: never ? 0 : Number(months),
      },
    ],
  };
};

const UP = /^(raise|increase|add|bump|lift|up|more|extra|additional|higher)/i;
/** "By 2 points", "2 points more" and "bump up 2 points" all move the rate that is there now. */
const moveBy = (text: string): number | null => {
  const found =
    /\b(raise|increase|add|bump|lift|up|lower|decrease|cut|reduce|drop|trim)\b(?!.*\bto\s+\d)[^\d]*?(\d+(?:\.\d+)?)\s*(?:%|percent|points?)?/i.exec(
      text,
    ) ??
    /\b(more|extra|additional)\s+(\d+(?:\.\d+)?)\s*points?\b/i.exec(text) ??
    /(?<by>\d+(?:\.\d+)?)\s*(?:%|percent|points?)\s*(?<way>more|extra|higher|less|lower)\b/i.exec(
      text,
    );
  if (!found) return null;
  const way = found.groups?.['way'] ?? found[1] ?? '';
  const by = Number(found.groups?.['by'] ?? found[2]);
  // "Raise ... 85%" without "by" or "points" is the new rate, not a step.
  if (!found.groups?.['way'] && !/\bby\b|\bpoints?\b/i.test(text)) return null;
  return UP.test(way) ? by : -by;
};
/** The new rate itself. In "from 80% to 85%" that is the second one. */
const rateIn = (text: string): number | null => {
  const after =
    /\b(?:to|at|of)\s+(\d+(?:\.\d+)?)\s*(?:%|percent)?(?!\s*(?:years?|months?|days?))/i.exec(
      text,
    )?.[1];
  const any = [...text.matchAll(/(\d+(?:\.\d+)?)\s*(?:%|percent)/gi)].at(-1)?.[1];
  // A plan that pays by the member, or a list of amounts, is often typed without a sign.
  const bare = /(?<![\w-])\$?\s?(\d+(?:\.\d+)?)(?!\s*(?:years?|months?|days?))/i.exec(
    text.replace(new RegExp(YEARS.source, 'gi'), ' '),
  )?.[1];
  const value = after ?? any ?? bare;
  return value === undefined ? null : Number(value);
};

interface Wanted {
  readonly levels: readonly string[];
  readonly years: readonly [number, number] | null;
  readonly by: number | null;
  readonly value: number | null;
  readonly direction: Direction | null;
}
/** One wish for each amount, so "80% first year and 6% on renewals" is two and nothing is lost. */
const wishesIn = (text: string, setup: Setup, levels: readonly string[]): Wanted[] => {
  const all = levelsIn(text, setup, levels);
  const wish = (part: string, from: Wanted | null): Wanted => {
    const own = levelsIn(part, setup, levels);
    const years = YEARS.exec(part)?.[1];
    return {
      levels: own.length > 0 && levels.length > 1 ? own : (from?.levels ?? all),
      years: years ? yearsOf(years) : (from?.years ?? null),
      by: moveBy(part),
      value: rateIn(part),
      direction: directionIn(part) ?? directionIn(text),
    };
  };
  const whole = { ...wish(text, null), levels: all };
  // Years said once, after the last amount, are meant for every amount.
  const said = [...text.matchAll(new RegExp(YEARS.source, 'gi'))];
  const shared = said.length === 1 ? whole.years : null;
  const parts = text
    .split(/[,;]|\band\b/i)
    .filter((part) => /\d/.test(part.replace(new RegExp(YEARS.source, 'gi'), ' ')));
  if (parts.length < 2) return [whole];
  const verb = /\b(raise|increase|add|bump|lift|lower|decrease|cut|reduce|drop|trim)\b/i.exec(
    text,
  )?.[1];
  // Each amount needs its own level or years. Without them the two amounts cannot be told apart.
  const own = parts.map((part) => {
    const distinct = levelsIn(part, setup, levels).length > 0 || YEARS.test(part);
    const words =
      verb && /\b(by|points?)\b/i.test(part) && !part.toLowerCase().includes(verb.toLowerCase())
        ? `${verb} ${part}`
        : part;
    return distinct ? wish(words, { ...whole, years: shared }) : null;
  });
  return own.every((item) => item !== null) ? own : [whole];
};

const planRate = (text: string, setup: Setup): Part => {
  let plans = plansNamed(text, setup);
  if (
    plans.length === 0 &&
    !/\b(rates?|commissions?|pay|paid|pays|percent|points?|raise|lower|increase|decrease|cut|bump)\b|%/i.test(
      text,
    )
  )
    return null;
  const products = setup.products.filter(
    (item) => mentions(text, item.name) || mentions(text, item.code),
  );
  const someone = setup.parties?.find((party) => mentions(text, party.name));
  if (someone)
    return {
      question: `Rates belong to a level, not to one producer. Which plan should ${someone.name} be on instead?`,
    };
  const line = products[0]?.productLine ?? findLine(text);
  const likely = setup.plans.filter((item) => line === null || findLine(item.name) === line);
  // With one plan for that line of business there is nothing to ask.
  if (plans.length === 0 && line !== null && likely.length === 1) plans = likely;
  const [plan] = plans;
  if (!plan || plans.length > 1) {
    return {
      question: `Which plan should change: ${(plans.length > 1 ? plans : likely.length > 0 ? likely : setup.plans).map((item) => item.name).join(', ')}?`,
    };
  }
  // Names and dates can hold words and numbers that look like levels, years or rates.
  const named = [plan.name, ...products.map((item) => item.name)].reduce(
    (words, name) => words.replace(new RegExp(name.replace(/[^A-Za-z0-9 ]/g, '.'), 'gi'), ' '),
    withoutDates(text),
  );
  const confirmed = named.includes(CONFIRMED);
  const corrected = /.*\bmake it (\d+(?:\.\d+)?)%/is.exec(named)?.[1];
  // A rate given as an answer takes the place of the one it corrects.
  const rest = corrected
    ? `${named
        .replaceAll(OTHER_RATE, ' ')
        .replace(/\bmake it\b/gi, ' ')
        .replace(
          /(?:\bfrom\s+\d+(?:\.\d+)?\s*%?\s+)?(?:\bto\s+)?\d+(?:\.\d+)?\s*(?:%|percent)/gi,
          ' ',
        )} to ${corrected}%`
    : named.replaceAll(CONFIRMED, ' ');
  const limit =
    /\b(under|over|above|below|ages?|aged|older than|younger than)\s+\$?\d+|\bface amounts?\b|\b(new|existing|top) producers\b/i.exec(
      rest,
    )?.[0];
  // Leaving the limit out would change pay for everyone.
  if (limit)
    return {
      question: `I cannot limit a rate to "${limit}". Set ages and amounts on the Rates page, or say who should get it by level, state or product.`,
    };
  const rows = setup.rates.filter((row) => row.planCode === plan.code && row.effectiveTo === null);
  if (rows.length === 0) return planFirstRates(text, plan, setup);
  const levels = [...new Set(rows.map((row) => row.level))];
  const wishes = wishesIn(rest, setup, levels);
  if (wishes.some((wish) => wish.levels.length === 0))
    return {
      question: `Which level should change: ${levels.map((level) => setup.names[level] ?? level).join(', ')}, or all levels?`,
    };
  if (
    (!corrected && rest.includes(OTHER_RATE)) ||
    wishes.some((wish) => wish.by === null && wish.value === null)
  )
    return { question: `What should the new rate be for ${plan.name}?` };
  // Every amount has to land somewhere, or pay would differ from what was typed.
  const amounts = [...rest.matchAll(/\d+(?:\.\d+)?\s*(?:%|percent)/gi)].map(([amount]) => amount);
  if (amounts.length > wishes.length && !/\bfrom\s+\d+(?:\.\d+)?\s*%?\s+to\b/i.test(rest))
    return {
      question: `You gave ${amounts.join(' and ')}. Say which years or level each one is for, such as "80% first year and 5% on renewals".`,
    };
  const share = /\bby\s+(\d+(?:\.\d+)?)\s*(?:%|percent)/i.exec(rest)?.[1];
  const ofTheRate = share !== undefined && /\bof the rate\b/i.test(rest);
  if (share && !ofTheRate && !/\bpoints?\b/i.test(rest)) {
    const after = (value: number): string => dec(80).plus(value).toString();
    const sign = wishes.some((wish) => (wish.by ?? 0) < 0) ? -1 : 1;
    return {
      question: `Do you mean ${share} points, so 80% becomes ${after(sign * Number(share))}%, or ${share}% of the rate, so 80% becomes ${after((sign * Number(share) * 80) / 100)}%?`,
    };
  }
  const states = findStates(rest);
  const effectiveFrom = findDate(text, setup.today) ?? firstOfNextMonth(setup.today);
  const worded: Worded[] = [];
  for (const wish of wishes)
    for (const level of wish.levels)
      for (const state of states.length > 0 ? states : [null])
        for (const productCode of products.length > 0
          ? products.map((item) => item.code)
          : [null]) {
          const [from] = wish.years ?? [null];
          const base = nearestRates(
            setup.rates,
            { planCode: plan.code, level, state, productCode },
            from,
          );
          const name = setup.names[level] ?? level;
          if (base.length > 1 && wish.by === null)
            return {
              question: `Which years should change for ${name}: the first year or renewals?`,
            };
          for (const row of base) {
            const value =
              wish.by === null
                ? (wish.value ?? 0)
                : dec(row.value)
                    .plus(ofTheRate ? dec(row.value).times(wish.by).div(100) : wish.by)
                    .toDecimalPlaces(4)
                    .toNumber();
            if (value < 0)
              return { question: `That would take ${name} below zero. What rate did you mean?` };
            const change = {
              type: 'SET_RATE' as const,
              planCode: plan.code,
              productCode,
              state,
              level,
              yearFrom: row.yearFrom,
              yearTo: row.yearTo,
              value,
              effectiveFrom,
            };
            // A step such as "by 2 points" always goes the way it says.
            worded.push({ change, direction: wish.by === null ? wish.direction : null });
          }
        }
  const places = worded.map(({ change }) =>
    [change.level, change.state, change.productCode, change.yearFrom].join(),
  );
  if (new Set(places).size < places.length)
    return {
      question: `You gave ${amounts.join(' and ')}. Say which level each one is for, such as "80% for producers and 90% for general agencies".`,
    };
  const doubt = confirmed ? null : againstTheWords(worded, setup);
  if (doubt) return { question: doubt };
  const changes = worded.map(({ change }) => change);
  return changes.length > 0
    ? { changes }
    : { question: `${plan.name} has no rate for that level and year. Which one did you mean?` };
};

const NEVER = [
  [
    /\b(delete|remove)\b.*\bplan\b/i,
    'The agent cannot delete a plan, because pay already made rests on it. End its assignments instead.',
  ],
  [
    /\b(release|send|pay out|pay)\b.*\b(payment|run|file)\b/i,
    'Releasing payments is always done by a person in Finance.',
  ],
  [
    /\bbank (account|details|number)\b(?!.*\b(hold|days)\b)/i,
    'Bank details are never changed by the agent.',
  ],
  [
    /\b(give|grant|make)\b.*\b(admin|access|role|permission)/i,
    'Access rights are never changed by the agent.',
  ],
  [
    /\b(turn off|disable|delete|clear)\b.*\b(audit|log|history)\b/i,
    'The audit history cannot be turned off or edited.',
  ],
] as const;

/** A short answer in the words the question needs: "85" to a rate is "to 85%". */
const asAnswer = (question: string, answer: string): string => {
  const direction = answerToDirection(question, answer);
  if (direction) return direction;
  const bare = /^\$?\s?\d[\d,.]*\s*%?$/.test(answer) ? answer.replace(/[%$\s]/g, '') : null;
  if (/be called/.test(question))
    return /called|named|["“]/i.test(answer) ? answer : `called ${answer}`;
  if (/How many months/.test(question) && bare) return `${bare} months`;
  if (/new rate/.test(question)) {
    const rate = bare ?? /(\d+(?:\.\d+)?)\s*(?:%|percent)/i.exec(answer)?.[1];
    if (rate) return `make it ${rate}%`;
  }
  if (/What rate|should .* pay, and/.test(question) && bare) return `to ${bare}%`;
  if (/first year or renewals/.test(question) && /^(the )?first$/i.test(answer))
    return 'first year';
  if (/^Do you mean/.test(question))
    return /\bpoints?\b|^(the )?first/i.test(answer) ? 'points' : 'of the rate';
  if (/Which level/.test(question) && /^(all|every|everyone|any|both)\b/i.test(answer))
    return 'all levels';
  return answer;
};

const EXCEPT = /\b(except|excluding|apart from|other than|but not)\b[^,;]*/i;

const planOne = (text: string, setup: Setup): Part => {
  if (EXCEPT.test(text))
    return { question: 'I cannot leave some out. Which ones should change? Name each of them.' };
  return (
    planMove(text, setup) ??
    planTraining(text) ??
    planStateRule(text, setup) ??
    planBonus(text, setup) ??
    planNewPlan(text, setup) ??
    planAssign(text, setup) ??
    planAdvance(text, setup) ??
    planParameter(text, setup) ??
    planRate(text, setup)
  );
};
const NOT_UNDERSTOOD = 'I could not match';

/** Splits one message into the changes it asks for. */
const requestsIn = (prompt: string): string[] =>
  inDigits(prompt)
    .split(/\n+|;\s*|\.\s+(?=[A-Z])|,?\s+(?:and then|then|and also|also)\s+/)
    .map((item) => item.trim())
    .filter((item) => item.length > 2);

/**
 * Plans without a language model. It covers the common requests and asks when unsure, so the agent
 * works in tests, offline and for carriers that do not allow an outside model.
 *
 * Answers go only to the part of the request that was asked about, never to the rest.
 */
export const planByRules = (
  prompt: string,
  setup: Setup,
  answers: readonly string[] = [],
): DraftPlan => {
  const changes: DraftChange[] = [];
  const questions: string[] = [];
  const refused: string[] = [];
  let known = setup;
  for (const request of requestsIn(prompt)) {
    const never = parameterIn(request)
      ? undefined
      : NEVER.find(([pattern]) => pattern.test(request));
    if (never) {
      refused.push(never[1]);
      continue;
    }
    let text = request;
    let part = planOne(text, known);
    let asked = part?.question ?? NOT_UNDERSTOOD;
    for (const answer of answers) {
      if (part?.changes) break;
      const next = `${text.replace(EXCEPT, '')}, ${asAnswer(asked, inDigits(answer))}`;
      const again = planOne(next, known);
      // The same question twice helps nobody. Say what is wrong with the answer instead.
      const stuck = !again?.changes && (again?.question ?? NOT_UNDERSTOOD) === asked;
      part = stuck
        ? {
            question: `I could not use "${answer}" to answer that. Say the whole change again in one sentence, or make it on its own page.`,
          }
        : again;
      // An answer that did not help leaves the question open for the next one.
      if (!stuck) {
        text = next;
        asked = part?.question ?? NOT_UNDERSTOOD;
      }
    }
    if (part?.changes) {
      changes.push(...part.changes);
      if (part.note) refused.push(part.note);
      // Later sentences can talk about a plan this one makes.
      for (const change of part.changes)
        if (change.type === 'CREATE_PLAN')
          known = { ...known, plans: [...known.plans, { code: change.code, name: change.name }] };
    } else
      questions.push(
        part?.question ??
          `${NOT_UNDERSTOOD} "${request}" to a setting. Can you say it another way?`,
      );
  }
  const title = prompt.trim().replace(/\s+/g, ' ');
  return {
    title: title.length > 70 ? `${title.slice(0, 67)}...` : title,
    changes,
    questions: [...new Set(questions)],
    refused: [...new Set(refused)],
  };
};

const ACTION =
  /\b(set|raise|increase|lower|decrease|cut|reduce|bump|change|move|put|pay|give|create|add|start|stop|launch|make|require|switch|need|needs|must|should|require[sd]?|no longer|from now on)\b/i;

/**
 * Whether a message typed after a question is a wish of its own. An answer is short, or speaks of
 * "it". A new wish names what to do, and never joins the one before (FIX-38).
 */
export const startsFresh = (text: string, setup: Setup): boolean => {
  const alone = planByRules(text, setup);
  if (alone.changes.length > 0 || alone.refused.length > 0) return true;
  if (/^\s*(yes|yeah|yep|no|nope|nah|ok|okay|sure|correct|right)\b/i.test(text)) return false;
  return (
    ACTION.test(text) && text.trim().split(/\s+/).length >= 5 && !/\b(it|that|them)\b/i.test(text)
  );
};
