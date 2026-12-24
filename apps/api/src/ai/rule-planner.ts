import { type IsoDate, addMonths, isIsoDate } from '@pmc/domain';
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

const planStateRule = (text: string): Part => {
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
  if (!rule) {
    return {
      question: `Should ${state} appoint before the sale, with the first sale, or not at all?`,
    };
  }
  const days = text.match(/\b(\d{1,2})\s*(?:-\s*)?days?\b/i)?.[1];
  return {
    changes: [
      { type: 'SET_STATE_RULE', state, appointmentRule: rule, filingDays: Number(days ?? 15) },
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
  [/\badjustments?\b.*\b(manager|approv|limit)/i, 'adjust_approval_limit'],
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
  const levels = [...new Set(rows.map((row) => row.level))];
  const everyone = /\b(all|every|each) levels?\b|\beveryone\b|\bacross the board\b/i.test(text);
  const named = levels.filter((level) => new RegExp(`\\b${level}\\b`, 'i').test(text));
  const chosen = everyone ? levels : named.length > 0 ? named : levels.length === 1 ? levels : [];
  if (chosen.length === 0) {
    return { question: `Which level should change: ${levels.join(', ')}, or all levels?` };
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
      planMove(text, setup) ??
      planTraining(text) ??
      planStateRule(text) ??
      planParameter(text) ??
      planRate(text, setup);
    if (part?.changes) changes.push(...part.changes);
    else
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
