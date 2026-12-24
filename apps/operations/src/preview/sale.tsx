import { addMonths } from '@pmc/domain';
import {
  type Configuration,
  Drawer,
  Field,
  Problem,
  type ReadField,
  post,
  readUpload,
  useSession,
  useToast,
} from '@pmc/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState } from 'react';
import { useSellers } from '../configuration/what-if.js';

export const newId = (): string => `manual-${crypto.randomUUID()}`;

interface SaleReading {
  readonly read: boolean;
  readonly fields: Readonly<Record<string, Pick<ReadField, 'value' | 'quote'>>>;
  readonly sellers: readonly {
    readonly name: string;
    readonly partyId: string | null;
    readonly planCode: string | null;
    readonly pct: string | null;
    readonly quote: string;
    readonly problem: string | null;
  }[];
  readonly problems: readonly string[];
  readonly warnings: readonly string[];
}
interface SellerRow {
  readonly partyId: string;
  readonly planCode: string;
  readonly premiumPct: string;
  readonly quote?: string;
}

/** Exact to four decimals, so 33.3333 three times is never taken for a whole. */
const totalOf = (sellers: readonly SellerRow[]): number =>
  sellers.reduce((sum, seller) => sum + Math.round(Number(seller.premiumPct || 0) * 10_000), 0) /
  10_000;

export const SaleDrawer = ({
  config,
  close,
}: {
  readonly config: Configuration;
  readonly close: () => void;
}) => {
  const { today } = useSession();
  const client = useQueryClient();
  const toast = useToast();
  const people = useSellers();
  const [sellers, setSellers] = useState<SellerRow[]>([
    { partyId: '', planCode: '', premiumPct: '100' },
  ]);
  const read = useMutation({
    mutationFn: async (file: File) => ({
      name: file.name,
      ...(await post<SaleReading>('/policies/read-contract', await readUpload(file))),
    }),
    onSuccess: ({ sellers: found }) => {
      if (found.length > 0)
        setSellers(
          found.map((seller) => ({
            partyId: seller.partyId ?? '',
            planCode: seller.planCode ?? '',
            premiumPct: seller.pct ?? '',
            quote: seller.quote,
          })),
        );
    },
  });
  const contract = read.data?.read ? read.data : null;
  const said = (name: string): string | undefined => contract?.fields[name]?.value ?? undefined;
  const from = (name: string): string | undefined => {
    const item = contract?.fields[name];
    return !item ? undefined : item.value ? `Found in: “${item.quote}”` : 'Not clear. Type it.';
  };
  const total = totalOf(sellers);
  const save = useMutation({
    mutationFn: async (form: FormData) => {
      const text = (name: string): string => String(form.get(name) ?? '').trim();
      const [number, premium, saleDate] = [text('number'), text('premium'), text('saleDate')];
      await post('/policies', {
        number,
        productCode: text('productCode'),
        state: text('state').toUpperCase(),
        customer: text('customer'),
        saleDate,
        effectiveOn: saleDate,
        termEndsOn: addMonths(saleDate, 12),
        annualPremium: premium,
        monthlyPremium: (Number(premium) / 12).toFixed(2),
        ...(contract ? { contract: contract.name } : {}),
        sellers: sellers.map(({ planCode, partyId, premiumPct }) => ({
          partyId,
          premiumPct,
          ...(planCode ? { planCode } : {}),
        })),
      });
      const event = { policyNumber: number, date: saleDate, amount: premium };
      await post('/events', { ...event, sourceEventId: newId(), kind: 'ISSUED' });
      if (form.get('collected')) {
        await post('/events', { ...event, sourceEventId: newId(), kind: 'COLLECTED' });
      }
      return number;
    },
    onSuccess: async (number) => {
      toast(`${number} recorded and commission worked out`);
      close();
      await client.invalidateQueries();
    },
  });
  const update = (index: number, next: Partial<(typeof sellers)[number]>): void =>
    setSellers(sellers.map((seller, at) => (at === index ? { ...seller, ...next } : seller)));
  return (
    <Drawer title="Record a sale" close={close}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate(new FormData(event.currentTarget));
        }}
      >
        <Field
          label="Read it from the contract or application"
          hint="Optional. We fill in what it says, and show where we found it."
        >
          <input
            type="file"
            accept=".pdf,.png,.jpg,.jpeg,.txt"
            onChange={(event) => {
              const [file] = event.target.files ?? [];
              if (file) read.mutate(file);
            }}
          />
        </Field>
        {read.isPending ? <p role="status">Reading the contract</p> : null}
        <Problem error={read.error} />
        {[...(read.data?.warnings ?? []), ...(read.data?.problems ?? [])].map((text) => (
          <p key={text} className="note hold" role="status">
            {text}
          </p>
        ))}
        {contract?.problems.length === 0 ? (
          <p className="note" role="status">
            Everything was clear. Compare it with the contract before you record the sale.
          </p>
        ) : null}
        <Fragment key={read.submittedAt}>
          <div className="form-grid" key={contract ? 'read' : 'typed'}>
            <Field label="Policy number" hint={from('number')}>
              <input name="number" required defaultValue={said('number')} />
            </Field>
            <Field label="Customer" hint={from('customer')}>
              <input name="customer" required defaultValue={said('customer')} />
            </Field>
            <Field label="Product" hint={from('productCode')}>
              <select
                name="productCode"
                required
                defaultValue={contract ? (said('productCode') ?? '') : undefined}
              >
                {contract && !said('productCode') ? <option value="">Choose</option> : null}
                {config.products.map((product) => (
                  <option key={product.code} value={product.code}>
                    {product.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="State" hint={from('state')}>
              <input name="state" maxLength={2} required defaultValue={said('state')} />
            </Field>
            <Field label="Sold on" hint={from('saleDate')}>
              <input
                name="saleDate"
                type="date"
                defaultValue={contract ? said('saleDate') : today}
                max={today}
                required
              />
            </Field>
            <Field label="Yearly premium" hint={from('premium')}>
              <input
                name="premium"
                inputMode="decimal"
                pattern="\d+(\.\d{1,2})?"
                required
                defaultValue={said('premium')}
              />
            </Field>
          </div>
        </Fragment>
        <h3>Sold by</h3>
        {sellers.map((seller, index) => (
          <div key={index} className="stack tight">
            <div className="form-grid">
              <Field label="Producer">
                <select
                  required
                  value={seller.partyId}
                  onChange={(event) => update(index, { partyId: event.target.value })}
                >
                  <option value="">Choose</option>
                  {people.map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Plan">
                <select
                  value={seller.planCode}
                  onChange={(event) => update(index, { planCode: event.target.value })}
                >
                  <option value="">Their usual plan</option>
                  {config.plans.map((plan) => (
                    <option key={plan.code} value={plan.code}>
                      {plan.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Share, percent">
                <input
                  inputMode="decimal"
                  required
                  value={seller.premiumPct}
                  onChange={(event) => update(index, { premiumPct: event.target.value })}
                />
              </Field>
            </div>
            {seller.quote ? <p className="quiet small">Found in: “{seller.quote}”</p> : null}
          </div>
        ))}
        {sellers.length > 1 && total !== 100 ? (
          <p className="note hold" role="status">
            The shares add up to {total}%. They must total 100%.
          </p>
        ) : null}
        <div className="row">
          <button
            type="button"
            className="button text"
            disabled={sellers.length >= 10}
            onClick={() => setSellers([...sellers, { partyId: '', planCode: '', premiumPct: '0' }])}
          >
            {sellers.length > 1 ? 'Add another producer' : 'Split with another producer'}
          </button>
          {sellers.length > 1 ? (
            <button
              type="button"
              className="button text"
              onClick={() =>
                setSellers(
                  sellers.length === 2
                    ? sellers.slice(0, 1).map((seller) => ({ ...seller, premiumPct: '100' }))
                    : sellers.slice(0, -1),
                )
              }
            >
              Remove the last producer
            </button>
          ) : null}
        </div>
        {contract ? (
          <label className="check">
            <input type="checkbox" required />I compared the sellers, shares and plans with the
            contract
          </label>
        ) : null}
        <label className="check">
          <input type="checkbox" name="collected" defaultChecked />
          The first year's premium has been collected
        </label>
        <Problem error={save.error} />
        <div>
          <button className="button main" disabled={save.isPending || total !== 100}>
            Record sale
          </button>
        </div>
      </form>
    </Drawer>
  );
};
