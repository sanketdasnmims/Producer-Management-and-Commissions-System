import { addMonths } from '@pmc/domain';
import { type Configuration, Drawer, Field, Problem, post, useSession, useToast } from '@pmc/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useSellers } from '../configuration/what-if.js';

export const newId = (): string => `manual-${crypto.randomUUID()}`;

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
  const [sellers, setSellers] = useState([{ partyId: '', planCode: '', premiumPct: '100' }]);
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
        sellers: sellers.map(({ planCode, ...seller }) => ({
          ...seller,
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
        <div className="form-grid">
          <Field label="Policy number">
            <input name="number" required />
          </Field>
          <Field label="Customer">
            <input name="customer" required />
          </Field>
          <Field label="Product">
            <select name="productCode" required>
              {config.products.map((product) => (
                <option key={product.code} value={product.code}>
                  {product.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="State">
            <input name="state" maxLength={2} required />
          </Field>
          <Field label="Sold on">
            <input name="saleDate" type="date" defaultValue={today} max={today} required />
          </Field>
          <Field label="Yearly premium">
            <input name="premium" inputMode="decimal" pattern="\d+(\.\d{1,2})?" required />
          </Field>
        </div>
        <h3>Sold by</h3>
        {sellers.map((seller, index) => (
          <div key={index} className="form-grid">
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
        ))}
        <div>
          <button
            type="button"
            className="button text"
            onClick={() =>
              setSellers(
                sellers.length > 1
                  ? sellers.slice(0, 1).map((seller) => ({ ...seller, premiumPct: '100' }))
                  : [...sellers, { partyId: '', planCode: '', premiumPct: '0' }],
              )
            }
          >
            {sellers.length > 1 ? 'Remove the second producer' : 'Split with another producer'}
          </button>
        </div>
        <label className="check">
          <input type="checkbox" name="collected" defaultChecked />
          The first year's premium has been collected
        </label>
        <Problem error={save.error} />
        <div>
          <button className="button main" disabled={save.isPending}>
            Record sale
          </button>
        </div>
      </form>
    </Drawer>
  );
};
