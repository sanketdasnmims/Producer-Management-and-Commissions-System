import type { Decimal } from 'decimal.js';
import { type Numeric, ZERO, dec, toCents } from './money.js';
import type { ProductLine } from './hierarchy.js';

/** MAIN is whichever account the producer uses now, so a new bank account needs no new split. */
export interface PayShare {
  readonly accountId: string;
  readonly pct: string;
}
/** Rules are read from the top. Each takes what fits it, and the rest goes on to the next one. */
export interface PayRule {
  readonly line: ProductLine | null;
  /** The most this rule takes from one payment. Null takes everything that fits. */
  readonly upTo: string | null;
  readonly shares: readonly PayShare[];
}

/** FIX-10: a split that could leave money without an account is never saved. */
export const payRuleProblems = (rules: readonly PayRule[]): string[] => {
  const problems: string[] = [];
  rules.forEach((rule, index) => {
    const where = `Rule ${index + 1}`;
    const total = rule.shares.reduce((sum, share) => sum.plus(share.pct), ZERO);
    if (!total.equals(100)) problems.push(`${where} adds up to ${total.toString()}%, not 100%.`);
    if (rule.shares.some((share) => dec(share.pct).lessThanOrEqualTo(0)))
      problems.push(`${where} has a share of 0% or less.`);
    if (new Set(rule.shares.map((share) => share.accountId)).size < rule.shares.length)
      problems.push(`${where} uses one account twice.`);
    if (rule.upTo !== null && dec(rule.upTo).lessThanOrEqualTo(0))
      problems.push(`${where} needs a limit above zero.`);
    if (index < rules.length - 1 && rule.line === null && rule.upTo === null)
      problems.push(`${where} takes everything, so the rules after it are never used.`);
  });
  const last = rules.at(-1);
  if (!last || last.line !== null || last.upTo !== null)
    problems.push('The last rule must take everything that is left.');
  return problems;
};

/** Shares out an amount to the cent. What rounding leaves goes to the last share. */
const shareOut = (amount: Decimal, weights: readonly Numeric[]): Decimal[] => {
  const whole = weights.reduce<Decimal>((sum, weight) => sum.plus(weight), ZERO);
  let soFar = ZERO;
  let given = ZERO;
  return weights.map((weight) => {
    soFar = soFar.plus(weight);
    const upToHere = toCents(amount.times(soFar).dividedBy(whole));
    const part = upToHere.minus(given);
    given = upToHere;
    return part;
  });
};

/**
 * Divides one payment. What was earned per product line decides how much of the payment belongs to
 * each line, because repayments and balances carried in are not tied to one.
 */
export const splitPayment = (
  paid: Numeric,
  earned: readonly { readonly line: ProductLine | null; readonly amount: Numeric }[],
  rules: readonly PayRule[],
): { readonly accountId: string; readonly amount: Decimal }[] => {
  const problems = payRuleProblems(rules);
  if (problems.length > 0) throw new Error(problems[0]);
  const plus = earned.filter((item) => dec(item.amount).greaterThan(0));
  const sources = plus.length > 0 ? plus : [{ line: null, amount: '1' }];
  const parts = shareOut(
    dec(paid),
    sources.map((item) => item.amount),
  );
  const left = sources.map((item, index) => ({ line: item.line, amount: parts[index] ?? ZERO }));
  const totals = new Map<string, Decimal>();
  for (const rule of rules) {
    let room = rule.upTo === null ? null : dec(rule.upTo);
    let taken = ZERO;
    for (const source of left) {
      if (rule.line !== null && source.line !== rule.line) continue;
      const take = room !== null && room.lessThan(source.amount) ? room : source.amount;
      source.amount = source.amount.minus(take);
      taken = taken.plus(take);
      if (room !== null) room = room.minus(take);
    }
    if (taken.isZero()) continue;
    shareOut(
      taken,
      rule.shares.map((share) => share.pct),
    ).forEach((amount, index) => {
      const id = rule.shares[index]?.accountId ?? '';
      totals.set(id, (totals.get(id) ?? ZERO).plus(amount));
    });
  }
  return [...totals]
    .filter(([, amount]) => !amount.isZero())
    .map(([accountId, amount]) => ({ accountId, amount }));
};
