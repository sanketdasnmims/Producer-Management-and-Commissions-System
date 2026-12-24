import { useState } from 'react';
import { missingFor } from '../api.js';
import type { ClearanceCell } from '../types.js';
import { LINE_NAMES } from './format.js';
import { Tag } from './ui.js';

/** States down, product lines across. Choosing a square says what is met and what fixes the rest. */
export const ClearanceMap = ({ cells }: { readonly cells: readonly ClearanceCell[] }) => {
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
                        <Tag tone={item.cleared ? 'good' : 'plain'}>
                          {item.cleared ? 'Cleared' : `${missingFor(item).length} to do`}
                        </Tag>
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
            {cell.requirements.map((rule) => (
              <li key={rule.code}>
                <Tag tone={rule.met ? 'good' : 'bad'}>{rule.met ? 'Met' : 'Missing'}</Tag>{' '}
                {rule.reason}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="quiet small">Choose a square to see each rule.</p>
      )}
    </div>
  );
};
