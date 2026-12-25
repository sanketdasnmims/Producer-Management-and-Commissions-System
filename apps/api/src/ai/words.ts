import { type IsoDate, addDays, addMonths, isIsoDate } from '@pmc/domain';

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

/** Every state named, so "Florida and Texas" is never read as Florida alone. */
export const findStates = (text: string): string[] => {
  let rest = text;
  const found: string[] = [];
  for (let state = findState(rest); state; state = findState(rest)) {
    found.push(state);
    const name = Object.keys(STATES).find((item) => STATES[item] === state) ?? state;
    rest = rest
      .replace(new RegExp(`\\b${name}\\b`, 'gi'), '')
      .replace(new RegExp(`\\b${state}\\b`, 'g'), '');
  }
  return found;
};

const pad = (value: number | string): string => String(value).padStart(2, '0');
const MONTH = String.raw`(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b\.?`;
const ORDINAL = String.raw`(\d{1,2})(?:st|nd|rd|th)?`;

/** Each way of writing a date, and what it means. The first that fits is used. */
const DATE_FORMS: readonly (readonly [
  RegExp,
  (found: RegExpExecArray, today: IsoDate) => string,
])[] = [
  [/\b\d{4}-\d{2}-\d{2}\b/, ([date]) => date],
  [
    /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/,
    ([, month = '', day = '', year]) => `${year}-${pad(month)}-${pad(day)}`,
  ],
  [
    new RegExp(`\\b${MONTH}\\s+(?:the\\s+)?${ORDINAL}(?:,?\\s+(\\d{4}))?\\b(?!\\d)`, 'i'),
    ([, month = '', day = '', year], today) => onDay(month, day, year, today),
  ],
  [
    new RegExp(
      `\\b(?:the\\s+)?${ORDINAL}\\s+(?:of\\s+)?${MONTH}(?!\\s+(?:be|pay|get|have|not|only|earn|now)\\b)(?:,?\\s+(\\d{4}))?`,
      'i',
    ),
    ([, day = '', month = '', year], today) => onDay(month, day, year, today),
  ],
  // "January 2027" and "from January" both mean the first of that month.
  [
    new RegExp(`\\b${MONTH}\\s+(\\d{4})\\b`, 'i'),
    ([, month = '', year], today) => onDay(month, '1', year, today),
  ],
  [
    new RegExp(
      `\\b(?:from|starting(?: in)?|beginning(?: in)?|effective|as of|since|in|start of|beginning of)\\s+${MONTH}(?=\\s|[,.;]|$)`,
      'i',
    ),
    ([, month = ''], today) => onDay(month, '1', undefined, today),
  ],
  [
    /\b(today|right now|from now|immediately|right away|straight away|at once)\b/i,
    (_, today) => today,
  ],
  [/\btomorrow\b/i, (_, today) => addDays(today, 1)],
  [/\bnext month\b/i, (_, today) => firstOfNextMonth(today)],
  [
    /\bnext quarter\b/i,
    (_, today) => {
      const quarter = Math.floor((Number(today.slice(5, 7)) - 1) / 3) * 3 + 1;
      return addMonths(`${today.slice(0, 4)}-${pad(quarter)}-01`, 3);
    },
  ],
  [/\b(next|the new|new) year\b/i, (_, today) => `${Number(today.slice(0, 4)) + 1}-01-01`],
  [
    /\b(?:from|starting(?: in)?|beginning(?: in)?|effective|as of|in|start of|beginning of|for)\s+(20\d{2})\b/i,
    ([, year]) => `${year}-01-01`,
  ],
];

/** A month and day without a year is the next one to come. */
const onDay = (month: string, day: string, year: string | undefined, today: IsoDate): string => {
  const monthAndDay = `${pad(MONTHS.indexOf(month.slice(0, 3).toLowerCase()) + 1)}-${pad(day)}`;
  if (year) return `${year}-${monthAndDay}`;
  const thisYear = `${today.slice(0, 4)}-${monthAndDay}`;
  return thisYear >= today ? thisYear : `${Number(today.slice(0, 4)) + 1}-${monthAndDay}`;
};

export const findDate = (text: string, today: IsoDate): IsoDate | null => {
  for (const [form, read] of DATE_FORMS) {
    const found = form.exec(text);
    if (!found) continue;
    const date = read(found, today);
    if (isIsoDate(date)) return date;
  }
  return null;
};

/** Dates hold numbers too, so they are taken out before an amount is read. */
export const withoutDates = (text: string): string =>
  DATE_FORMS.reduce((rest, [form]) => rest.replace(new RegExp(form.source, 'gi'), ' '), text);

export const firstOfNextMonth = (today: IsoDate): IsoDate =>
  addMonths(`${today.slice(0, 7)}-01`, 1);

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const TEENS =
  'ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');

/** "Eighty-five percent" and "half a point" as digits, so one reader is enough. */
export const inDigits = (text: string): string =>
  text
    .replace(/\ba week\b/gi, '7 days')
    .replace(/\b(?:two|2) weeks\b/gi, '14 days')
    .replace(/\bhalf a (?=point|percent)/gi, '0.5 ')
    .replace(/\b(?:a|one) (?=point\b)/gi, '1 ')
    .replace(
      new RegExp(
        `\\b(?:(${TENS.join('|')})(?:[- ](${ONES.slice(1).join('|')}))?|(${TEENS.join('|')})|(${ONES.join('|')}))(?=\\s+(?:percent|points?|months?|days?)\\b)`,
        'gi',
      ),
      (_, ten?: string, one?: string, teen?: string, single?: string) => {
        const at = (list: readonly string[], word?: string): number =>
          word ? list.indexOf(word.toLowerCase()) : -1;
        if (ten) return String((at(TENS, ten) + 2) * 10 + Math.max(0, at(ONES, one)));
        return String(teen ? at(TEENS, teen) + 10 : at(ONES, single));
      },
    )
    .replace(/(\d)\s*(?:pct|per cent)\b/gi, '$1%');
