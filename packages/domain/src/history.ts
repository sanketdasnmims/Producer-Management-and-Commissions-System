import { formatDate, isIsoDate } from './dates.js';
import { formatMoney } from './money.js';

/**
 * History is never rewritten, so entries keep the text of their day. These say the same thing in the
 * dates and dollars used everywhere else.
 */
export const spokenText = (text: string): string =>
  text
    .replace(/\b\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z?)?\b/g, (found) => {
      const day = found.slice(0, 10);
      return isIsoDate(day) ? formatDate(day) : found;
    })
    .replace(/(?<![$\d.,-])\d{4,}\.\d{2}\b(?!\s*%)/g, (found) => formatMoney(found))
    .replace(/^[a-z]/, (letter) => letter.toUpperCase());

const MONEY = /(amount|limit|premium|cap|fee|balance|guarantee|minimum|price)$/i;
const SHARE = /(pct|percent)$/i;
/** Links to other records say nothing to a reader. */
const HIDDEN = /(^id$|Id$|Ids$)/;

const nameOf = (key: string): string => {
  const words = key
    .replace(/(Pct|Percent)$/, '')
    .replace(/([A-Z])/g, ' $1')
    .toLowerCase()
    .replace(/\bnpn\b/, 'NPN')
    .trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

const valueOf = (key: string, value: unknown): string => {
  if (value === null || value === undefined || value === '') return 'nothing';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (Array.isArray(value))
    return value.length === 0
      ? 'none'
      : value.some((item) => typeof item === 'object')
        ? `${value.length} set`
        : value.map((item) => valueOf('', item)).join(', ');
  if (typeof value === 'object') return 'set';
  const text = String(value);
  if (/^-?\d+(\.\d+)?$/.test(text)) {
    if (SHARE.test(key)) return `${Number(text)}%`;
    return MONEY.test(key) ? formatMoney(text).replace(/\.00$/, '') : String(Number(text));
  }
  // A code such as FIRST_BUSINESS. Two letters are a state.
  if (/^[A-Z][A-Z_]{2,}$/.test(text)) return text.toLowerCase().replaceAll('_', ' ');
  return spokenText(text);
};

export interface ChangedValue {
  readonly name: string;
  readonly from: string;
  readonly to: string;
}
type Values = Readonly<Record<string, unknown>> | null;

/** What really changed. 1000000.00 and 1000000 are the same amount, so that is no change. */
export const changedValues = (before: Values, after: Values): ChangedValue[] =>
  before && after
    ? Object.keys(after)
        .filter((key) => key in before && !HIDDEN.test(key))
        .filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]))
        .map((key) => ({
          name: nameOf(key),
          from: valueOf(key, before[key]),
          to: valueOf(key, after[key]),
        }))
        .filter(({ from, to }) => from !== to || from === 'set')
        .map((item) =>
          item.from === 'set' && item.to === 'set' ? { ...item, to: 'changed' } : item,
        )
    : [];
