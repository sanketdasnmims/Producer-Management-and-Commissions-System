import {
  type Change,
  type Configuration,
  Drawer,
  Field,
  Problem,
  type Rate,
  plural,
  useLevelName,
  useSession,
} from '@pmc/ui';
import { useMutation } from '@tanstack/react-query';
import { type ClipboardEvent, type KeyboardEvent, useMemo, useRef, useState } from 'react';
import { useDraft } from './draft.js';
import { bandOf, keyOf, yearsOf } from './rate-text.js';
import { useNextMonth } from './shared.js';

type Row = Pick<
  Rate,
  'level' | 'state' | 'productCode' | 'ageFrom' | 'ageTo' | 'amountFrom' | 'amountTo'
>;
type Column = Pick<Rate, 'yearFrom' | 'yearTo'>;
interface Spot {
  readonly row: number;
  readonly column: number;
}
/** What is on the sheet: values by row and column, plus rows and columns someone added. */
interface Sheet {
  readonly rows: readonly Row[];
  readonly columns: readonly Column[];
  readonly cells: Readonly<Record<string, string>>;
}

const at = (row: Row, column: Column): string =>
  `${keyOf(row)}|${column.yearFrom}-${column.yearTo}`;
const NUMBER = /^\d{1,9}(\.\d{1,4})?$/;
const clean = (text: string): string => text.trim().replace(/[%$,\s]/g, '');

const between = (a: number, b: number, value: number): boolean =>
  value >= Math.min(a, b) && value <= Math.max(a, b);

const NewRow = ({
  config,
  add,
  close,
}: {
  readonly config: Configuration;
  readonly add: (row: Row) => void;
  readonly close: () => void;
}) => {
  const { levels } = useSession();
  return (
    <Drawer title="Add a row" close={close}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const read = (name: string): string => String(form.get(name) ?? '').trim();
          add({
            level: read('level'),
            state: read('state').toUpperCase() || null,
            productCode: read('productCode') || null,
            ageFrom: read('ageFrom') ? Number(read('ageFrom')) : null,
            ageTo: read('ageTo') ? Number(read('ageTo')) : null,
            amountFrom: read('amountFrom') || null,
            amountTo: read('amountTo') || null,
          });
          close();
        }}
      >
        <Field label="Level">
          <select name="level">
            {Object.entries(levels).map(([code, name]) => (
              <option key={code} value={code}>
                {name}
              </option>
            ))}
          </select>
        </Field>
        <div className="form-grid">
          <Field label="State" hint="Empty means every state.">
            <input name="state" maxLength={2} pattern="[A-Za-z]{2}" title="Two letters" />
          </Field>
          <Field label="Product">
            <select name="productCode">
              <option value="">Every product</option>
              {config.products.map((product) => (
                <option key={product.code} value={product.code}>
                  {product.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Ages from">
            <input name="ageFrom" type="number" min={0} max={120} />
          </Field>
          <Field label="to">
            <input name="ageTo" type="number" min={0} max={120} />
          </Field>
          <Field label="Face amount from">
            <input name="amountFrom" inputMode="decimal" pattern="\d+(\.\d{1,2})?" />
          </Field>
          <Field label="to">
            <input name="amountTo" inputMode="decimal" pattern="\d+(\.\d{1,2})?" />
          </Field>
        </div>
        <div>
          <button className="button main">Add the row</button>
        </div>
      </form>
    </Drawer>
  );
};

/**
 * FIX-12: rates edited like a spreadsheet. Arrow keys and Enter move, Shift selects, paste takes a
 * block from Excel, Ctrl+D fills down, Ctrl+Z undoes. Saving makes ordinary changes, tested first.
 */
export const RateSheet = ({
  config,
  planCode,
  current,
  close,
}: {
  readonly config: Configuration;
  readonly planCode: string;
  readonly current: readonly Rate[];
  readonly close: () => void;
}) => {
  const { addMany } = useDraft();
  const levelName = useLevelName();
  const [from, setFrom] = useState(useNextMonth());
  const start = useMemo<Sheet>(
    () => ({
      rows: [...new Map(current.map((rate) => [keyOf(rate), rate as Row])).values()],
      columns: [
        ...new Map(
          current.map((rate) => [
            `${rate.yearFrom}-${rate.yearTo}`,
            { yearFrom: rate.yearFrom, yearTo: rate.yearTo },
          ]),
        ).values(),
      ].sort((a, b) => a.yearFrom - b.yearFrom),
      cells: Object.fromEntries(
        current.map((rate) => [at(rate, rate), String(Number(rate.value))]),
      ),
    }),
    [current],
  );
  const [history, setHistory] = useState<{ readonly list: readonly Sheet[]; readonly now: number }>(
    { list: [start], now: 0 },
  );
  const sheet = history.list[history.now] ?? start;
  const [anchor, setAnchor] = useState<Spot>({ row: 0, column: 0 });
  const [focus, setFocus] = useState<Spot>({ row: 0, column: 0 });
  const [adding, setAdding] = useState(false);
  const table = useRef<HTMLTableElement>(null);

  const push = (next: Sheet): void =>
    setHistory(({ list, now }) => ({
      list: [...list.slice(Math.max(0, now - 98), now + 1), next],
      now: Math.min(now, 98) + 1,
    }));
  const put = (values: Readonly<Record<string, string>>): void =>
    push({ ...sheet, cells: { ...sheet.cells, ...values } });
  const step = (by: number): void =>
    setHistory(({ list, now }) => ({
      list,
      now: Math.min(list.length - 1, Math.max(0, now + by)),
    }));
  const go = (spot: Spot, extend = false): void => {
    const next = {
      row: Math.min(sheet.rows.length - 1, Math.max(0, spot.row)),
      column: Math.min(sheet.columns.length - 1, Math.max(0, spot.column)),
    };
    setFocus(next);
    if (!extend) setAnchor(next);
    const input = table.current?.querySelector<HTMLInputElement>(
      `[data-spot="${next.row}:${next.column}"]`,
    );
    input?.focus();
    input?.select();
  };
  const idAt = (spot: Spot): string | null => {
    const row = sheet.rows[spot.row];
    const column = sheet.columns[spot.column];
    return row && column ? at(row, column) : null;
  };

  const fillDown = (): void => {
    const top = Math.min(anchor.row, focus.row);
    const bottom = Math.max(anchor.row, focus.row);
    // With one cell chosen it copies the one above, as a spreadsheet does.
    const source = top === bottom ? top - 1 : top;
    if (source < 0) return;
    const values: Record<string, string> = {};
    for (let row = source + 1; row <= bottom; row += 1)
      for (let column = 0; column < sheet.columns.length; column += 1) {
        if (!between(anchor.column, focus.column, column)) continue;
        const [to, origin] = [idAt({ row, column }), idAt({ row: source, column })];
        if (to && origin) values[to] = sheet.cells[origin] ?? '';
      }
    put(values);
  };
  const keys = (event: KeyboardEvent<HTMLInputElement>, spot: Spot): void => {
    const input = event.currentTarget;
    const command = event.ctrlKey || event.metaKey;
    const move = (row: number, column: number): void => {
      event.preventDefault();
      go({ row: spot.row + row, column: spot.column + column }, event.shiftKey);
    };
    const whole = input.selectionStart === 0 && input.selectionEnd === input.value.length;
    if (command && event.key.toLowerCase() === 'd') {
      event.preventDefault();
      fillDown();
    } else if (command && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      step(event.shiftKey ? 1 : -1);
    } else if (command && event.key.toLowerCase() === 'y') {
      event.preventDefault();
      step(1);
    } else if (event.key === 'ArrowUp') move(-1, 0);
    else if (event.key === 'ArrowDown') move(1, 0);
    else if (event.key === 'Enter') {
      event.preventDefault();
      go({ row: spot.row + (event.shiftKey ? -1 : 1), column: spot.column });
    } else if (event.key === 'ArrowLeft' && (whole || input.selectionStart === 0)) move(0, -1);
    else if (event.key === 'ArrowRight' && (whole || input.selectionEnd === input.value.length))
      move(0, 1);
  };
  const paste = (event: ClipboardEvent<HTMLInputElement>, spot: Spot): void => {
    const text = event.clipboardData.getData('text').replace(/\r/g, '').replace(/\n$/, '');
    if (!/[\t\n]/.test(text)) return;
    event.preventDefault();
    const values: Record<string, string> = {};
    text.split('\n').forEach((line, down) =>
      line.split('\t').forEach((cell, across) => {
        const id = idAt({ row: spot.row + down, column: spot.column + across });
        if (id) values[id] = clean(cell);
      }),
    );
    put(values);
  };

  const changed = sheet.rows.flatMap((row) =>
    sheet.columns.flatMap((column) => {
      const id = at(row, column);
      const [was, is] = [start.cells[id] ?? '', sheet.cells[id] ?? ''];
      return was === is ? [] : [{ row, column, id, was, is }];
    }),
  );
  const wrong = changed.filter((item) => !NUMBER.test(item.is));
  const save = useMutation({
    mutationFn: () =>
      addMany(
        changed.map(({ row, column, is }): Change => ({
          type: 'SET_RATE',
          planCode,
          level: row.level,
          state: row.state,
          productCode: row.productCode,
          ageFrom: row.ageFrom,
          ageTo: row.ageTo,
          amountFrom: row.amountFrom === null ? null : Number(row.amountFrom),
          amountTo: row.amountTo === null ? null : Number(row.amountTo),
          yearFrom: column.yearFrom,
          yearTo: column.yearTo,
          value: Number(is),
          effectiveFrom: from,
        })),
      ),
    onSuccess: (refused) => {
      if (refused.length === 0) close();
    },
  });
  const by = {
    product: sheet.rows.some((row) => row.productCode !== null),
    age: sheet.rows.some((row) => row.ageFrom !== null),
    amount: sheet.rows.some((row) => row.amountFrom !== null),
  };
  return (
    <div className="stack">
      <div className="toolbar">
        <button
          type="button"
          className="button"
          disabled={history.now === 0}
          onClick={() => step(-1)}
        >
          Undo
        </button>
        <button
          type="button"
          className="button"
          disabled={history.now >= history.list.length - 1}
          onClick={() => step(1)}
        >
          Redo
        </button>
        <button type="button" className="button" onClick={fillDown}>
          Fill down
        </button>
        <button type="button" className="button" onClick={() => setAdding(true)}>
          Add a row
        </button>
        <button
          type="button"
          className="button"
          onClick={() => {
            const last = sheet.columns.at(-1);
            const year = last ? (last.yearTo >= 99 ? last.yearFrom : last.yearTo + 1) : 1;
            if (sheet.columns.some((item) => item.yearFrom === year && item.yearTo === year))
              return;
            push({ ...sheet, columns: [...sheet.columns, { yearFrom: year, yearTo: year }] });
          }}
        >
          Add a year
        </button>
      </div>
      <div className="table-wrap">
        <table ref={table} className="table sheet" role="grid" aria-label="Rates">
          <thead>
            <tr>
              <th scope="col">Level</th>
              <th scope="col">State</th>
              {by.product ? <th scope="col">Product</th> : null}
              {by.age ? <th scope="col">Ages</th> : null}
              {by.amount ? <th scope="col">Face amount</th> : null}
              {sheet.columns.map((column) => (
                <th key={`${column.yearFrom}-${column.yearTo}`} scope="col" className="number">
                  {yearsOf(column)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sheet.rows.map((row, down) => (
              <tr key={keyOf(row)}>
                <th scope="row">{levelName(row.level)}</th>
                <td>{row.state ?? 'All'}</td>
                {by.product ? (
                  <td>
                    {config.products.find((item) => item.code === row.productCode)?.name ?? 'All'}
                  </td>
                ) : null}
                {by.age ? <td>{bandOf(row).ages || 'All'}</td> : null}
                {by.amount ? <td>{bandOf(row).amounts || 'All'}</td> : null}
                {sheet.columns.map((column, across) => {
                  const id = at(row, column);
                  const spot = { row: down, column: across };
                  const value = sheet.cells[id] ?? '';
                  const chosen =
                    between(anchor.row, focus.row, down) &&
                    between(anchor.column, focus.column, across);
                  const isChanged = value !== (start.cells[id] ?? '');
                  return (
                    <td
                      key={id}
                      role="gridcell"
                      aria-selected={chosen}
                      className={isChanged ? 'changed' : undefined}
                    >
                      <input
                        data-spot={`${down}:${across}`}
                        inputMode="decimal"
                        tabIndex={focus.row === down && focus.column === across ? 0 : -1}
                        aria-label={`${levelName(row.level)}, ${yearsOf(column)}`}
                        aria-invalid={isChanged && !NUMBER.test(value)}
                        value={value}
                        onChange={(event) => put({ [id]: clean(event.target.value) })}
                        onKeyDown={(event) => keys(event, spot)}
                        onPaste={(event) => paste(event, spot)}
                        onMouseDown={(event) => {
                          if (!event.shiftKey) return;
                          event.preventDefault();
                          go(spot, true);
                        }}
                        onFocus={(event) => {
                          if (focus.row === down && focus.column === across) return;
                          setFocus(spot);
                          setAnchor(spot);
                          event.currentTarget.select();
                        }}
                      />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="quiet small">
        Paste a block from Excel, move with the arrow keys or Enter, select with Shift, fill down
        with Ctrl+D, undo with Ctrl+Z.
      </p>
      {wrong.length > 0 ? (
        <p className="note hold" role="alert">
          {plural(wrong.length, 'cell')} need a number. A rate cannot be emptied; use 0 to pay
          nothing.
        </p>
      ) : null}
      <Problem error={save.error} />
      {save.data && save.data.length > 0 ? (
        <div className="note hold stack tight" role="alert">
          <p>These were not added. The rest are in your changes.</p>
          <ul>
            {save.data.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="row">
        <Field label="Starts">
          <input type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
        </Field>
        <button
          type="button"
          className="button main"
          disabled={changed.length === 0 || wrong.length > 0 || !from || save.isPending}
          onClick={() => save.mutate()}
        >
          Add {plural(changed.length, 'rate')} to changes
        </button>
        <button type="button" className="button" onClick={close}>
          {save.data ? 'Done' : 'Cancel'}
        </button>
      </div>
      {adding ? (
        <NewRow
          config={config}
          close={() => setAdding(false)}
          add={(row) => {
            if (!sheet.rows.some((item) => keyOf(item) === keyOf(row)))
              push({ ...sheet, rows: [...sheet.rows, row] });
          }}
        />
      ) : null}
    </div>
  );
};
