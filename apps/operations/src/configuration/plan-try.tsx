import { dec, formatMoney } from '@pmc/domain';
import { type Configuration, Field, Problem, Table, Trace, kindName } from '@pmc/ui';
import { useState } from 'react';
import { SaleFields } from './sale-fields.js';
import { type WhatIfLine, useSale, useSellers, useWhatIf } from './what-if.js';

const keyOf = (line: WhatIfLine): string => `${line.partyId}-${line.kind}-${line.planCode}`;

/** RAT-7: a pretend sale paid by the real calculator, today and with the changes not live yet. */
export const PlanTry = ({
  config,
  plan,
}: {
  readonly config: Configuration;
  readonly plan: Configuration['plans'][number];
}) => {
  const { sale, loading, change } = useSale(config, plan.code);
  const { data, error } = useWhatIf(sale);
  const sellers = useSellers();
  const [open, setOpen] = useState<string | null>(null);
  if (loading) return <p className="quiet">Loading</p>;
  if (!sale) return <p className="note">Add a product and a producer first.</p>;
  const now = new Map((data?.now.lines ?? []).map((line) => [keyOf(line), line]));
  const after = new Map((data?.withChanges?.lines ?? []).map((line) => [keyOf(line), line]));
  const keys = [...new Set([...now.keys(), ...after.keys()])];
  const amount = (line: WhatIfLine | undefined): string => line?.amount ?? '0';
  const chosen = open ? (after.get(open) ?? now.get(open)) : undefined;
  const compare = Boolean(data?.withChanges);
  return (
    <div className="stack wide">
      <div className="stack">
        <SaleFields config={config} basis={plan.basis} sale={sale} change={change} />
        {sale.sellers.length > 1
          ? sale.sellers.map((seller, index) => {
              const update = (next: Partial<typeof seller>): void =>
                change({
                  sellers: sale.sellers.map((item, at) =>
                    at === index ? { ...item, ...next } : item,
                  ),
                });
              return (
                <div key={index} className="form-grid">
                  <Field label={`Producer ${index + 1}`}>
                    <select
                      value={seller.partyId}
                      onChange={(event) => update({ partyId: event.target.value })}
                    >
                      {sellers.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Plan">
                    <select
                      value={seller.planCode}
                      onChange={(event) => update({ planCode: event.target.value })}
                    >
                      {config.plans.map((item) => (
                        <option key={item.code} value={item.code}>
                          {item.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Share, percent">
                    <input
                      inputMode="decimal"
                      value={seller.pct}
                      onChange={(event) =>
                        update({ pct: event.target.value.replace(/[^\d.]/g, '') })
                      }
                    />
                  </Field>
                </div>
              );
            })
          : null}
        <div>
          {sale.sellers.length === 1 ? (
            <button
              type="button"
              className="button"
              onClick={() => {
                const [first] = sale.sellers;
                const line = config.products.find(
                  (item) => item.code === sale.productCode,
                )?.productLine;
                const others = config.assignments.filter(
                  (item) =>
                    item.partyId !== first?.partyId &&
                    item.effectiveTo === null &&
                    item.productLine === line,
                );
                // Two different plans show best why a split is worth trying.
                const other = others.find((item) => item.planCode !== first?.planCode) ?? others[0];
                if (!first || !other) return;
                change({
                  sellers: [
                    { ...first, pct: '60' },
                    { partyId: other.partyId, planCode: other.planCode, pct: '40' },
                  ],
                });
              }}
            >
              Split with another producer
            </button>
          ) : (
            <button
              type="button"
              className="button"
              onClick={() =>
                change({
                  sellers: sale.sellers.slice(0, 1).map((item) => ({ ...item, pct: '100' })),
                })
              }
            >
              Remove the split
            </button>
          )}
        </div>
      </div>
      <Problem error={error} />
      {data?.notes.map((note) => (
        <p key={note} className="note hold">
          {note}
        </p>
      ))}
      <Table
        label="Who would be paid"
        empty="No one would be paid on this sale."
        rows={keys}
        rowKey={(key) => key}
        open={(key) => setOpen(open === key ? null : key)}
        columns={[
          { name: 'Paid to', show: (key) => (now.get(key) ?? after.get(key))?.partyName },
          {
            name: 'What',
            show: (key) => {
              const line = now.get(key) ?? after.get(key);
              return (
                <>
                  {kindName(line?.kind ?? '')}
                  {line?.holdReason ? <div className="small debit">{line.holdReason}</div> : null}
                </>
              );
            },
          },
          { name: 'Today', number: true, show: (key) => formatMoney(amount(now.get(key))) },
          ...(compare
            ? [
                {
                  name: 'With your changes',
                  number: true,
                  show: (key: string) => formatMoney(amount(after.get(key))),
                },
                {
                  name: 'Difference',
                  number: true,
                  show: (key: string) => {
                    const change = dec(amount(after.get(key))).minus(amount(now.get(key)));
                    return change.isZero() ? 'Same' : formatMoney(change);
                  },
                },
              ]
            : []),
        ]}
        foot={
          <tr>
            <td colSpan={2}>Total</td>
            <td className="number">{formatMoney(data?.now.total ?? '0')}</td>
            {compare ? (
              <>
                <td className="number">{formatMoney(data?.withChanges?.total ?? '0')}</td>
                <td className="number">
                  {formatMoney(dec(data?.withChanges?.total ?? '0').minus(data?.now.total ?? '0'))}
                </td>
              </>
            ) : null}
          </tr>
        }
      />
      {chosen ? (
        <Trace steps={chosen.trace} />
      ) : (
        <p className="quiet small">Choose a name to see the steps.</p>
      )}
    </div>
  );
};
