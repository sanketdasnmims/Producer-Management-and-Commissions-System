import type { Decimal } from 'decimal.js';
import { type IsoDate, daysBetween, monthsBetween } from './dates.js';
import { type Numeric, ZERO, dec, percentOf, toCents } from './money.js';

const smaller = (a: Decimal, b: Decimal): Decimal => (a.lessThan(b) ? a : b);

/** CALC-8: commission earned on a policy repays that policy's advance before it is paid out. */
export const applyEarned = (
  balance: Numeric,
  earned: Numeric,
): { readonly repaid: Decimal; readonly payable: Decimal; readonly balance: Decimal } => {
  const owed = dec(balance);
  const repaid = smaller(owed, dec(earned));
  return { repaid, payable: dec(earned).minus(repaid), balance: owed.minus(repaid) };
};

/** CALC-9: take what is owed from other pay, up to the share the contract allows. */
export const recoverFromOther = (
  balance: Numeric,
  otherPay: Numeric,
  recoveryPct: Numeric,
  /** The most a person allowed for one run, when they set one. */
  mostPerRun: Numeric | null = null,
): Decimal => {
  const available = dec(otherPay);
  if (available.lessThanOrEqualTo(0)) return ZERO;
  const share = smaller(dec(balance), toCents(percentOf(available, recoveryPct)));
  return mostPerRun === null ? share : smaller(share, dec(mostPerRun));
};

export type EndReason =
  'FREE_LOOK' | 'RESCINDED' | 'LAPSED' | 'CANCELLED' | 'SURRENDERED' | 'DEATH' | 'CARRIER_ERROR';

export interface MonthBand {
  readonly throughMonth: number;
  readonly pct: string;
}

export type ChargebackRule =
  | { readonly kind: 'UNEARNED_PREMIUM' }
  | { readonly kind: 'MONTH_BANDS'; readonly bands: readonly MonthBand[] }
  /** As-earned products: nothing was paid ahead, so an ordinary lapse takes nothing back. */
  | { readonly kind: 'NONE' };

export interface ChargebackDecision {
  /** The share of what was paid to take back, 0 to 100. */
  readonly pct: Decimal;
  readonly reason: string;
}

/** CHB-1, CHB-2, CHB-6: how much of the commission already paid must come back. */
export const chargebackShare = (input: {
  readonly reason: EndReason;
  readonly rule: ChargebackRule;
  readonly effectiveOn: IsoDate;
  readonly termEndsOn: IsoDate;
  readonly endedOn: IsoDate;
}): ChargebackDecision => {
  if (input.reason === 'DEATH' || input.reason === 'CARRIER_ERROR') {
    return { pct: ZERO, reason: 'Waived for a death or a carrier error.' };
  }
  if (input.reason === 'FREE_LOOK' || input.reason === 'RESCINDED') {
    return { pct: dec(100), reason: 'The policy was returned, so all commission comes back.' };
  }
  switch (input.rule.kind) {
    case 'NONE':
      return { pct: ZERO, reason: 'Commission was paid only as premium was collected.' };
    case 'UNEARNED_PREMIUM': {
      const term = Math.max(1, daysBetween(input.effectiveOn, input.termEndsOn));
      const unearned = Math.min(term, Math.max(0, daysBetween(input.endedOn, input.termEndsOn)));
      return {
        pct: dec(unearned).dividedBy(term).times(100),
        reason: `${unearned} of ${term} days were unused.`,
      };
    }
    case 'MONTH_BANDS': {
      const month = monthsBetween(input.effectiveOn, input.endedOn) + 1;
      const band = input.rule.bands.find((candidate) => month <= candidate.throughMonth);
      return band
        ? {
            pct: dec(band.pct),
            reason: `The policy ended in month ${month}: ${band.pct}% comes back.`,
          }
        : { pct: ZERO, reason: `The policy ended in month ${month}, after the chargeback period.` };
    }
  }
};
