import type { Decimal } from 'decimal.js';
import { ZERO, dec, formatMoney } from './money.js';

export interface ProfitProgram {
  readonly method: 'LOSS_RATIO' | 'PROFIT_SHARE';
  /** Less premium than this pays nothing, because a few claims would decide it. */
  readonly minimumPremium: string;
  /** For a loss ratio: the best band whose tests are met pays its percent of earned premium. */
  readonly bands: readonly {
    readonly lossRatioUpTo: string;
    /** Growth over the year before, in percent. Null asks for none. */
    readonly growthAtLeast: string | null;
    readonly pct: string;
  }[];
  /** For a share of profit: what the carrier keeps for its costs, and the share paid. */
  readonly expensePct: string;
  readonly sharePct: string;
  /** A loss this year is taken off next year's profit. */
  readonly carriesLoss: boolean;
  readonly mostPaid: string | null;
}

export interface ProfitResult {
  readonly earnedPremium: string;
  readonly priorPremium: string;
  readonly incurredLosses: string;
  readonly carriedLoss: string;
}

export interface ProfitOutcome {
  readonly amount: Decimal;
  readonly lossRatio: Decimal | null;
  readonly growth: Decimal | null;
  readonly carriedLoss: Decimal;
  readonly steps: readonly {
    readonly label: string;
    readonly detail: string;
    readonly value: string;
  }[];
}

const pct = (value: Decimal): string => `${value.toDecimalPlaces(2).toString()}%`;
const dollars = formatMoney;

/** FIX-27: contingent commission or a share of profit, with every step kept for the producer to read. */
export const profitPay = (program: ProfitProgram, result: ProfitResult): ProfitOutcome => {
  const earned = dec(result.earnedPremium);
  const losses = dec(result.incurredLosses);
  const prior = dec(result.priorPremium);
  const lossRatio = earned.isZero() ? null : losses.dividedBy(earned).times(100);
  const growth = prior.isZero() ? null : earned.minus(prior).dividedBy(prior).times(100);
  const steps = [
    { label: 'Earned premium', detail: 'For the period', value: dollars(earned) },
    { label: 'Losses', detail: 'Paid and reserved claims', value: dollars(losses) },
    {
      label: 'Loss ratio',
      detail: 'Losses divided by earned premium',
      value: lossRatio ? pct(lossRatio) : 'None',
    },
  ];
  const done = (amount: Decimal, carriedLoss: Decimal = ZERO): ProfitOutcome => ({
    amount,
    lossRatio,
    growth,
    carriedLoss,
    steps: [...steps, { label: 'Pays', detail: 'For this period', value: dollars(amount) }],
  });
  const capped = (amount: Decimal): Decimal => {
    const rounded = amount.toDecimalPlaces(2);
    if (program.mostPaid === null || rounded.lessThanOrEqualTo(program.mostPaid)) return rounded;
    steps.push({
      label: 'Limit',
      detail: 'The most this program pays',
      value: dollars(program.mostPaid),
    });
    return dec(program.mostPaid);
  };
  const small = earned.lessThan(program.minimumPremium);
  if (small)
    steps.push({
      label: 'Too little premium',
      detail: `At least ${dollars(program.minimumPremium)} is needed`,
      value: dollars(earned),
    });
  if (program.method === 'LOSS_RATIO') {
    if (small || !lossRatio) return done(ZERO);
    const band = program.bands
      .filter(
        (item) =>
          lossRatio.lessThanOrEqualTo(item.lossRatioUpTo) &&
          (item.growthAtLeast === null ||
            (growth !== null && growth.greaterThanOrEqualTo(item.growthAtLeast))),
      )
      .reduce<(typeof program.bands)[number] | null>(
        (best, item) => (best === null || dec(item.pct).greaterThan(best.pct) ? item : best),
        null,
      );
    steps.push({
      label: 'Growth',
      detail: 'Over the year before',
      value: growth ? pct(growth) : 'No earlier year',
    });
    steps.push({
      label: 'Band reached',
      detail: band
        ? `Loss ratio up to ${band.lossRatioUpTo}%${band.growthAtLeast === null ? '' : ` with ${band.growthAtLeast}% growth`}`
        : 'No band is met',
      value: band ? `${band.pct}%` : '0%',
    });
    return done(band ? capped(earned.times(band.pct).dividedBy(100)) : ZERO);
  }
  const expenses = earned.times(program.expensePct).dividedBy(100);
  const carried = dec(result.carriedLoss);
  const profit = earned.minus(expenses).minus(losses).minus(carried);
  steps.push({
    label: 'Carrier costs',
    detail: `${program.expensePct}% of premium`,
    value: dollars(expenses),
  });
  if (!carried.isZero())
    steps.push({
      label: 'Loss carried in',
      detail: 'From the period before',
      value: dollars(carried),
    });
  steps.push({ label: 'Profit', detail: 'What is left', value: dollars(profit) });
  if (profit.isNegative()) return done(ZERO, program.carriesLoss ? profit.abs() : ZERO);
  if (small) return done(ZERO);
  steps.push({ label: 'Your share', detail: 'Of the profit', value: `${program.sharePct}%` });
  return done(capped(profit.times(program.sharePct).dividedBy(100)));
};
