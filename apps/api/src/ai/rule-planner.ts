import { type IsoDate, addDays, addMonths, isIsoDate } from '@pmc/domain';
import { PARAMETERS, type ParameterKey } from '../modules/parameters.js';
import type { DraftChange, DraftPlan } from './plan-schema.js';

export interface Setup {
  readonly today: IsoDate;
  readonly plans: readonly { readonly code: string; readonly name: string }[];
  readonly rates: readonly {
    readonly planCode: string;
    readonly level: string;
    readonly state: string | null;
    readonly yearFrom: number;
    readonly yearTo: number;
    readonly value: string;
    readonly effectiveTo: IsoDate | null;
  }[];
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

const STATES: Record<string, string> = {
  alabama: 'AL',
  alaska: 'AK',
  arizona: 'AZ',
  arkansas: 'AR',
  california: 'CA',
  colorado: 'CO',
  connecticut: 'CT',
  delaware: 'DE',
  florida: 'FL',
  georgia: 'GA',
  hawaii: 'HI',
  idaho: 'ID',
  illinois: 'IL',
  indiana: 'IN',
  iowa: 'IA',
  kansas: 'KS',
  kentucky: 'KY',
  louisiana: 'LA',
  maine: 'ME',
  maryland: 'MD',
  massachusetts: 'MA',
  michigan: 'MI',
  minnesota: 'MN',
  mississippi: 'MS',
  missouri: 'MO',
  montana: 'MT',
  nebraska: 'NE',
  nevada: 'NV',
  'new hampshire': 'NH',
  'new jersey': 'NJ',
  'new mexico': 'NM',
  'new york': 'NY',
  'north carolina': 'NC',
  'north dakota': 'ND',
  ohio: 'OH',
  oklahoma: 'OK',
  oregon: 'OR',
  pennsylvania: 'PA',
  'rhode island': 'RI',
  'south carolina': 'SC',
  'south dakota': 'SD',
  tennessee: 'TN',
  texas: 'TX',
  utah: 'UT',
  vermont: 'VT',
  virginia: 'VA',
  washington: 'WA',
  'west virginia': 'WV',
  wisconsin: 'WI',
  wyoming: 'WY',
};
const CODES = new Set(Object.values(STATES));
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const LINES = [
  [/\bannuit/i, 'ANNUITY'],
  [/\blife\b/i, 'LIFE'],
  [/\b(p&c|p and c|property|casualty|home|auto)\b/i, 'PC'],
  [/\bgroup\b/i, 'GROUP'],
] as const;

/** Finds a state by name anywhere, or by a capital code, so "in" and "or" are never states. */
export const findState = (text: string): string | null => {
  const lower = text.toLowerCase();
  const named = Object.keys(STATES)
    .sort((a, b) => b.length - a.length)
    .find((name) => new RegExp(`\\b${name}\\b`).test(lower));
  if (named) return STATES[named] ?? null;
  return (text.match(/\b[A-Z]{2}\b/g) ?? []).find((code) => CODES.has(code)) ?? null;
};

export const findLine = (text: string): 'PC' | 'LIFE' | 'ANNUITY' | 'GROUP' | null =>
  LINES.find(([pattern]) => pattern.test(text))?.[1] ?? null;

/** Understands 2027-03-01, 3/1/2027, March 1 (2027), today, and next month. */
export const findDate = (text: string, today: IsoDate): IsoDate | null => {
  const iso = text.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0];
  if (iso && isIsoDate(iso)) return iso;
  const pad = (value: number | string): string => String(value).padStart(2, '0');
  const slash = text.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/);
  if (slash) {
    const date = `${slash[3]}-${pad(slash[1] ?? '')}-${pad(slash[2] ?? '')}`;
    return isIsoDate(date) ? date : null;
  }
  const named = text.match(
    /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/i,
  );
  if (named) {
    const monthAndDay = `${pad(MONTHS.indexOf((named[1] ?? '').toLowerCase()) + 1)}-${pad(named[2] ?? '')}`;
    const thisYear = `${today.slice(0, 4)}-${monthAndDay}`;
    const date = named[3]
      ? `${named[3]}-${monthAndDay}`
      : thisYear >= today
        ? thisYear
        : `${Number(today.slice(0, 4)) + 1}-${monthAndDay}`;
    return isIsoDate(date) ? date : null;
  }
  if (/\btoday\b/i.test(text)) return today;
  if (/\bnext month\b/i.test(text)) return addMonths(`${today.slice(0, 7)}-01`, 1);
  return null;
};

const firstOfNextMonth = (today: IsoDate): IsoDate => addMonths(`${today.slice(0, 7)}-01`, 1);

type Part = { readonly changes?: DraftChange[]; readonly question?: string } | null;

const planMove = (text: string, setup: Setup): Part => {
  const match = text.match(
    /\bmove\s+(.+?)\s+(?:under|to|below|beneath)\s+(.+?)(?=\s+(?:from|starting|effective|on|for|as of)\b|[.,;]|$)/i,
  );
  if (!match?.[1] || !match[2]) return null;
  const target = match[2].toLowerCase().replace(/^the\s+|\s+plan$/g, '');
  if (setup.plans.some((plan) => plan.name.toLowerCase() === target)) return null;
  return {
    changes: [
      {
        type: 'MOVE_PRODUCER',
        partyName: match[1].trim(),
        uplineName: match[2].trim(),
        productLine: findLine(text.replace(match[0], '')),
        effectiveFrom: findDate(text, setup.today) ?? firstOfNextMonth(setup.today),
      },
    ],
  };
};

const planStateRule = (text: string, setup: Setup): Part => {
  if (!/\bappoint/i.test(text)) return null;
  const state = findState(text);
  if (!state) return { question: 'Which state should this appointment rule cover?' };
  const rule = /\b(no|not|without|don't)\b.*\b(need|require|appoint)/i.test(text)
    ? 'NONE'
    : /\bfirst (business|sale)|just.in.time|with the first\b/i.test(text)
      ? 'FIRST_BUSINESS'
      : /\bbefore\b/i.test(text)
        ? 'BEFORE_SALE'
        : null;
  const fee = /\bfee\b/i.test(text) ? text.match(/\$\s?(\d+(?:\.\d{1,2})?)/)?.[1] : undefined;
  const now = setup.stateRules.find((item) => item.state === state);
  const days = text.match(/\b(\d{1,2})\s*(?:-\s*)?days?\b/i)?.[1];
  // A fee or a number of days alone leaves the rule itself as it is.
  const appointmentRule = rule ?? (fee || days ? now?.appointmentRule : undefined);
  if (!appointmentRule) {
    return {
      question: `Should ${state} appoint before the sale, with the first sale, or not at all?`,
    };
  }
  return {
    changes: [
      {
        type: 'SET_STATE_RULE',
        state,
        appointmentRule,
        filingDays: Number(days ?? now?.filingDays ?? 15),
        ...(fee
          ? /\brenew/i.test(text)
            ? { renewalFee: Number(fee) }
            : { appointmentFee: Number(fee) }
          : {}),
      },
    ],
  };
};

const planTraining = (text: string): Part => {
  const match = text.match(
    /\b(stop requiring|no longer require|require)\s+(?:the\s+)?["“]?(.+?)["”]?\s+(?:course|training|certification)\b/i,
  );
  if (!match?.[1] || !match[2]) return null;
  const productLine = findLine(text.replace(match[2], '')) ?? findLine(text);
  if (!productLine) return { question: 'Which product line needs this training?' };
  return {
    changes: [
      {
        type: 'SET_TRAINING_RULE',
        productLine,
        state: findState(text.replace(match[2], '')),
        course: `${match[2].charAt(0).toUpperCase()}${match[2].slice(1)}`,
        required: /^require/i.test(match[1]),
      },
    ],
  };
};

const PARAMETER_WORDS: readonly (readonly [RegExp, ParameterKey])[] = [
  [/\b(minimum|smallest|min)\s+pay/i, 'min_payment'],
  [/\bbank\b.*\b(hold|days?)\b|\bhold\b.*\bbank\b/i, 'bank_change_hold_days'],
  [/\b(errors and omissions|e&o)\b/i, 'eo_limit_min'],
  [/\b(ai|assistant)\b.*\b(correct|dispute|post)/i, 'auto_adjust_limit'],
  [/\bdisputes?\b.*\b(answer|respond|due)/i, 'dispute_due_days'],
  [/\bunusual\b.*\bpay/i, 'unusual_payment_factor'],
];

const planParameter = (text: string): Part => {
  const key = PARAMETER_WORDS.find(([pattern]) => pattern.test(text))?.[1];
  if (!key) return null;
  const number = text.match(/\$?\s?(\d[\d,]*(?:\.\d+)?)\s*(k|thousand|m|million)?\b/i);
  if (!number?.[1]) return { question: `What should "${PARAMETERS[key].label}" be?` };
  const scale =
    { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6 }[(number[2] ?? '').toLowerCase()] ?? 1;
  return {
    changes: [{ type: 'SET_PARAMETER', key, value: Number(number[1].replaceAll(',', '')) * scale }],
  };
};

const NAME_END =
  /\s*(?:[,.;"”]|$|\b(?:that|which|paying|pays|paid|for|with|on|from|in|running|worth)\b)/i;
/** The name someone gave a new thing: in quotes, or after "called". */
const findName = (text: string): string | null => {
  const quoted = /["“]([^"”]{2,60})["”]/.exec(text)?.[1];
  if (quoted) return quoted.trim();
  const after = /\b(?:called|named)\s+(.+)$/i.exec(text)?.[1];
  const name = after?.split(NAME_END)[0]?.trim();
  return name && name.length >= 2 ? name.slice(0, 60) : null;
};
const codeFrom = (name: string): string =>
  name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 20);

const number = (digits: string, unit = ''): number =>
  Number(digits.replaceAll(',', '')) *
  ({ k: 1e3, thousand: 1e3, m: 1e6, million: 1e6 }[unit.toLowerCase()] ?? 1);

const mentions = (text: string, words: string): boolean =>
  new RegExp(`\\b${words.replace(/[^A-Za-z0-9 ]/g, '.').replaceAll('_', '[ _]')}\\b`, 'i').test(
    text,
  );
const levelsIn = (text: string, setup: Setup, all: readonly string[]): string[] => {
  if (/\b(all|every|each) levels?\b|\beveryone\b|\bacross the board\b/i.test(text)) return [...all];
  const named = all.filter(
    (level) => mentions(text, level) || mentions(text, setup.names[level] ?? level),
  );
  return named.length > 0 || all.length !== 1 ? named : [...all];
};

const YEARS =
  /\b(?:the\s+)?(first.year|years?\s+\d{1,2}(?:\s*(?:-|to|through)\s*\d{1,2}|\s*(?:\+|on(?:ward)?s?\b|and later))?|renewals?|every year|all years)\b/i;
const yearsOf = (words: string): readonly [number, number] => {
  const found = /years?\s+(\d{1,2})(?:\s*(?:-|to|through)\s*(\d{1,2}))?(.*)/i.exec(words);
  if (/first.year/i.test(words)) return [1, 1];
  if (/renewal/i.test(words)) return [2, 99];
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
        flatAmount: percent ? null : String(number(pay, payUnit)),
        gates: [{ measure, atLeast: String(number(goal, goalUnit)) }],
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
    /\b(?:put|pay|move|switch)\s+(.+?)\s+(?:on|onto|to)\s+(?:the\s+)?(.+?)(?:\s+plan)?(?=\s+(?:from|starting|for|as of)\b|[.,;]|$)/i.exec(
      text,
    );
  const wanted = found?.[2]?.toLowerCase();
  const plan = setup.plans.find((item) =>
    [item.name.toLowerCase(), item.code.toLowerCase().replaceAll('_', ' ')].includes(wanted ?? ''),
  );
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
  if (!/\b(advance|early|ahead)\b/i.test(text)) return null;
  const product = setup.products.find(
    (item) => mentions(text, item.name) || mentions(text, item.code),
  );
  const months = /\b(\d{1,2})\s*months?\b/i.exec(text)?.[1];
  const never = /\b(never|no|stop|don't|do not)\b/i.test(text);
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

const planRate = (text: string, setup: Setup): Part => {
  if (
    !/\b(rate|commission|pay|percent|points?|raise|lower|increase|decrease|cut)\b|%/i.test(text)
  ) {
    return null;
  }
  const flat = text.toLowerCase().replaceAll('_', ' ');
  const plans = setup.plans.filter(
    (plan) =>
      flat.includes(plan.code.toLowerCase().replaceAll('_', ' ')) ||
      flat.includes(plan.name.toLowerCase()),
  );
  const [plan] = plans;
  if (!plan || plans.length > 1) {
    return {
      question: `Which plan should change: ${setup.plans.map((item) => item.name).join(', ')}?`,
    };
  }
  const state = findState(text);
  const rows = setup.rates.filter((row) => row.planCode === plan.code && row.effectiveTo === null);
  if (rows.length === 0) return planFirstRates(text, plan, setup);
  const levels = [...new Set(rows.map((row) => row.level))];
  const chosen = levelsIn(text, setup, levels);
  if (chosen.length === 0) {
    return {
      question: `Which level should change: ${levels.map((level) => setup.names[level] ?? level).join(', ')}, or all levels?`,
    };
  }
  const yearMatch = text.match(/\byears?\s+(\d{1,2})(?:\s*(?:-|to|through)\s*(\d{1,2}))?/i);
  const renewal = /\brenewals?\b/i.test(text);
  const first = /\bfirst.year\b/i.test(text);
  const wantedYear = yearMatch?.[1] ? Number(yearMatch[1]) : renewal ? 2 : first ? 1 : null;
  const value = text.match(/\b(?:to|at|of)\s+(\d+(?:\.\d+)?)\s*(?:%|percent)?/i)?.[1];
  const change = text.match(
    /\b(raise|increase|add|lower|decrease|cut|reduce)\b.*?\bby\s+(\d+(?:\.\d+)?)\s*(?:%|percent|points?)?/i,
  );
  const effectiveFrom = findDate(text, setup.today) ?? firstOfNextMonth(setup.today);
  const changes: DraftChange[] = [];
  for (const level of chosen) {
    const own = rows.filter((row) => row.level === level);
    const matching = own.filter(
      (row) => wantedYear === null || (row.yearFrom <= wantedYear && wantedYear <= row.yearTo),
    );
    const scoped = matching.filter((row) => row.state === state);
    const base = scoped.length > 0 ? scoped : matching.filter((row) => row.state === null);
    if (base.length > 1 && !change) {
      return { question: `Which years should change for ${level}: the first year or renewals?` };
    }
    for (const row of base) {
      const signed = change?.[2]
        ? Number(row.value) +
          (/^(raise|increase|add)$/i.test(change[1] ?? '') ? 1 : -1) * Number(change[2])
        : null;
      const next = signed ?? (value ? Number(value) : null);
      if (next === null) return { question: `What should the new rate be for ${plan.name}?` };
      if (next < 0)
        return { question: `That would take ${level} below zero. What rate did you mean?` };
      changes.push({
        type: 'SET_RATE',
        planCode: plan.code,
        productCode: null,
        state,
        level,
        yearFrom: row.yearFrom,
        yearTo: row.yearTo,
        value: next,
        effectiveFrom,
      });
    }
  }
  return changes.length > 0
    ? { changes }
    : { question: `${plan.name} has no rate for that level and year. Which one did you mean?` };
};

const NEVER = [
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

/**
 * Plans without a language model. It covers the common requests and asks when unsure, so the agent
 * works in tests, offline and for carriers that do not allow an outside model.
 */
export const planByRules = (prompt: string, setup: Setup): DraftPlan => {
  const changes: DraftChange[] = [];
  const questions: string[] = [];
  const refused: string[] = [];
  let known = setup;
  const requests = prompt
    .split(/\n+|;\s*|\.\s+(?=[A-Z])|,?\s+(?:and then|then|and also|also)\s+/)
    .map((item) => item.trim())
    .filter((item) => item.length > 2);
  for (const text of requests) {
    const never = NEVER.find(([pattern]) => pattern.test(text));
    if (never) {
      refused.push(never[1]);
      continue;
    }
    const part =
      planMove(text, known) ??
      planTraining(text) ??
      planStateRule(text, known) ??
      planBonus(text, known) ??
      planNewPlan(text, known) ??
      planAssign(text, known) ??
      planAdvance(text, known) ??
      planParameter(text) ??
      planRate(text, known);
    if (part?.changes) {
      changes.push(...part.changes);
      // Later sentences can talk about a plan this one makes.
      for (const change of part.changes)
        if (change.type === 'CREATE_PLAN')
          known = { ...known, plans: [...known.plans, { code: change.code, name: change.name }] };
    } else
      questions.push(
        part?.question ?? `I could not match "${text}" to a setting. Can you say it another way?`,
      );
  }
  const title = prompt.trim().replace(/\s+/g, ' ');
  return {
    title: title.length > 70 ? `${title.slice(0, 67)}...` : title,
    changes,
    questions,
    refused,
  };
};
