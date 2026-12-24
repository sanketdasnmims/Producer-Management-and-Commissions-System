import type { ProgramLevel } from '@pmc/domain';
import { Field } from '@pmc/ui';

const MEASURES = {
  PREMIUM: 'Premium',
  POLICY_COUNT: 'Policies',
  GROWTH: 'Growth on last year, percent',
  PERSISTENCY_13: '13-month persistency, percent',
} as const;
type Measure = keyof typeof MEASURES;

export const firstLevel: ProgramLevel = {
  name: '',
  bonusPct: '',
  gates: [{ measure: 'PREMIUM', atLeast: '' }],
};

/** INC-7: bonus levels from the easiest up. Every condition of a level must be met. */
export const LevelsEditor = ({
  levels,
  change,
}: {
  readonly levels: readonly ProgramLevel[];
  readonly change: (levels: ProgramLevel[]) => void;
}) => {
  const update = (index: number, next: Partial<ProgramLevel>): void =>
    change(levels.map((level, at) => (at === index ? { ...level, ...next } : level)));
  return (
    <div className="stack">
      {levels.map((level, index) => {
        const gates = (next: ProgramLevel['gates']): void => update(index, { gates: next });
        return (
          <fieldset key={index} className="note stack">
            <legend className="quiet small">Level {index + 1}</legend>
            <div className="form-grid">
              <Field label="Name">
                <input
                  required
                  value={level.name}
                  onChange={(event) => update(index, { name: event.target.value })}
                />
              </Field>
              <Field label="Pays">
                <select
                  value={
                    level.flatAmount === undefined || level.flatAmount === null ? 'PCT' : 'FLAT'
                  }
                  onChange={(event) =>
                    update(
                      index,
                      event.target.value === 'FLAT'
                        ? { flatAmount: '', bonusPct: '0' }
                        : { flatAmount: null, bonusPct: '' },
                    )
                  }
                >
                  <option value="PCT">A percentage of premium</option>
                  <option value="FLAT">A set amount</option>
                </select>
              </Field>
              {level.flatAmount === undefined || level.flatAmount === null ? (
                <Field label="Percent of premium">
                  <input
                    required
                    inputMode="decimal"
                    pattern="\d{1,3}(\.\d{1,4})?"
                    value={level.bonusPct}
                    onChange={(event) => update(index, { bonusPct: event.target.value })}
                  />
                </Field>
              ) : (
                <Field label="Amount, dollars">
                  <input
                    required
                    inputMode="decimal"
                    pattern="\d{1,9}(\.\d{1,2})?"
                    value={level.flatAmount}
                    onChange={(event) => update(index, { flatAmount: event.target.value })}
                  />
                </Field>
              )}
            </div>
            {level.gates.map((gate, at) => (
              <div key={at} className="form-grid">
                <Field label={at === 0 ? 'Needs at least' : 'And at least'}>
                  <select
                    value={gate.measure}
                    onChange={(event) =>
                      gates(
                        level.gates.map((item, one) =>
                          one === at ? { ...item, measure: event.target.value as Measure } : item,
                        ),
                      )
                    }
                  >
                    {Object.entries(MEASURES).map(([key, label]) => (
                      <option key={key} value={key}>
                        {label}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Amount">
                  <input
                    required
                    inputMode="decimal"
                    pattern="\d+(\.\d+)?"
                    value={gate.atLeast}
                    onChange={(event) =>
                      gates(
                        level.gates.map((item, one) =>
                          one === at ? { ...item, atLeast: event.target.value } : item,
                        ),
                      )
                    }
                  />
                </Field>
              </div>
            ))}
            <div className="row">
              <button
                type="button"
                className="button text"
                onClick={() => gates([...level.gates, { measure: 'PERSISTENCY_13', atLeast: '' }])}
              >
                Add a condition
              </button>
              {level.gates.length > 1 ? (
                <button
                  type="button"
                  className="button text"
                  onClick={() => gates(level.gates.slice(0, -1))}
                >
                  Remove the last condition
                </button>
              ) : null}
              {levels.length > 1 ? (
                <button
                  type="button"
                  className="button text"
                  onClick={() => change(levels.filter((_, one) => one !== index))}
                >
                  Remove level
                </button>
              ) : null}
            </div>
          </fieldset>
        );
      })}
      <div>
        <button
          type="button"
          className="button"
          onClick={() => change([...levels, { ...firstLevel }])}
        >
          Add a level
        </button>
      </div>
    </div>
  );
};
