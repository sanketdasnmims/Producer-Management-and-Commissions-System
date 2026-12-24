import { describe, expect, it } from 'vitest';
import {
  type CommissionInput,
  type CommissionPlan,
  type ContractFact,
  type HierarchyLink,
  type RateRow,
  calculateEvent,
  findRate,
  marginalTier,
  splitTotalsWhole,
  wholeTierRate,
} from '../src/index.js';

const always = { effectiveFrom: '2020-01-01', effectiveTo: null };
const plan = (over: Partial<CommissionPlan> & { code: string }): CommissionPlan => ({
  name: over.code,
  method: 'PERCENT',
  basis: 'COLLECTED',
  bands: [],
  excessRatePct: null,
  renewalHierarchy: 'AT_ISSUE',
  ...over,
});
const rate = (
  planCode: string,
  level: string,
  value: string,
  over: Partial<RateRow> = {},
): RateRow => ({
  id: `${planCode}-${level}-${over.yearFrom ?? 1}-${over.state ?? 'ALL'}`,
  planCode,
  productCode: null,
  state: null,
  level,
  yearFrom: 1,
  yearTo: 99,
  value,
  ...always,
  ...over,
});
const contract = (partyId: string, level: string, advanceMonths = 0): ContractFact => ({
  partyId,
  level,
  advanceMonths,
  ...always,
});
const link = (
  lowerId: string,
  upperId: string,
  over: Partial<HierarchyLink> = {},
): HierarchyLink => ({
  id: `${lowerId}-${upperId}`,
  lowerId,
  upperId,
  kind: 'COMPENSATION',
  productLine: null,
  ...always,
  ...over,
});
const seller = (partyId: string, planCode: string, premiumPct: string) => ({
  partyId,
  planCode,
  premiumPct,
  ineligibleBecause: [] as string[],
  yearToDatePremium: '0',
});
const input = (over: Partial<CommissionInput> = {}): CommissionInput => ({
  event: { kind: 'COLLECTED', amount: '12000', date: '2026-01-15' },
  policy: {
    productCode: 'WL',
    productLine: 'LIFE',
    state: 'TX',
    saleDate: '2026-01-10',
    effectiveOn: '2026-01-15',
    monthlyPremium: '1000',
    targetPremium: null,
  },
  sellers: [seller('john', 'FLAT', '60'), seller('sam', 'HEAPED', '40')],
  plans: [plan({ code: 'FLAT' }), plan({ code: 'HEAPED' })],
  rates: [
    rate('FLAT', 'STREET', '20'),
    rate('HEAPED', 'STREET', '80', { yearFrom: 1, yearTo: 1 }),
    rate('HEAPED', 'STREET', '5', { yearFrom: 2, yearTo: 10 }),
  ],
  contracts: [contract('john', 'STREET'), contract('sam', 'STREET')],
  links: [],
  limitPct: null,
  ...over,
});
const amounts = (value: CommissionInput) =>
  calculateEvent(value).map((line) => [line.partyId, line.kind, line.amount]);

describe('different methods on one policy (CAL-2, E2E-5)', () => {
  it('pays John flat and Sam heaped in year 1', () => {
    expect(amounts(input())).toEqual([
      ['john', 'COMMISSION', '1440.00'],
      ['sam', 'COMMISSION', '3840.00'],
    ]);
  });

  it('uses each plan’s renewal rate in year 2', () => {
    const renewal = input({ event: { kind: 'COLLECTED', amount: '12000', date: '2027-01-15' } });
    expect(amounts(renewal)).toEqual([
      ['john', 'COMMISSION', '1440.00'],
      ['sam', 'COMMISSION', '240.00'],
    ]);
  });

  it('gives the same result every time (CAL-1)', () => {
    const first = JSON.stringify(calculateEvent(input()));
    for (let i = 0; i < 1000; i++) expect(JSON.stringify(calculateEvent(input()))).toBe(first);
  });
});

describe('overrides (HIE-8, E2E-6)', () => {
  const chain = input({
    event: { kind: 'COLLECTED', amount: '4800', date: '2026-01-15' },
    sellers: [seller('writer', 'HEAPED', '100')],
    rates: [
      rate('HEAPED', 'STREET', '80'),
      rate('HEAPED', 'GA', '95'),
      rate('HEAPED', 'BGA', '110'),
      rate('HEAPED', 'IMO', '120'),
    ],
    contracts: [
      contract('writer', 'STREET'),
      contract('ga', 'GA'),
      contract('bga', 'BGA'),
      contract('imo', 'IMO'),
    ],
    links: [link('writer', 'ga'), link('ga', 'bga'), link('bga', 'imo')],
  });

  it('pays each upline the gap above the rate below', () => {
    expect(amounts(chain)).toEqual([
      ['writer', 'COMMISSION', '3840.00'],
      ['ga', 'OVERRIDE', '720.00'],
      ['bga', 'OVERRIDE', '720.00'],
      ['imo', 'OVERRIDE', '480.00'],
    ]);
  });

  it('passes a level with no contract up to the next one (HIE-9)', () => {
    const vacant = { ...chain, contracts: chain.contracts.filter((c) => c.partyId !== 'bga') };
    expect(amounts(vacant)).toContainEqual(['imo', 'OVERRIDE', '1200.00']);
  });

  it('holds every line when total pay is above the legal limit (RAT-8)', () => {
    const lines = calculateEvent({ ...chain, limitPct: '99' });
    expect(lines.every((line) => line.holdReason?.includes('above the 99% limit'))).toBe(true);
  });

  it('pays the upline at issue for renewals unless the plan says current (HIE-10)', () => {
    const moved = {
      ...chain,
      event: { kind: 'COLLECTED' as const, amount: '4800', date: '2027-02-15' },
      contracts: [...chain.contracts, contract('newga', 'GA')],
      links: [
        link('writer', 'ga', { effectiveTo: '2026-06-30' }),
        link('writer', 'newga', { effectiveFrom: '2026-07-01' }),
      ],
    };
    expect(amounts(moved)).toContainEqual(['ga', 'OVERRIDE', '720.00']);
    const current = { ...moved, plans: [plan({ code: 'HEAPED', renewalHierarchy: 'CURRENT' })] };
    expect(amounts(current)).toContainEqual(['newga', 'OVERRIDE', '720.00']);
  });

  it('works at 15 levels (HIE-3)', () => {
    const ids = Array.from({ length: 15 }, (_, i) => `p${i}`);
    const deep = input({
      event: { kind: 'COLLECTED', amount: '1000', date: '2026-01-15' },
      sellers: [seller('p0', 'HEAPED', '100')],
      rates: ids.map((_, i) => rate('HEAPED', `L${i}`, String(50 + i))),
      contracts: ids.map((id, i) => contract(id, `L${i}`)),
      links: ids.slice(1).map((id, i) => link(`p${i}`, id)),
    });
    expect(calculateEvent(deep)).toHaveLength(15);
  });
});

describe('advances (ADV-1)', () => {
  const issued = input({
    event: { kind: 'ISSUED', amount: '2400', date: '2026-01-15' },
    policy: { ...input().policy, monthlyPremium: '200' },
    sellers: [seller('sam', 'HEAPED', '100')],
    contracts: [contract('sam', 'STREET', 9)],
  });

  it('pays 9 months at 80% on $200 a month', () => {
    expect(amounts(issued)).toEqual([['sam', 'ADVANCE', '1440.00']]);
  });

  it('pays nothing early without advance terms', () => {
    expect(amounts({ ...issued, contracts: [contract('sam', 'STREET')] })).toEqual([]);
  });
});

describe('other methods (section 8.4)', () => {
  const one = (method: CommissionPlan['method'], over: Partial<CommissionPlan>, value = '0') => ({
    sellers: [seller('a', 'X', '100')],
    plans: [plan({ code: 'X', method, ...over })],
    rates: [rate('X', 'STREET', value)],
    contracts: [contract('a', 'STREET')],
  });

  it('pays per employee per month (CALC-13)', () => {
    const value = input({
      event: { kind: 'ENROLLMENT', amount: '240', date: '2026-02-01' },
      ...one('PEPM', { basis: 'LIVES' }, '4.50'),
    });
    expect(amounts(value)).toEqual([['a', 'COMMISSION', '1080.00']]);
  });

  it('pays a graded group scale (CALC-12)', () => {
    const bands = [
      { upTo: '50000', ratePct: '5' },
      { upTo: '150000', ratePct: '3' },
      { upTo: null, ratePct: '1' },
    ];
    const value = input({
      event: { kind: 'COLLECTED', amount: '180000', date: '2026-02-01' },
      ...one('MARGINAL_TIER', { bands }),
    });
    expect(amounts(value)).toEqual([['a', 'COMMISSION', '5800.00']]);
  });

  it('pays a trail, a flat amount, and target with excess', () => {
    const trail = input({
      event: { kind: 'ACCOUNT_VALUE', amount: '100000', date: '2026-02-01' },
      ...one('TRAIL', { basis: 'ACCOUNT_VALUE' }, '0.6'),
    });
    expect(amounts(trail)).toEqual([['a', 'COMMISSION', '50.00']]);
    const flat = input({
      event: { kind: 'ISSUED', amount: '900', date: '2026-02-01' },
      ...one('FLAT_AMOUNT', { basis: 'WRITTEN' }, '75'),
    });
    expect(amounts(flat)).toEqual([['a', 'COMMISSION', '75.00']]);
    const target = input({
      event: { kind: 'COLLECTED', amount: '5000', date: '2026-02-01' },
      ...one('TARGET_EXCESS', { excessRatePct: '3' }, '90'),
    });
    const withTarget = { ...target, policy: { ...target.policy, targetPremium: '4000' } };
    expect(amounts(withTarget)).toEqual([['a', 'COMMISSION', '3630.00']]);
  });
});

describe('tiers', () => {
  const bands = [
    { upTo: '100000', ratePct: '10' },
    { upTo: '250000', ratePct: '12' },
    { upTo: null, ratePct: '15' },
  ];
  it('pays each band its own rate (CALC-4)', () =>
    expect(marginalTier(bands, 300000).toFixed(2)).toBe('35500.00'));
  it('splits a sale that crosses a tier (CALC-6)', () =>
    expect(marginalTier(bands, 30000, 90000).toFixed(2)).toBe('3400.00'));
  it('applies the reached rate to everything (CALC-5)', () =>
    expect(wholeTierRate(bands, 300000)).toBe('15'));
});

describe('rate lookup (RAT-3, RAT-4)', () => {
  const key = {
    planCode: 'FLAT',
    productCode: 'WL',
    state: 'TX',
    level: 'STREET',
    year: 1,
    date: '2026-01-01',
  };
  it('prefers the more specific row', () => {
    const found = findRate(
      [rate('FLAT', 'STREET', '20'), rate('FLAT', 'STREET', '22', { state: 'TX' })],
      key,
    );
    expect(found.found && found.row.value).toBe('22');
  });
  it('refuses a tie', () => {
    const tie = [rate('FLAT', 'STREET', '20'), rate('FLAT', 'STREET', '21', { id: 'other' })];
    expect(findRate(tie, key)).toMatchObject({ found: false });
  });
  it('holds the line and names what is missing', () => {
    const [line] = calculateEvent(input({ rates: [], sellers: [seller('john', 'FLAT', '100')] }));
    expect(line).toMatchObject({ amount: '0.00' });
    expect(line?.holdReason).toBe('No rate for FLAT, STREET, WL, TX, year 1.');
  });
});

describe('holds and splits', () => {
  it('calculates but holds a line when the seller was not eligible (TXN-8)', () => {
    const value = input({
      sellers: [{ ...seller('john', 'FLAT', '100'), ineligibleBecause: ['No license in TX.'] }],
    });
    expect(calculateEvent(value)[0]).toMatchObject({
      amount: '2400.00',
      holdReason: 'No license in TX.',
    });
  });
  it('accepts shares only when they total exactly 100 (SPL-2)', () => {
    expect(splitTotalsWhole(['60', '40'])).toBe(true);
    expect(splitTotalsWhole(['60', '39.9999'])).toBe(false);
  });
});
