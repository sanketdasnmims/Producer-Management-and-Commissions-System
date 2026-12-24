import { type ReactNode, useState } from 'react';
import { missingFor } from './api.js';
import type { ClearanceCell } from './types.js';
import { LINE_NAMES } from './format.js';
import { Tag } from './ui.js';

/** Someone licensed but not approved has nothing to do, so it stays quiet. */
const PlaceTag = ({ cell }: { readonly cell: ClearanceCell }) =>
  cell.cleared ? (
    <Tag tone="good">Cleared</Tag>
  ) : cell.authority === null || cell.authority === 'ENDED' ? (
    <span className="quiet small">Licensed only</span>
  ) : cell.authority === 'REQUESTED' ? (
    <Tag tone="wait">In review</Tag>
  ) : cell.authority === 'DECLINED' ? (
    <Tag tone="plain">Not approved</Tag>
  ) : (
    <Tag tone="wait">{missingFor(cell).length} to do</Tag>
  );

/** States down, product lines across. Choosing a square says what is met and what fixes the rest. */
export const ClearanceMap = ({
  cells,
  fix,
  ask,
}: {
  readonly cells: readonly ClearanceCell[];
  /** What to do about a missing rule: a button, or who has it now. */
  readonly fix?: (cell: ClearanceCell, code: string) => ReactNode;
  /** Shown for a place they are licensed in but have not asked to sell in. */
  readonly ask?: (cell: ClearanceCell) => ReactNode;
}) => {
  const states = [...new Set(cells.map((cell) => cell.state))];
  const lines = [...new Set(cells.map((cell) => cell.productLine))];
  const [chosen, setChosen] = useState<string | null>(null);
  const keyOf = (cell: ClearanceCell): string => `${cell.state}-${cell.productLine}`;
  const cell = cells.find((item) => keyOf(item) === chosen);
  if (cells.length === 0) return <p className="note">No license is on file yet.</p>;
  return (
    <div className="stack">
      <div style={{ overflowX: 'auto' }}>
        <table className="map">
          <thead>
            <tr>
              <th scope="col">State</th>
              {lines.map((line) => (
                <th key={line} scope="col">
                  {LINE_NAMES[line]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {states.map((state) => (
              <tr key={state}>
                <th scope="row">{state}</th>
                {lines.map((line) => {
                  const item = cells.find((one) => one.state === state && one.productLine === line);
                  if (!item) return <td key={line} />;
                  return (
                    <td key={line}>
                      <button
                        type="button"
                        className={item.cleared ? 'good' : undefined}
                        aria-pressed={chosen === keyOf(item)}
                        onClick={() => setChosen(chosen === keyOf(item) ? null : keyOf(item))}
                      >
                        <PlaceTag cell={item} />
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {cell ? (
        <div className="note stack tight" role="status">
          <h3>
            {LINE_NAMES[cell.productLine]} in {cell.state}
          </h3>
          <ul className="stack tight">
            {(cell.authority === null
              ? cell.requirements.filter((rule) => rule.code === 'LICENSE')
              : cell.requirements
            ).map((rule) => (
              <li key={rule.code}>
                <span className="row">
                  <Tag tone={rule.met ? 'good' : 'bad'}>{rule.met ? 'Met' : 'Missing'}</Tag>
                  <span className="grow">{rule.reason}</span>
                  {rule.met ? null : fix?.(cell, rule.code)}
                </span>
              </li>
            ))}
          </ul>
          {cell.authority === null ? (
            <div className="row">
              <span className="grow">Licensed, but not approved to sell here.</span>
              {ask?.(cell)}
            </div>
          ) : null}
        </div>
      ) : (
        <p className="quiet small">Choose a square to see each rule.</p>
      )}
    </div>
  );
};
