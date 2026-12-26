import { dec } from '@pmc/domain';

/**
 * Claude writes in its own words, but a figure must come from somewhere. Everything a lookup returned
 * is kept here, and an answer that holds an amount, a date or a policy number that is not in it is
 * sent back.
 */
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?';
const FULL_DATE = new RegExp(`\\b${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, 'gi');
const SHORT_DATE = new RegExp(`\\b${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?!,?\\s*\\d{4})`, 'gi');
const MONTH_YEAR = new RegExp(`\\b${MONTH}\\s+(\\d{4})\\b`, 'gi');
const ISO_DATE = /\b(\d{4})-(\d{2})-(\d{2})\b/g;
const ISO_MONTH = /\b(\d{4})-(\d{2})\b(?!-\d)/g;
const POLICY = /\b[A-Z]{2,4}-\d{3,}\b/g;
const NUMBER = /(?<![\w.])\d[\d,]*(?:\.\d+)?/g;

interface Facts {
  readonly days: Set<string>;
  readonly months: Set<string>;
  readonly policies: Set<string>;
  readonly numbers: Set<string>;
}
const nothing = (): Facts => ({
  days: new Set(),
  months: new Set(),
  policies: new Set(),
  numbers: new Set(),
});
const two = (value: number): string => String(value).padStart(2, '0');
const monthOf = (name: string): string => two(MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1);
const plain = (text: string): string => dec(text.replaceAll(',', '')).toString();

/** Takes each kind of fact out of the text in turn, so a day in a date is not read as an amount. */
const factsIn = (source: string): Facts & { readonly shortDays: Set<string> } => {
  const found = { ...nothing(), shortDays: new Set<string>() };
  const take = (text: string, pattern: RegExp, keep: (...parts: string[]) => void): string =>
    text.replace(pattern, (...match: unknown[]) => {
      keep(...match.slice(0, 4).map(String));
      return ' ';
    });
  let text = source;
  text = take(text, POLICY, (number = '') => found.policies.add(number));
  text = take(text, ISO_DATE, (_, year, month, day) => found.days.add(`${year}-${month}-${day}`));
  text = take(text, ISO_MONTH, (_, year, month) => found.months.add(`${year}-${month}`));
  text = take(text, FULL_DATE, (_, month = '', day, year) =>
    found.days.add(`${year}-${monthOf(month)}-${two(Number(day))}`),
  );
  text = take(text, MONTH_YEAR, (_, month = '', year) =>
    found.months.add(`${year}-${monthOf(month)}`),
  );
  text = take(text, SHORT_DATE, (_, month = '', day) =>
    found.shortDays.add(`${monthOf(month)}-${two(Number(day))}`),
  );
  // "Q3" and the numbers of a list are not figures.
  text = text.replace(/^\s*\d{1,2}[.)]\s/gm, ' ');
  for (const [number] of text.matchAll(NUMBER)) found.numbers.add(plain(number));
  return found;
};

export class Evidence {
  private readonly known = nothing();
  private readonly words: string[] = [];

  add(value: unknown): void {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    this.words.push(text);
    const { days, months, policies, numbers, shortDays: _ } = factsIn(text);
    for (const day of days) {
      this.known.days.add(day);
      this.known.months.add(day.slice(0, 7));
      this.known.numbers.add(day.slice(0, 4));
    }
    for (const month of months) {
      this.known.months.add(month);
      this.known.numbers.add(month.slice(0, 4));
    }
    for (const policy of policies) this.known.policies.add(policy);
    for (const number of numbers) this.known.numbers.add(number);
  }

  /** True when these exact words were in a record, for a term shown word for word. */
  says(words: string): boolean {
    const written = JSON.stringify(words).slice(1, -1);
    return words.length > 0 && this.words.some((text) => text.includes(written));
  }

  holdsNumber(value: string): boolean {
    return this.known.numbers.has(dec(value).abs().toString());
  }

  /** What an answer says that no record does. Empty when every figure has a source. */
  missingFrom(answer: string): string[] {
    const said = factsIn(answer);
    const inDays = (short: string): boolean =>
      [...this.known.days].some((day) => day.endsWith(short));
    return [
      ...[...said.policies].filter((item) => !this.known.policies.has(item)),
      ...[...said.days].filter((item) => !this.known.days.has(item)),
      ...[...said.months].filter((item) => !this.known.months.has(item)),
      ...[...said.shortDays].filter((item) => !inDays(item)),
      ...[...said.numbers].filter((item) => item !== '0' && !this.known.numbers.has(item)),
    ];
  }
}
