import { formatMoney } from '@pmc/domain';
import type { Standing } from './types.js';

export const MEASURE_NAMES: Record<string, string> = {
  PERSISTENCY_13: '13-month persistency',
  GROWTH: 'Growth on last year',
  PREMIUM: 'Premium',
  POLICY_COUNT: 'Policies',
};
export const showMeasure = (measure: string, value: string | null): string =>
  value === null
    ? 'Too early to measure'
    : measure === 'PREMIUM'
      ? formatMoney(value)
      : measure === 'POLICY_COUNT'
        ? value
        : `${value}%`;

/** INC-3: where a producer stands, and exactly what the next level takes. */
export const StandingNote = ({
  standing,
  named = true,
}: {
  readonly standing: Standing;
  readonly named?: boolean;
}) => (
  <div className="stack tight">
    <p>
      {named ? <strong>{standing.program.name}: </strong> : null}
      {standing.level ? (
        <>
          {standing.level}, worth {formatMoney(standing.payout)} so far
        </>
      ) : (
        'No level yet'
      )}
    </p>
    {standing.next ? (
      <>
        <p className="quiet">To reach {standing.next.name}:</p>
        <ul>
          {standing.next.missing.map((gate) => (
            <li key={gate.measure}>
              {MEASURE_NAMES[gate.measure]}: {showMeasure(gate.measure, gate.actual)}, needs{' '}
              {showMeasure(gate.measure, gate.atLeast)}
            </li>
          ))}
        </ul>
      </>
    ) : (
      <p className="quiet">That is the top level.</p>
    )}
  </div>
);

/** The same in one or two lines of a table. The bonus has its own column there. */
export const StandingLine = ({ standing }: { readonly standing: Standing }) => (
  <>
    {standing.level ?? 'No level yet'}.{' '}
    <span className="quiet">
      {standing.next
        ? `To reach ${standing.next.name}: ${standing.next.missing
            .map(
              (gate) =>
                `${(MEASURE_NAMES[gate.measure] ?? '').toLowerCase()} ${showMeasure(gate.measure, gate.actual).toLowerCase()} of ${showMeasure(gate.measure, gate.atLeast)}`,
            )
            .join(', ')}.`
        : 'That is the top level.'}
    </span>
  </>
);
