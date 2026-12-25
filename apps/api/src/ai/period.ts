import { type IsoDate, addDays, addMonths, isIsoDate } from '@pmc/domain';

/** A stretch of time someone named, so an answer can keep to it (FIX-51). */
export interface Period {
  readonly from: IsoDate;
  readonly to: IsoDate;
  /** To follow "in" or "for": "November 2026", "2026 so far". */
  readonly label: string;
}

const MONTHS =
  'January February March April May June July August September October November December'.split(
    ' ',
  );
const NAMED = `(${MONTHS.join('|')})`;
const pad = (value: number): string => String(value).padStart(2, '0');

const monthOf = (day: IsoDate): Period => {
  const from = `${day.slice(0, 7)}-01`;
  return {
    from,
    to: addDays(addMonths(from, 1), -1),
    label: `${MONTHS[Number(day.slice(5, 7)) - 1] ?? ''} ${day.slice(0, 4)}`,
  };
};
const quarterOf = (day: IsoDate): Period => {
  const from = `${day.slice(0, 4)}-${pad(Math.floor((Number(day.slice(5, 7)) - 1) / 3) * 3 + 1)}-01`;
  const last = addMonths(from, 2);
  return {
    from,
    to: monthOf(last).to,
    label: `${monthOf(from).label.split(' ')[0] ?? ''} to ${monthOf(last).label}`,
  };
};
const yearOf = (year: string | number): Period => ({
  from: `${year}-01-01`,
  to: `${year}-12-31`,
  label: String(year),
});

const FORMS: readonly (readonly [
  RegExp,
  (found: RegExpExecArray, today: IsoDate) => Period | null,
])[] = [
  [
    /\b(?:this year|so far|year to date|ytd)\b/i,
    (_, today) => ({
      from: `${today.slice(0, 4)}-01-01`,
      to: today,
      label: `${today.slice(0, 4)} so far`,
    }),
  ],
  [/\b(?:last|previous|past) year\b/i, (_, today) => yearOf(Number(today.slice(0, 4)) - 1)],
  [/\bthis quarter\b/i, (_, today) => quarterOf(today)],
  [
    /\b(?:last|previous|past) quarter\b/i,
    (_, today) => quarterOf(addDays(quarterOf(today).from, -1)),
  ],
  [/\bthis month\b/i, (_, today) => monthOf(today)],
  [
    /\b(?:last|previous|past) month\b/i,
    (_, today) => monthOf(addDays(`${today.slice(0, 7)}-01`, -1)),
  ],
  [
    new RegExp(`\\b(?:in|during|for|of|last) ${NAMED}(?:,? (20\\d{2}))?\\b`, 'i'),
    ([, name = '', year], today) => {
      const month = MONTHS.findIndex((item) => item.toLowerCase() === name.toLowerCase()) + 1;
      const key = `${today.slice(0, 4)}-${pad(month)}-01`;
      // A month without a year is the last one there was.
      return monthOf(year ? `${year}-${pad(month)}-01` : key > today ? addMonths(key, -12) : key);
    },
  ],
  [/\b(?:in|during|for|of) (20\d{2})\b/i, ([, year = '']) => yearOf(year)],
];

/** Any words about a past or chosen time, also those no form above can turn into dates. */
const ANY = new RegExp(
  [
    String.raw`\b(?:last|previous|past|prior|this|each|every) (?:year|quarter|month|week|weekend|summer|fall|autumn|winter|spring|season)s?\b`,
    String.raw`\b(?:last|past|previous) (?:\d+|two|three|four|five|six|few|several|couple)\b`,
    String.raw`\b(?:so far|year to date|ytd|yesterday|today|ago|since|between|recently|lately)\b`,
    String.raw`\b(?:in|during|for|of|last|before|after|until|by) ${NAMED}\b`,
    String.raw`\b(?:in|during|for|of|before|after|until|by) (?:early |late )?20\d{2}\b`,
    String.raw`\b(?:before|after) (?:last|this) `,
  ].join('|'),
  'gi',
);

export const namesPeriod = (text: string): boolean => (text.match(ANY)?.length ?? 0) > 0;

/** The one period in a question. Null when there is none, more than one, or none it can work out. */
export const periodIn = (text: string, today: IsoDate): Period | null => {
  if ((text.match(ANY)?.length ?? 0) > 1) return null;
  // "In March and April" is two months, and one of them is not the answer.
  if (
    new RegExp(`\\b${NAMED}\\b.*\\b(?:and|or|to|through|until)\\b.*\\b${NAMED}\\b`, 'i').test(text)
  )
    return null;
  for (const [form, read] of FORMS) {
    const found = form.exec(text);
    if (!found) continue;
    const period = read(found, today);
    return period && isIsoDate(period.from) && isIsoDate(period.to) ? period : null;
  }
  return null;
};
