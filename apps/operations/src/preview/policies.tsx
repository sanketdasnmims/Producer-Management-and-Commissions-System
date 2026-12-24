import { addMonths } from '@pmc/domain';
import {
  type Configuration,
  Drawer,
  Field,
  type Line,
  Load,
  Page,
  type Policy,
  PolicyTable,
  Problem,
  post,
  showDate,
  useSession,
  useToast,
} from '@pmc/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useSellers } from '../configuration/what-if.js';
import { LineTable } from './producers.js';

const newId = (): string => `manual-${crypto.randomUUID()}`;

const SaleDrawer = ({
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

const END_REASONS = {
  LAPSED: 'Lapsed',
  CANCELLED: 'Cancelled',
  FREE_LOOK: 'Returned in the free look period',
  SURRENDERED: 'Surrendered',
  DEATH: 'Death',
  CARRIER_ERROR: 'Our error',
} as const;

/** Premium in, or the policy ending. Either works out pay, or takes it back, at once. */
const EventForm = ({ policy }: { readonly policy: Policy }) => {
  const { today } = useSession();
  const client = useQueryClient();
  const toast = useToast();
  const [kind, setKind] = useState('COLLECTED');
  const save = useMutation({
    mutationFn: (form: FormData) =>
      post('/events', {
        sourceEventId: newId(),
        policyNumber: policy.number,
        kind,
        date: form.get('date'),
        ...(kind === 'ENDED' ? { reason: form.get('reason') } : { amount: form.get('amount') }),
      }),
    onSuccess: async () => {
      toast('Recorded');
      await client.invalidateQueries();
    },
  });
  if (policy.status !== 'IN_FORCE') return null;
  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate(new FormData(event.currentTarget));
      }}
    >
      <h3>Record something new</h3>
      <div className="form-grid">
        <Field label="What happened">
          <select value={kind} onChange={(event) => setKind(event.target.value)}>
            <option value="COLLECTED">Premium collected</option>
            <option value="ISSUED">Renewed</option>
            <option value="ENROLLMENT">Employees enrolled</option>
            <option value="ENDED">Policy ended</option>
          </select>
        </Field>
        {kind === 'ENDED' ? (
          <Field label="Why">
            <select name="reason">
              {Object.entries(END_REASONS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
        ) : (
          <Field label={kind === 'ENROLLMENT' ? 'Employees' : 'Amount'}>
            <input name="amount" inputMode="decimal" pattern="\d+(\.\d{1,2})?" required />
          </Field>
        )}
        <Field label="On">
          <input name="date" type="date" defaultValue={today} max={today} required />
        </Field>
      </div>
      <Problem error={save.error} />
      <div>
        <button className="button" disabled={save.isPending}>
          Record
        </button>
      </div>
    </form>
  );
};

export const PoliciesPage = () => {
  const [search, setSearch] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [selling, setSelling] = useState(false);
  return (
    <Page
      title="Policies"
      actions={
        <>
          <input
            className="search"
            type="search"
            aria-label="Find a policy or customer"
            placeholder="Policy or customer"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <button type="button" className="button main" onClick={() => setSelling(true)}>
            Record a sale
          </button>
        </>
      }
    >
      <Load<Policy[]> path={`/policies?search=${encodeURIComponent(search)}`}>
        {(policies) => {
          const open = policies.find((policy) => policy.id === openId);
          return (
            <>
              <PolicyTable policies={policies} open={(policy) => setOpenId(policy.id)} />
              {open ? (
                <Drawer title={open.number} close={() => setOpenId(null)}>
                  <p>
                    {open.product} for {open.customer}, sold {showDate(open.saleDate)}.
                  </p>
                  <Load<Line[]> path={`/lines?policyId=${open.id}`}>
                    {(lines) => <LineTable lines={lines} showParty />}
                  </Load>
                  <EventForm policy={open} />
                </Drawer>
              ) : null}
            </>
          );
        }}
      </Load>
      {selling ? (
        <Load<Configuration> path="/configuration">
          {(config) => <SaleDrawer config={config} close={() => setSelling(false)} />}
        </Load>
      ) : null}
    </Page>
  );
};
