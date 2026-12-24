import type { Decimal } from 'decimal.js';
import { type Numeric, ZERO, dec, percentOf, toCents } from './money.js';

const ratio = (part: Numeric, whole: Numeric): Decimal | null =>
  dec(whole).lessThanOrEqualTo(0)
    ? null
    : dec(part).dividedBy(whole).times(100).toDecimalPlaces(2, 4);

/** CALC-14: of the policies issued, how much premium is still in force. The same policies on both sides. */
export const persistency = (inForcePremium: Numeric, issuedPremium: Numeric): Decimal | null =>
  ratio(inForcePremium, issuedPremium);

/** CALC-15: the change against last period, not the ratio to it. */
export const growth = (thisPeriod: Numeric, lastPeriod: Numeric): Decimal | null =>
  ratio(dec(thisPeriod).minus(lastPeriod), lastPeriod);

export type Measure = 'PERSISTENCY_13' | 'GROWTH' | 'PREMIUM' | 'POLICY_COUNT';

export interface Gate {
  readonly measure: Measure;
  readonly atLeast: string;
}

export interface ProgramLevel {
  readonly name: string;
  readonly gates: readonly Gate[];
  readonly bonusPct: string;
  /** A fixed sum instead of a percentage of premium. */
  readonly flatAmount?: string | null | undefined;
}

/** Null means there is not enough business to measure, which never meets a gate. */
/** An agreed change to one result: left out, put on a level, or paid a set amount. */
export interface ProgramException {
  readonly kind: 'LEAVE_OUT' | 'LEVEL' | 'AMOUNT';
  readonly value: string;
}

export type Measures = Readonly<Record<Measure, Decimal | null>>;

export interface GateResult extends Gate {
  readonly actual: string | null;
  readonly met: boolean;
}

export interface ProgramOutcome {
  readonly level: string | null;
  readonly payout: Decimal;
  readonly gates: readonly GateResult[];
  /** The next level up and what stands in the way, for "what would it take?" (INC-3). */
  readonly next: { readonly name: string; readonly missing: readonly GateResult[] } | null;
}

const checkGates = (gates: readonly Gate[], measures: Measures): GateResult[] =>
  gates.map((gate) => {
    const actual = measures[gate.measure];
    return {
      ...gate,
      actual: actual?.toString() ?? null,
      met: actual?.greaterThanOrEqualTo(gate.atLeast) ?? false,
    };
  });

const bonusOf = (level: ProgramLevel, measures: Measures): Decimal =>
  toCents(level.flatAmount ?? percentOf(measures.PREMIUM ?? ZERO, level.bonusPct));

/** Levels run from lowest to highest. The highest one with every gate met pays. */
export const evaluateProgram = (
  levels: readonly ProgramLevel[],
  measures: Measures,
  exception: ProgramException | null = null,
): ProgramOutcome => {
  const checked = levels.map((level) => ({ level, gates: checkGates(level.gates, measures) }));
  const earned = checked.findLastIndex(({ gates }) => gates.every((gate) => gate.met));
  const reached =
    exception?.kind === 'LEVEL'
      ? checked.findIndex(({ level }) => level.name === exception.value)
      : earned;
  const current = checked[reached];
  const next = checked[reached + 1];
  return {
    level: current?.level.name ?? null,
    payout:
      exception?.kind === 'LEAVE_OUT'
        ? ZERO
        : exception?.kind === 'AMOUNT'
          ? toCents(exception.value)
          : current
            ? bonusOf(current.level, measures)
            : ZERO,
    gates: (current ?? next)?.gates ?? [],
    next: next ? { name: next.level.name, missing: next.gates.filter((gate) => !gate.met) } : null,
  };
};
