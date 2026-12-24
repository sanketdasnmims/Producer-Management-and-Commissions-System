import type { Decimal } from 'decimal.js';
import { type IsoDate, type Period, formatDate, isActiveOn, policyYear } from './dates.js';
import { type HierarchyLink, type ProductLine, uplineChain } from './hierarchy.js';
import { type Numeric, ZERO, dec, formatMoney, money, percentOf, sum, toCents } from './money.js';

export type PlanMethod =
  /** A rate by policy year: flat, heaped, level, levelized, new and renewal, single premium. */
  | 'PERCENT'
  /** A fixed sum when the policy is issued. */
  | 'FLAT_AMOUNT'
  /** Each band of premium earns its own rate. Also graded group scales. */
  | 'MARGINAL_TIER'
  /** Reaching a band applies its rate to the whole amount. */
  | 'WHOLE_TIER'
  /** Dollars per covered employee per month. */
  | 'PEPM'
  /** A yearly rate on account value, paid monthly. */
  | 'TRAIL'
  /** One rate up to target premium, another above it. */
  | 'TARGET_EXCESS';

export type PlanBasis = 'WRITTEN' | 'COLLECTED' | 'LIVES' | 'ACCOUNT_VALUE';

export interface Band {
  /** Null marks the last band. */
  readonly upTo: string | null;
  readonly ratePct: string;
}

export interface CommissionPlan {
  readonly code: string;
  readonly name: string;
  readonly method: PlanMethod;
  readonly basis: PlanBasis;
  readonly bands: readonly Band[];
  readonly excessRatePct: string | null;
  /** HIE-10: which hierarchy earns overrides, the one at issue or the one today. */
  readonly renewalHierarchy: 'AT_ISSUE' | 'CURRENT';
}

export interface RateRow extends Period {
  readonly id: string;
  readonly planCode: string;
  readonly productCode: string | null;
  readonly state: string | null;
  readonly level: string;
  readonly yearFrom: number;
  readonly yearTo: number;
  /** Set when the rate is for some ages or face amounts only. */
  readonly ageFrom?: number | null;
  readonly ageTo?: number | null;
  readonly amountFrom?: string | null;
  readonly amountTo?: string | null;
  /** A percentage, or a dollar amount for flat and per-employee plans. */
  readonly value: string;
}

export interface ContractFact extends Period {
  readonly partyId: string;
  readonly level: string;
  readonly advanceMonths: number;
  /** What the level is called on screen. */
  readonly levelName?: string;
}

export interface SellerFact {
  readonly partyId: string;
  readonly planCode: string;
  readonly premiumPct: string;
  /** Reasons this seller was not eligible on the sale date. Empty means eligible. */
  readonly ineligibleBecause: readonly string[];
  /** Premium already credited this year, for tiers. */
  readonly yearToDatePremium: string;
  /** Set when the policy was moved to this seller. Their own contract and uplines count from then. */
  readonly sellerSince?: IsoDate | null;
  /** The most that may still be paid early, and which limit set it. Null means no limit. */
  readonly advanceRoom?: { readonly amount: string; readonly reason: string } | null;
}

export type PremiumEventKind = 'ISSUED' | 'COLLECTED' | 'ENROLLMENT' | 'ACCOUNT_VALUE';

export interface CommissionInput {
  readonly event: {
    readonly kind: PremiumEventKind;
    readonly amount: string;
    readonly date: IsoDate;
  };
  readonly policy: {
    readonly productCode: string;
    readonly productLine: ProductLine;
    readonly state: string;
    readonly saleDate: IsoDate;
    readonly effectiveOn: IsoDate;
    readonly monthlyPremium: string;
    readonly targetPremium: string | null;
    /** Null when the policy system did not say. */
    readonly insuredAge?: number | null;
    readonly faceAmount?: string | null;
    /** Months paid early for this product. Null follows the producer's contract. */
    readonly advanceMonths?: number | null;
  };
  readonly sellers: readonly SellerFact[];
  readonly plans: readonly CommissionPlan[];
  readonly rates: readonly RateRow[];
  readonly contracts: readonly ContractFact[];
  readonly links: readonly HierarchyLink[];
  /** Total percentage all parties together may earn, where the law or product sets one. */
  readonly limitPct: string | null;
}

export type LineKind = 'COMMISSION' | 'OVERRIDE' | 'ADVANCE';

export interface TraceStep {
  readonly label: string;
  readonly detail: string;
  readonly value: string;
}

export interface CalculatedLine {
  readonly partyId: string;
  readonly kind: LineKind;
  readonly amount: string;
  readonly basisAmount: string;
  readonly rate: string;
  readonly rateRowId: string | null;
  readonly planCode: string;
  readonly sellerId: string;
  /** Null when payable. Otherwise the plain-language reason the line waits. */
  readonly holdReason: string | null;
  readonly trace: readonly TraceStep[];
}

export type RateLookup =
  | { readonly found: true; readonly row: RateRow }
  | { readonly found: false; readonly reason: string };

/** RAT-3 and RAT-4: the most specific row wins; a tie or a gap is an error, never a guess. */
export const findRate = (
  rates: readonly RateRow[],
  key: {
    readonly planCode: string;
    readonly productCode: string;
    readonly state: string;
    readonly level: string;
    readonly year: number;
    readonly date: IsoDate;
    readonly age?: number | null;
    readonly faceAmount?: string | null;
  },
): RateLookup => {
  const describe = `${key.planCode}, ${key.level}, ${key.productCode}, ${key.state}, year ${key.year}`;
  const age = key.age ?? null;
  const face = key.faceAmount ?? null;
  const possible = rates.filter(
    (row) =>
      row.planCode === key.planCode &&
      row.level === key.level &&
      (row.productCode === null || row.productCode === key.productCode) &&
      (row.state === null || row.state === key.state) &&
      row.yearFrom <= key.year &&
      key.year <= row.yearTo &&
      isActiveOn(row, key.date),
  );
  const matches = possible
    .filter(
      (row) =>
        ((row.ageFrom ?? null) === null ||
          (age !== null && Number(row.ageFrom) <= age && age <= Number(row.ageTo))) &&
        ((row.amountFrom ?? null) === null ||
          (face !== null &&
            dec(row.amountFrom ?? 0).lessThanOrEqualTo(face) &&
            dec(face).lessThanOrEqualTo(row.amountTo ?? 0))),
    )
    .map((row) => ({
      row,
      specificity:
        (row.productCode === null ? 0 : 8) +
        (row.state === null ? 0 : 4) +
        ((row.ageFrom ?? null) === null ? 0 : 2) +
        ((row.amountFrom ?? null) === null ? 0 : 1),
    }))
    .sort((a, b) => b.specificity - a.specificity);
  const [best, second] = matches;
  if (!best) {
    const missing = [
      age === null && possible.some((row) => (row.ageFrom ?? null) !== null) ? 'age' : '',
      face === null && possible.some((row) => (row.amountFrom ?? null) !== null)
        ? 'face amount'
        : '',
    ].filter(Boolean);
    return {
      found: false,
      reason:
        missing.length > 0
          ? `The rate depends on the ${missing.join(' and ')}, which this policy does not have. Add it and calculate again.`
          : `No rate for ${describe}.`,
    };
  }
  if (second && second.specificity === best.specificity) {
    return { found: false, reason: `Two rates match ${describe}. Remove one.` };
  }
  return { found: true, row: best.row };
};

/** CALC-4 and CALC-6: each part of the amount earns the rate of the band it falls in. */
export const marginalTier = (
  bands: readonly Band[],
  amount: Numeric,
  alreadyCredited: Numeric = 0,
): Decimal => {
  const start = dec(alreadyCredited);
  const end = start.plus(amount);
  let floor = ZERO;
  let total = ZERO;
  for (const band of bands) {
    const ceiling = band.upTo === null ? end : dec(band.upTo);
    const from = start.greaterThan(floor) ? start : floor;
    const to = end.lessThan(ceiling) ? end : ceiling;
    if (to.greaterThan(from)) total = total.plus(percentOf(to.minus(from), band.ratePct));
    floor = ceiling;
  }
  return total;
};

/** CALC-5: the rate of the band reached applies to the whole amount. */
export const wholeTierRate = (bands: readonly Band[], total: Numeric): string => {
  const reached = bands.find(
    (band) => band.upTo === null || dec(total).lessThanOrEqualTo(band.upTo),
  );
  return reached?.ratePct ?? '0';
};

const EVENT_FOR_BASIS: Record<PlanBasis, PremiumEventKind> = {
  WRITTEN: 'ISSUED',
  COLLECTED: 'COLLECTED',
  LIVES: 'ENROLLMENT',
  ACCOUNT_VALUE: 'ACCOUNT_VALUE',
};

const step = (label: string, detail: string, value: string): TraceStep => ({
  label,
  detail,
  value,
});

interface Amount {
  readonly amount: Decimal;
  readonly rate: string;
  readonly steps: readonly TraceStep[];
}

/** What a share of an event is worth at one rate, for methods that use the rate table. */
const amountAtRate = (
  plan: CommissionPlan,
  rate: Numeric,
  basis: Decimal,
  targetPremium: string | null,
  sharePct: string,
): Decimal => {
  switch (plan.method) {
    case 'PERCENT':
      return percentOf(basis, rate);
    case 'FLAT_AMOUNT':
      return percentOf(rate, sharePct);
    case 'PEPM':
      return basis.times(rate);
    case 'TRAIL':
      return percentOf(basis, rate).dividedBy(12);
    case 'TARGET_EXCESS': {
      const target = targetPremium === null ? basis : percentOf(targetPremium, sharePct);
      const within = basis.lessThan(target) ? basis : target;
      return percentOf(within, rate).plus(percentOf(basis.minus(within), plan.excessRatePct ?? 0));
    }
    case 'MARGINAL_TIER':
    case 'WHOLE_TIER':
      return ZERO;
  }
};

/** Which rule set the rate, so nobody has to guess (FIX-12). */
const ruleText = (row: RateRow): string => {
  const parts = [
    row.productCode === null ? '' : `product ${row.productCode}`,
    row.state === null ? '' : row.state,
    (row.ageFrom ?? null) === null ? '' : `ages ${row.ageFrom} to ${row.ageTo}`,
    (row.amountFrom ?? null) === null
      ? ''
      : `face amount ${formatMoney(row.amountFrom ?? 0)} to ${formatMoney(row.amountTo ?? 0)}`,
  ].filter(Boolean);
  return parts.length > 0 ? `, for ${parts.join(', ')}` : '';
};

const rateText = (plan: CommissionPlan, rate: string): string =>
  plan.method === 'FLAT_AMOUNT' || plan.method === 'PEPM'
    ? formatMoney(rate)
    : `${dec(rate).toString()}%`;

const tierAmount = (plan: CommissionPlan, seller: SellerFact, basis: Decimal): Amount => {
  if (plan.method === 'MARGINAL_TIER') {
    const amount = marginalTier(plan.bands, basis, seller.yearToDatePremium);
    return {
      amount,
      rate: basis.isZero() ? '0' : amount.dividedBy(basis).times(100).toDecimalPlaces(4).toString(),
      steps: [
        step(
          'Tiers',
          `Starts from ${formatMoney(seller.yearToDatePremium)} already credited this year; each band earns its own rate`,
          money(amount),
        ),
      ],
    };
  }
  const total = dec(seller.yearToDatePremium).plus(basis);
  const rate = wholeTierRate(plan.bands, total);
  const amount = percentOf(basis, rate);
  return {
    amount,
    rate,
    steps: [step('Tier reached', `${formatMoney(total)} this year earns ${rate}%`, money(amount))],
  };
};

const activeContract = (
  contracts: readonly ContractFact[],
  partyId: string,
  date: IsoDate,
): ContractFact | undefined =>
  contracts.find((contract) => contract.partyId === partyId && isActiveOn(contract, date));

/**
 * Turns one premium event into commission lines for everyone who earns on it.
 *
 * This is the only place commission is calculated. Live runs, dispute replays, corrections and
 * change previews all call it, so they cannot disagree (CAL-5). It is pure: same input, same lines.
 */
export const calculateEvent = (input: CommissionInput): CalculatedLine[] => {
  const { event, policy } = input;
  const year = policyYear(policy.effectiveOn, event.date);
  const lines: CalculatedLine[] = [];
  let highestRates = ZERO;

  for (const seller of input.sellers) {
    const plan = input.plans.find((candidate) => candidate.code === seller.planCode);
    const soldOn = seller.sellerSince ?? policy.saleDate;
    const contract = activeContract(input.contracts, seller.partyId, soldOn);
    const isAdvanceEvent = event.kind === 'ISSUED' && plan?.basis === 'COLLECTED';
    if (plan && EVENT_FOR_BASIS[plan.basis] !== event.kind && !isAdvanceEvent) continue;

    const basis = percentOf(event.amount, seller.premiumPct);
    const basisLabel = event.kind === 'ENROLLMENT' ? 'Covered employees' : 'Premium';
    const basisText =
      event.kind === 'ENROLLMENT' ? dec(event.amount).toString() : formatMoney(event.amount);
    const shared = [
      step(basisLabel, `Policy year ${year}, ${formatDate(event.date)}`, basisText),
      step(
        'Share',
        `${dec(seller.premiumPct).toString()}% of the sale`,
        event.kind === 'ENROLLMENT' ? basis.toString() : formatMoney(basis),
      ),
    ];
    const held = seller.ineligibleBecause.length > 0 ? seller.ineligibleBecause.join(' ') : null;

    const push = (
      line: Omit<CalculatedLine, 'planCode' | 'sellerId' | 'basisAmount'> & { basis?: Decimal },
    ): void => {
      const { basis: lineBasis = basis, ...rest } = line;
      lines.push({
        ...rest,
        planCode: seller.planCode,
        sellerId: seller.partyId,
        basisAmount: money(lineBasis),
      });
    };
    const hold = (reason: string): void =>
      push({
        partyId: seller.partyId,
        kind: isAdvanceEvent ? 'ADVANCE' : 'COMMISSION',
        amount: '0.00',
        rate: '0',
        rateRowId: null,
        holdReason: reason,
        trace: [...shared, step('Held', reason, '$0.00')],
      });

    if (!plan) {
      hold(`Plan ${seller.planCode} does not exist.`);
      continue;
    }
    if (!contract) {
      hold('No contract was in force on the sale date.');
      continue;
    }

    if (plan.method === 'MARGINAL_TIER' || plan.method === 'WHOLE_TIER') {
      if (isAdvanceEvent) continue;
      const tier = tierAmount(plan, seller, basis);
      push({
        partyId: seller.partyId,
        kind: 'COMMISSION',
        amount: money(tier.amount),
        rate: tier.rate,
        rateRowId: null,
        holdReason: held,
        trace: [...shared, ...tier.steps, step('Commission', plan.name, formatMoney(tier.amount))],
      });
      continue;
    }

    const rateFor = (level: string, atYear: number): RateLookup =>
      findRate(input.rates, {
        planCode: plan.code,
        productCode: policy.productCode,
        state: policy.state,
        level,
        year: atYear,
        date: policy.saleDate,
        age: policy.insuredAge ?? null,
        faceAmount: policy.faceAmount ?? null,
      });
    const own = rateFor(contract.level, year);
    if (!own.found) {
      hold(own.reason);
      continue;
    }

    if (isAdvanceEvent) {
      // A product can shorten or stop paying early, but never gives it to someone whose contract has none.
      const months =
        contract.advanceMonths === 0 ? 0 : (policy.advanceMonths ?? contract.advanceMonths);
      if (months === 0) continue;
      const monthly = percentOf(policy.monthlyPremium, seller.premiumPct);
      const advancedPremium = monthly.times(months);
      const full = toCents(percentOf(advancedPremium, own.row.value));
      const room = seller.advanceRoom ?? null;
      const amount = room && full.greaterThan(room.amount) ? dec(room.amount) : full;
      // Reduced to nothing still leaves a line, so the producer sees why.
      if (full.lessThanOrEqualTo(0)) continue;
      push({
        partyId: seller.partyId,
        kind: 'ADVANCE',
        basis: advancedPremium,
        amount: money(amount),
        rate: own.row.value,
        rateRowId: own.row.id,
        holdReason: held,
        trace: [
          step(
            'Monthly premium',
            `${dec(seller.premiumPct).toString()}% share`,
            formatMoney(monthly),
          ),
          step('Advance', `${months} months paid early`, formatMoney(advancedPremium)),
          step(
            'Rate',
            `${plan.name}, ${contract.levelName ?? contract.level}, year 1${ruleText(own.row)}`,
            rateText(plan, own.row.value),
          ),
          ...(room && amount.lessThan(full)
            ? [step('Reduced', room.reason, formatMoney(amount.minus(full)))]
            : []),
          step('Advance paid', 'Owed back until it is earned', formatMoney(amount)),
        ],
      });
      continue;
    }

    const ownAmount = toCents(
      amountAtRate(plan, own.row.value, basis, policy.targetPremium, seller.premiumPct),
    );
    push({
      partyId: seller.partyId,
      kind: 'COMMISSION',
      amount: money(ownAmount),
      rate: own.row.value,
      rateRowId: own.row.id,
      holdReason: held,
      trace: [
        ...shared,
        step(
          'Rate',
          `${plan.name}, ${contract.levelName ?? contract.level}, year ${year}${ruleText(own.row)}`,
          rateText(plan, own.row.value),
        ),
        step('Commission', 'Share times rate', formatMoney(ownAmount)),
      ],
    });

    // Overrides: each upline earns the gap between its rate and the highest rate below it.
    const hierarchyDate = year === 1 || plan.renewalHierarchy === 'AT_ISSUE' ? soldOn : event.date;
    let below = dec(own.row.value);
    for (const uplineId of uplineChain(
      input.links,
      seller.partyId,
      'COMPENSATION',
      policy.productLine,
      hierarchyDate,
    )) {
      const uplineContract = activeContract(input.contracts, uplineId, hierarchyDate);
      // HIE-9: a level with no contract is passed over, so the next one up earns the wider gap.
      if (!uplineContract) continue;
      const upline = rateFor(uplineContract.level, year);
      if (!upline.found) continue;
      const spread = dec(upline.row.value).minus(below);
      if (spread.lessThanOrEqualTo(0)) continue;
      const amount = toCents(
        amountAtRate(plan, spread, basis, policy.targetPremium, seller.premiumPct),
      );
      push({
        partyId: uplineId,
        kind: 'OVERRIDE',
        amount: money(amount),
        rate: spread.toString(),
        rateRowId: upline.row.id,
        holdReason: held,
        trace: [
          ...shared,
          step(
            'Override rate',
            `${uplineContract.levelName ?? uplineContract.level} ${rateText(plan, upline.row.value)} less ${rateText(plan, below.toString())} below${ruleText(upline.row)}`,
            rateText(plan, spread.toString()),
          ),
          step('Override', 'Share times override rate', formatMoney(amount)),
        ],
      });
      below = dec(upline.row.value);
    }
    if (plan.method === 'PERCENT') {
      highestRates = highestRates.plus(percentOf(below, seller.premiumPct));
    }
  }

  if (input.limitPct !== null && highestRates.greaterThan(input.limitPct)) {
    const reason = `Total pay of ${highestRates.toString()}% is above the ${dec(input.limitPct).toString()}% limit for ${policy.state}.`;
    return lines.map((line) => ({ ...line, holdReason: line.holdReason ?? reason }));
  }
  return lines;
};

/** BR-5: shares must total exactly 100, to four decimal places. */
export const splitTotalsWhole = (shares: readonly Numeric[]): boolean =>
  sum(shares).toDecimalPlaces(4).equals(100);
