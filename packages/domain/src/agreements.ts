import type { Decimal } from 'decimal.js';
import { ZERO, dec } from './money.js';

/** One step of a vesting scale: from this many whole years on, this share of renewals is kept. */
export interface VestingStep {
  readonly years: number;
  readonly pct: number;
}

/** The share kept after the contract ends. No scale means everything is kept. */
export const vestedPct = (scale: readonly VestingStep[] | null, yearsServed: number): number => {
  if (!scale || scale.length === 0) return 100;
  return scale
    .filter((step) => yearsServed >= step.years)
    .reduce((most, step) => Math.max(most, step.pct), 0);
};

export interface AgreementFact {
  readonly id: string;
  readonly kind: 'LOAN' | 'DRAW';
  /** For a loan, the most taken from each payment. For a draw, the guaranteed amount. */
  readonly perRun: string;
  /** What is owed on it now. */
  readonly balance: string;
  /** A draw that is not recoverable is never owed. */
  readonly recoverable: boolean;
  /** Null means no limit on what a draw may build up. */
  readonly limit: string | null;
  /** A draw past its last day tops nothing up, but what is owed is still repaid. */
  readonly ended: boolean;
}

export interface AgreementLine {
  readonly agreementId: string;
  readonly kind: 'LOAN_REPAID' | 'DRAW' | 'TOP_UP' | 'DRAW_REPAID';
  readonly amount: Decimal;
}

const least = (...values: Decimal[]): Decimal => values.reduce((a, b) => (a.lessThan(b) ? a : b));

/**
 * What a payment run adds or takes for loans and draws. Draws come first, because a guarantee is
 * about what someone lives on. Nothing is ever taken below zero.
 */
export const agreementLines = (
  agreements: readonly AgreementFact[],
  activity: string,
): AgreementLine[] => {
  let available = dec(activity);
  const lines: AgreementLine[] = [];
  const add = (agreementId: string, kind: AgreementLine['kind'], amount: Decimal): void => {
    if (amount.isZero()) return;
    lines.push({ agreementId, kind, amount });
    available = available.plus(amount);
  };
  for (const draw of agreements.filter((item) => item.kind === 'DRAW')) {
    const earned = available.greaterThan(ZERO) ? available : ZERO;
    const short = dec(draw.perRun).minus(earned);
    if (short.greaterThan(ZERO) && !draw.ended) {
      const room = draw.limit === null ? short : dec(draw.limit).minus(draw.balance);
      const amount = draw.recoverable ? least(short, room) : short;
      if (amount.greaterThan(ZERO)) add(draw.id, draw.recoverable ? 'DRAW' : 'TOP_UP', amount);
    } else if (dec(draw.balance).greaterThan(ZERO)) {
      // Only what is above the guarantee repays it. After the last day, all of it can.
      const over = draw.ended ? earned : earned.minus(draw.perRun);
      if (over.greaterThan(ZERO))
        add(draw.id, 'DRAW_REPAID', least(over, dec(draw.balance)).negated());
    }
  }
  for (const loan of agreements.filter((item) => item.kind === 'LOAN')) {
    if (!available.greaterThan(ZERO)) break;
    const amount = least(available, dec(loan.perRun), dec(loan.balance));
    if (amount.greaterThan(ZERO)) add(loan.id, 'LOAN_REPAID', amount.negated());
  }
  return lines;
};
