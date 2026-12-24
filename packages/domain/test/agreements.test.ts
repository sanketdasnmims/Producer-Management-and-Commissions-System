import { describe, expect, it } from 'vitest';
import {
  type AgreementFact,
  type ProfitProgram,
  agreementLines,
  profitPay,
  vestedPct,
} from '../src/index.js';

const draw = (more: Partial<AgreementFact> = {}): AgreementFact => ({
  id: 'd',
  kind: 'DRAW',
  perRun: '1000',
  balance: '0',
  recoverable: true,
  limit: null,
  ended: false,
  ...more,
});
const loan = (more: Partial<AgreementFact> = {}): AgreementFact => ({
  ...draw(),
  id: 'l',
  kind: 'LOAN',
  perRun: '200',
  balance: '500',
  ...more,
});
const lines = (agreements: AgreementFact[], activity: string) =>
  agreementLines(agreements, activity).map((line) => [line.kind, line.amount.toFixed(2)]);

describe('draws and loans (FIX-28)', () => {
  it.each([
    ['tops up a low payment', [draw()], '400', [['DRAW', '600.00']]],
    ['treats a payment below zero as nothing earned', [draw()], '-300', [['DRAW', '1000.00']]],
    [
      'is earned back only from pay above the guarantee',
      [draw({ balance: '900' })],
      '1400',
      [['DRAW_REPAID', '-400.00']],
    ],
    [
      'takes no more than is owed',
      [draw({ balance: '100' })],
      '5000',
      [['DRAW_REPAID', '-100.00']],
    ],
    [
      'stops at the most someone may owe',
      [draw({ balance: '700', limit: '1000' })],
      '0',
      [['DRAW', '300.00']],
    ],
    [
      'never asks for a draw back that is theirs to keep',
      [draw({ recoverable: false })],
      '400',
      [['TOP_UP', '600.00']],
    ],
    [
      'collects what is left after the last day',
      [draw({ ended: true, balance: '300' })],
      '500',
      [['DRAW_REPAID', '-300.00']],
    ],
    ['repays a loan by at most the agreed amount', [loan()], '900', [['LOAN_REPAID', '-200.00']]],
    [
      'repays only the last of a loan',
      [loan({ balance: '50' })],
      '900',
      [['LOAN_REPAID', '-50.00']],
    ],
    ['never takes a loan payment below zero', [loan()], '120', [['LOAN_REPAID', '-120.00']]],
    ['takes nothing when nothing is due', [loan()], '-5', []],
  ] as const)('%s', (_, agreements, activity, expected) => {
    expect(lines([...agreements], activity)).toEqual(expected);
  });
});

describe('vesting (FIX-28)', () => {
  const scale = [
    { years: 0, pct: 0 },
    { years: 5, pct: 50 },
    { years: 10, pct: 100 },
  ];
  it.each([
    [0, 0],
    [4, 0],
    [5, 50],
    [9, 50],
    [10, 100],
    [30, 100],
  ])('after %i years keeps %i%%', (years, pct) => expect(vestedPct(scale, years)).toBe(pct));
  it('keeps everything without a scale', () => expect(vestedPct(null, 0)).toBe(100));
});

describe('pay that depends on profit (FIX-27)', () => {
  const program: ProfitProgram = {
    method: 'LOSS_RATIO',
    minimumPremium: '100000',
    bands: [
      { lossRatioUpTo: '50', growthAtLeast: null, pct: '1' },
      { lossRatioUpTo: '40', growthAtLeast: '10', pct: '3' },
    ],
    expensePct: '30',
    sharePct: '20',
    carriesLoss: true,
    mostPaid: null,
  };
  const pay = (
    rules: Partial<ProfitProgram>,
    earnedPremium: string,
    incurredLosses: string,
    priorPremium = '0',
    carriedLoss = '0',
  ) => {
    const { amount, carriedLoss: left } = profitPay(
      { ...program, ...rules },
      { earnedPremium, incurredLosses, priorPremium, carriedLoss },
    );
    return [amount.toFixed(2), left.toFixed(2)];
  };
  it('pays the best band whose loss ratio and growth are both met', () => {
    expect(pay({}, '200000', '70000', '180000')).toEqual(['6000.00', '0.00']);
    expect(pay({}, '200000', '70000', '195000')).toEqual(['2000.00', '0.00']);
    expect(pay({}, '200000', '70000')).toEqual(['2000.00', '0.00']);
  });
  it('pays nothing above every band, or on too little premium', () => {
    expect(pay({}, '200000', '110000')).toEqual(['0.00', '0.00']);
    expect(pay({}, '90000', '0')).toEqual(['0.00', '0.00']);
  });
  it('shares profit after costs and an earlier loss, and carries a new one', () => {
    const share = { method: 'PROFIT_SHARE' as const };
    // 200,000 less 60,000 costs less 40,000 losses is 100,000. A fifth is 20,000.
    expect(pay(share, '200000', '40000')).toEqual(['20000.00', '0.00']);
    expect(pay(share, '200000', '40000', '0', '30000')).toEqual(['14000.00', '0.00']);
    expect(pay(share, '200000', '190000')).toEqual(['0.00', '50000.00']);
    expect(pay({ ...share, carriesLoss: false }, '200000', '190000')).toEqual(['0.00', '0.00']);
    expect(pay({ ...share, mostPaid: '5000' }, '200000', '40000')).toEqual(['5000.00', '0.00']);
  });
});
