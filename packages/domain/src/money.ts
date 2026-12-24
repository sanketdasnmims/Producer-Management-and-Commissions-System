import { Decimal } from 'decimal.js';

/** Amounts and rates cross every boundary as strings, so no float ever touches them. */
export type Numeric = Decimal | string | number;

export const dec = (value: Numeric): Decimal => new Decimal(value);

export const ZERO = new Decimal(0);

/** Rounds half up to the cent. Call it once, at the end of a line (CAL-8). */
export const toCents = (value: Numeric): Decimal =>
  dec(value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

export const percentOf = (amount: Numeric, percent: Numeric): Decimal =>
  dec(amount).times(percent).dividedBy(100);

export const sum = (values: readonly Numeric[]): Decimal =>
  values.reduce<Decimal>((total, value) => total.plus(value), ZERO);

export const money = (value: Numeric): string => toCents(value).toFixed(2);

/** "$1,234.50", for explanations. */
export const formatMoney = (value: Numeric): string => {
  const cents = toCents(value);
  const [whole = '0', fraction = '00'] = cents.abs().toFixed(2).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${cents.isNegative() && !cents.isZero() ? '-' : ''}$${grouped}.${fraction}`;
};

/**
 * Splits an amount by percentage shares that total 100. Each share is rounded to the cent and
 * the largest share takes any cent left over, so the parts always add up to the whole.
 */
export const allocate = (amount: Numeric, shares: readonly Numeric[]): Decimal[] => {
  const parts = shares.map((share) => toCents(percentOf(amount, share)));
  const leftover = toCents(amount).minus(sum(parts));
  let largest = 0;
  shares.forEach((share, index) => {
    if (dec(share).greaterThan(shares[largest] ?? 0)) largest = index;
  });
  return parts.map((part, index) => (index === largest ? part.plus(leftover) : part));
};
