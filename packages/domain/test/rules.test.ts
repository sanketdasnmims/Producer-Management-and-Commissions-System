import { describe, expect, it } from 'vitest';
import {
  type EligibilityInput,
  type HierarchyLink,
  addMonths,
  allocate,
  appointmentDecision,
  applyEarned,
  chargebackShare,
  checkEligibility,
  dec,
  downline,
  evaluateProgram,
  findLinkProblems,
  growth,
  isWarningDay,
  monthsBetween,
  percentOf,
  persistency,
  policyYear,
  recoverFromOther,
  payRuleProblems,
  settle,
  splitPayment,
  toCents,
  uplineChain,
} from '../src/index.js';

const ready: EligibilityInput = {
  state: 'TX',
  date: '2026-06-01',
  lineOfAuthority: 'LIFE',
  licenses: [
    {
      state: 'TX',
      lineOfAuthority: 'LIFE',
      status: 'ACTIVE',
      effectiveFrom: '2024-01-01',
      expiresOn: '2027-01-01',
    },
  ],
  appointments: [
    { state: 'TX', lineOfAuthority: 'LIFE', status: 'ACTIVE', effectiveFrom: '2026-01-01' },
  ],
  training: [{ course: 'Best interest', completedOn: '2026-05-31', verified: true }],
  requiredCourses: ['Best interest'],
  background: 'CLEAR',
  sanctions: 'CLEAR',
  insuranceLimit: '1000000',
  insuranceExpiresOn: '2027-01-01',
  minimumInsurance: '1000000',
  appointmentRule: 'BEFORE_SALE',
  hasContract: true,
  authority: 'APPROVED',
  insuranceUnderReview: false,
};
const failed = (over: Partial<EligibilityInput>) =>
  checkEligibility({ ...ready, ...over })
    .requirements.filter((requirement) => !requirement.met)
    .map((requirement) => requirement.code);

describe('eligibility (BR-1)', () => {
  it('clears a producer who meets everything', () =>
    expect(checkEligibility(ready).cleared).toBe(true));
  it.each<[string, Partial<EligibilityInput>, string[]]>([
    ['another state', { state: 'OH' }, ['LICENSE', 'APPOINTMENT']],
    ['the wrong line of authority', { lineOfAuthority: 'VARIABLE' }, ['LICENSE', 'APPOINTMENT']],
    ['a license that ended yesterday', { date: '2027-01-02' }, ['LICENSE', 'INSURANCE']],
    ['cover one dollar short', { insuranceLimit: '999999' }, ['INSURANCE']],
    ['training finished a day late', { date: '2026-05-30' }, ['TRAINING']],
    ['a background check in review', { background: 'REVIEW' }, ['BACKGROUND']],
    ['a sanctions match', { sanctions: 'REVIEW' }, ['SANCTIONS']],
    ['no appointment where one is needed first', { appointments: [] }, ['APPOINTMENT']],
  ])('blocks %s', (_name, over, codes) => expect(failed(over)).toEqual(codes));
  it('allows a sale with no appointment in a first-business state', () =>
    expect(failed({ appointments: [], appointmentRule: 'FIRST_BUSINESS' })).toEqual([]));
  it('does not accept an unverified certificate (TRN-7)', () =>
    expect(
      failed({
        training: [{ course: 'Best interest', completedOn: '2026-01-01', verified: false }],
      }),
    ).toEqual(['TRAINING']));
});

describe('appointment filing (APT-1, APT-3, APT-4)', () => {
  const base = {
    rule: 'FIRST_BUSINESS' as const,
    licenseMatches: true,
    hasFirstBusiness: true,
    triggerDate: '2026-03-01',
    filingDays: 15,
  };
  it('sets the deadline from the first sale', () =>
    expect(appointmentDecision(base)).toMatchObject({ file: true, deadline: '2026-03-16' }));
  it('files nothing without a matching license', () =>
    expect(appointmentDecision({ ...base, licenseMatches: false }).file).toBe(false));
  it('waits for the first sale', () =>
    expect(appointmentDecision({ ...base, hasFirstBusiness: false }).file).toBe(false));
  it('warns only on the chosen days', () => {
    expect(isWarningDay('2026-06-01', '2026-07-01', [90, 60, 30, 7])).toBe(true);
    expect(isWarningDay('2026-06-02', '2026-07-01', [90, 60, 30, 7])).toBe(false);
  });
});

describe('hierarchy', () => {
  const link = (lowerId: string, upperId: string, over: Partial<HierarchyLink> = {}) => ({
    id: `${lowerId}>${upperId}`,
    lowerId,
    upperId,
    kind: 'COMPENSATION' as const,
    productLine: null,
    effectiveFrom: '2026-01-01',
    effectiveTo: null,
    ...over,
  });
  const links = [link('a', 'b'), link('b', 'c')];

  it('shows the upline as it stood on a date (HIE-2)', () => {
    const history = [
      link('a', 'b', { effectiveTo: '2026-03-31' }),
      link('a', 'x', { effectiveFrom: '2026-04-01' }),
    ];
    expect(uplineChain(history, 'a', 'COMPENSATION', 'LIFE', '2026-03-15')).toEqual(['b']);
    expect(uplineChain(history, 'a', 'COMPENSATION', 'LIFE', '2026-04-01')).toEqual(['x']);
  });
  it('uses a different upline by product line (HIE-1)', () => {
    const both = [...links, link('a', 'annuityImo', { productLine: 'ANNUITY' })];
    expect(uplineChain(both, 'a', 'COMPENSATION', 'ANNUITY', '2026-02-01')).toEqual(['annuityImo']);
    expect(uplineChain(both, 'a', 'COMPENSATION', 'LIFE', '2026-02-01')).toEqual(['b', 'c']);
  });
  it('refuses a loop (HIE-5), an overlap (HIE-6) and a rate above the upline (HIE-7)', () => {
    const codes = (proposed: HierarchyLink, rates?: Parameters<typeof findLinkProblems>[2]) =>
      findLinkProblems(links, proposed, rates).map((problem) => problem.code);
    expect(codes(link('c', 'a'))).toEqual(['LOOP']);
    expect(codes(link('a', 'z'))).toEqual(['OVERLAP']);
    expect(codes(link('a', 'a'))).toEqual(['SELF']);
    expect(codes(link('n', 'b'), { lower: 100, upper: 95, exceptionApproved: false })).toEqual([
      'RATE_ABOVE_UPLINE',
    ]);
    expect(codes(link('n', 'b'), { lower: 80, upper: 95, exceptionApproved: false })).toEqual([]);
  });
  it('finds everyone below at any depth', () =>
    expect([...downline(links, 'c', 'COMPENSATION', '2026-02-01')].sort()).toEqual(['a', 'b']));
});

describe('advances and recovery (E2E-7)', () => {
  it('repays from the same policy, then other business, within the limit', () => {
    let balance = dec(1440);
    for (let month = 0; month < 4; month++) balance = applyEarned(balance, 160).balance;
    expect(balance.toFixed(2)).toBe('800.00');
    const recovered = recoverFromOther(balance, 900, 50);
    expect(recovered.toFixed(2)).toBe('450.00');
    expect(balance.minus(recovered).toFixed(2)).toBe('350.00');
  });
  it('pays out what is left once the advance is repaid', () =>
    expect(applyEarned(100, 160).payable.toFixed(2)).toBe('60.00'));
  it('takes nothing when there is no other pay', () =>
    expect(recoverFromOther(800, -50, 50).toFixed(2)).toBe('0.00'));
});

describe('chargebacks', () => {
  const auto = {
    reason: 'CANCELLED' as const,
    rule: { kind: 'UNEARNED_PREMIUM' as const },
    effectiveOn: '2026-01-01',
    termEndsOn: '2026-07-01',
    endedOn: '2026-03-03',
  };
  it('charges back unearned commission: 61 of 181 days used (E2E-11)', () => {
    const { pct } = chargebackShare(auto);
    expect(toCents(percentOf(108, pct)).toFixed(2)).toBe('71.60');
  });
  it('uses month bands (CALC-11)', () => {
    const bands = [
      { throughMonth: 6, pct: '100' },
      { throughMonth: 12, pct: '50' },
    ];
    const month8 = chargebackShare({
      ...auto,
      rule: { kind: 'MONTH_BANDS', bands },
      endedOn: '2026-08-10',
    });
    expect(percentOf(960, month8.pct).toFixed(2)).toBe('480.00');
  });
  it('takes back everything on a free look and nothing on a death', () => {
    expect(chargebackShare({ ...auto, reason: 'FREE_LOOK' }).pct.toString()).toBe('100');
    expect(chargebackShare({ ...auto, reason: 'DEATH' }).pct.toString()).toBe('0');
  });
});

describe('incentives', () => {
  const levels = [
    {
      name: 'Silver',
      gates: [{ measure: 'PERSISTENCY_13' as const, atLeast: '85' }],
      bonusPct: '1',
    },
    {
      name: 'Gold',
      gates: [
        { measure: 'PERSISTENCY_13' as const, atLeast: '90' },
        { measure: 'GROWTH' as const, atLeast: '10' },
      ],
      bonusPct: '2',
    },
  ];
  const measures = (kept: number) => ({
    PERSISTENCY_13: persistency(kept, 1_000_000),
    GROWTH: growth(1_150_000, 1_000_000),
    PREMIUM: dec(1_150_000),
    POLICY_COUNT: dec(10),
  });
  it('measures persistency on the same policies and growth as the change', () => {
    expect(persistency(920_000, 1_000_000)?.toFixed(2)).toBe('92.00');
    expect(growth(1_150_000, 1_000_000)?.toFixed(2)).toBe('15.00');
    expect(growth(5, 0)).toBeNull();
  });
  it('pays the highest level met (CALC-16)', () =>
    expect(evaluateProgram(levels, measures(920_000))).toMatchObject({
      level: 'Gold',
      next: null,
    }));
  it('shows what the next level needs', () => {
    const outcome = evaluateProgram(levels, measures(880_000));
    expect(outcome.level).toBe('Silver');
    expect(outcome.next?.missing.map((gate) => gate.measure)).toEqual(['PERSISTENCY_13']);
  });
  it('pays nothing when a gate fails, whatever the growth (E2E-13)', () => {
    const outcome = evaluateProgram([levels[1]!], measures(880_000));
    expect(outcome.payout.toFixed(2)).toBe('0.00');
  });
});

describe('payment', () => {
  const base = { openingBalance: 0, minimumPayment: 25, holdReasons: [] };
  it('nets earnings, advances and recovery (CALC-18)', () =>
    expect(settle({ ...base, activity: [2000, 1440, -450] }).paid.toFixed(2)).toBe('2990.00'));
  it('carries a negative balance (CHB-4)', () => {
    const outcome = settle({ ...base, activity: [300, -1000] });
    expect([outcome.paid.toFixed(2), outcome.closingBalance.toFixed(2)]).toEqual([
      '0.00',
      '-700.00',
    ]);
  });
  it('carries a small balance until it passes the minimum (PAY-6)', () => {
    const first = settle({ ...base, activity: [18] });
    expect(first.paid.toFixed(2)).toBe('0.00');
    const second = settle({ ...base, openingBalance: first.closingBalance, activity: [18] });
    expect(second.paid.toFixed(2)).toBe('36.00');
  });
  it('holds everything while a reason stands (PAY-8)', () =>
    expect(
      settle({ ...base, activity: [500], holdReasons: ['Bank details changed.'] }),
    ).toMatchObject({ holdReason: 'Bank details changed.' }));
});

describe('money and dates', () => {
  it('gives the leftover cent to the largest share (CAL-8)', () =>
    expect(allocate(100, ['33.3334', '33.3333', '33.3333']).map((p) => p.toFixed(2))).toEqual([
      '33.34',
      '33.33',
      '33.33',
    ]));
  it('counts months and policy years', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(monthsBetween('2026-01-15', '2026-02-14')).toBe(0);
    expect(policyYear('2026-01-15', '2027-01-14')).toBe(1);
    expect(policyYear('2026-01-15', '2027-01-15')).toBe(2);
  });
});

describe('dividing pay (FIX-10)', () => {
  const rest = { line: null, upTo: null, shares: [{ accountId: 'MAIN', pct: '100' }] };
  const parts = (...args: Parameters<typeof splitPayment>) =>
    splitPayment(...args).map((part) => [part.accountId, part.amount.toFixed(2)]);

  it('shares by percentage to the cent', () => {
    const thirds = ['a', 'b', 'c'].map((accountId, index) => ({
      accountId,
      pct: index === 2 ? '33.34' : '33.33',
    }));
    const split = parts('100.01', [], [{ line: null, upTo: null, shares: thirds }]);
    expect(split.reduce((total, [, amount]) => total + Number(amount), 0)).toBeCloseTo(100.01, 6);
  });

  it('follows the order: the first $500, then the rest', () => {
    const first = { line: null, upTo: '500', shares: [{ accountId: 'a', pct: '100' }] };
    expect(parts('1200', [], [first, rest])).toEqual([
      ['a', '500.00'],
      ['MAIN', '700.00'],
    ]);
    expect(parts('300', [], [first, rest])).toEqual([['a', '300.00']]);
  });

  it('follows the condition, by what each product line earned', () => {
    const life = { line: 'LIFE' as const, upTo: null, shares: [{ accountId: 'a', pct: '100' }] };
    const earned = [
      { line: 'LIFE' as const, amount: '600' },
      { line: 'PC' as const, amount: '400' },
      { line: null, amount: '-100' },
    ];
    expect(parts('900', earned, [life, rest])).toEqual([
      ['a', '540.00'],
      ['MAIN', '360.00'],
    ]);
  });

  it('refuses rules that could leave money without an account', () => {
    const half = { line: null, upTo: null, shares: [{ accountId: 'a', pct: '50' }] };
    expect(payRuleProblems([half])[0]).toContain('50%');
    expect(payRuleProblems([{ ...rest, line: 'LIFE' }])[0]).toContain('last rule');
    expect(payRuleProblems([rest, rest])[0]).toContain('never used');
    expect(payRuleProblems([])).toHaveLength(1);
    expect(payRuleProblems([rest])).toEqual([]);
  });
});
