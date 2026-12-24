import type { Decimal } from 'decimal.js';
import { type Numeric, ZERO, dec, formatMoney, sum } from './money.js';

export interface PaymentInput {
  /** Carried from the last statement. Negative when the producer owes the carrier. */
  readonly openingBalance: Numeric;
  readonly activity: readonly Numeric[];
  readonly minimumPayment: Numeric;
  readonly holdReasons: readonly string[];
}

export interface PaymentOutcome {
  readonly net: Decimal;
  readonly paid: Decimal;
  readonly closingBalance: Decimal;
  readonly holdReason: string | null;
}

/** PAY-6, PAY-9, CHB-4: opening balance plus activity, less what is paid, is the closing balance. */
export const settle = (input: PaymentInput): PaymentOutcome => {
  const net = dec(input.openingBalance).plus(sum(input.activity));
  const carry = (reason: string): PaymentOutcome => ({
    net,
    paid: ZERO,
    closingBalance: net,
    holdReason: reason,
  });
  if (net.isNegative()) return carry(`${formatMoney(net.abs())} is owed and carries forward.`);
  if (net.isZero()) return { net, paid: ZERO, closingBalance: ZERO, holdReason: null };
  if (input.holdReasons.length > 0) return carry(input.holdReasons.join(' '));
  if (net.lessThan(input.minimumPayment)) {
    return carry(`Below the ${formatMoney(input.minimumPayment)} minimum, so it carries forward.`);
  }
  return { net, paid: net, closingBalance: ZERO, holdReason: null };
};
