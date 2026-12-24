import { describe, expect, it } from 'vitest';
import { type ScoreFacts, performanceScore } from '../src/index.js';

const rules = {
  premiumGoal: 100_000,
  recruitGoal: 4,
  weights: { PRODUCTION: 40, PLACEMENT: 20, PERSISTENCY: 30, RECRUITING: 10 },
};
const facts: ScoreFacts = {
  premium: '50000',
  sold: 10,
  placed: 9,
  cohort: '20000',
  kept: '16000',
  joined: 2,
  joinedAndSold: 1,
};
const part = (given: Partial<ScoreFacts>, key: string) =>
  performanceScore({ ...facts, ...given }, rules).parts.find((item) => item.key === key);

describe('performance score', () => {
  it('weighs each part', () => {
    // 50×40 + 90×20 + 80×30 + 75×10, over 100.
    expect(performanceScore(facts, rules).index).toBe('70');
    expect(performanceScore(facts, rules).parts.map((item) => item.score)).toEqual([
      '50',
      '90',
      '80',
      '75',
    ]);
  });
  it('leaves out what cannot be measured instead of counting it as zero', () => {
    const score = performanceScore(
      { ...facts, cohort: 0, kept: 0, joined: 0, joinedAndSold: 0 },
      rules,
    );
    expect(score.parts.map((item) => item.score)).toEqual(['50', '90', null, null]);
    expect(score.index).toBe('63'); // (50×40 + 90×20) / 60
  });
  it('has no score before anything is sold', () => {
    const score = performanceScore(
      { premium: 0, sold: 0, placed: 0, cohort: 0, kept: 0, joined: 0, joinedAndSold: 0 },
      { ...rules, weights: { ...rules.weights, PRODUCTION: 0 } },
    );
    expect(score.index).toBeNull();
  });
  it('never goes over 100', () => {
    expect(part({ premium: '900000' }, 'PRODUCTION')?.score).toBe('100');
    expect(part({ joined: 9, joinedAndSold: 9 }, 'RECRUITING')?.score).toBe('100');
  });
  it('counts credits and says what would raise each part', () => {
    expect(part({}, 'PRODUCTION')).toMatchObject({
      credits: '50',
      improve: '$50,000.00 more premium in 12 months brings this to 100.',
    });
    expect(part({}, 'PLACEMENT')?.improve).toContain('1 policy was not taken up');
    expect(part({}, 'PERSISTENCY')?.improve).toContain('$4,000.00 of premium ended early');
    expect(part({}, 'RECRUITING')).toMatchObject({
      credits: '3',
      improve: 'Help 1 new person make a first sale. Each one earns 1 more credit.',
    });
  });
});
