import { formatMoney } from '@pmc/domain';
import {
  type Change,
  type Configuration,
  Field,
  FormDrawer,
  Load,
  Money,
  Section,
  Table,
  Tag,
  post,
  showDate,
  useSession,
} from '@pmc/ui';
import { useState } from 'react';
import { EditButton } from './shared.js';
import { useSellers } from './what-if.js';

export interface ProfitRules {
  readonly method: 'LOSS_RATIO' | 'PROFIT_SHARE';
  readonly minimumPremium: string;
  readonly bands: readonly {
    readonly lossRatioUpTo: string;
    readonly growthAtLeast: string | null;
    readonly pct: string;
  }[];
  readonly expensePct: string;
  readonly sharePct: string;
  readonly carriesLoss: boolean;
  readonly mostPaid: string | null;
}
interface Result {
  readonly id: string;
  readonly partyId: string;
  readonly partyName: string;
  readonly earnedPremium: string;
  readonly priorPremium: string;
  readonly incurredLosses: string;
  readonly amount: string;
  readonly lossRatio: string | null;
  readonly paid: boolean;
}

const saysHow = (rules: ProfitRules): string =>
  rules.method === 'LOSS_RATIO'
    ? rules.bands
        .map(
          (band) =>
            `${band.pct}% up to a ${band.lossRatioUpTo}% loss ratio${band.growthAtLeast ? ` with ${band.growthAtLeast}% growth` : ''}`,
        )
        .join(', ')
    : `${rules.sharePct}% of profit after ${rules.expensePct}% costs${rules.carriesLoss ? '. A loss is carried to the next period' : ''}`;

const Results = ({ program }: { readonly program: Configuration['profitPrograms'][number] }) => {
  const { today } = useSession();
  const [adding, setAdding] = useState(false);
  const sellers = useSellers();
  return (
    <Section
      title={`Results of ${program.name}`}
      about="Earned premium and losses come from your policy and claim systems."
      actions={
        program.periodEnd <= today ? (
          <button type="button" className="button" onClick={() => setAdding(true)}>
            Enter results
          </button>
        ) : (
          <span className="quiet small">Results can be entered once the period ends.</span>
        )
      }
    >
      <Load<Result[]> path={`/profit-programs/${program.id}`}>
        {(rows) => (
          <Table
            label="Results"
            empty="No results yet."
            rows={rows}
            rowKey={(row) => row.id}
            columns={[
              { name: 'Agency', show: (row) => row.partyName },
              {
                name: 'Earned premium',
                number: true,
                show: (row) => <Money value={row.earnedPremium} />,
              },
              { name: 'Losses', number: true, show: (row) => <Money value={row.incurredLosses} /> },
              {
                name: 'Loss ratio',
                number: true,
                show: (row) => (row.lossRatio ? `${row.lossRatio}%` : 'None'),
              },
              { name: 'Pays', number: true, show: (row) => <Money value={row.amount} /> },
              {
                name: 'Status',
                show: (row) => (
                  <Tag tone={row.paid ? 'good' : 'wait'}>
                    {row.paid ? 'Approved' : 'Waits for a second person'}
                  </Tag>
                ),
              },
            ]}
          />
        )}
      </Load>
      {adding ? (
        <FormDrawer
          title="Enter results"
          button="Save results"
          close={() => setAdding(false)}
          save={async (form) => {
            const saved = await post<Result>(`/profit-programs/${program.id}`, {
              partyId: form.text('partyId'),
              earnedPremium: form.text('earnedPremium'),
              priorPremium: form.text('priorPremium') || '0',
              incurredLosses: form.text('incurredLosses'),
            });
            return `Saved. ${formatMoney(saved.amount)} waits for a colleague to approve.`;
          }}
        >
          <Field label="Agency">
            <select name="partyId" required defaultValue="">
              <option value="">Choose</option>
              {sellers.map((seller) => (
                <option key={seller.id} value={seller.id}>
                  {seller.name}
                </option>
              ))}
            </select>
          </Field>
          {(
            [
              ['earnedPremium', 'Earned premium', true],
              ['priorPremium', 'Earned premium the year before', false],
              ['incurredLosses', 'Losses, paid and reserved', true],
            ] as const
          ).map(([name, label, required]) => (
            <Field key={name} label={label}>
              <input
                name={name}
                inputMode="decimal"
                pattern="\d+(\.\d{1,2})?"
                title="Dollars, such as 125000"
                required={required}
              />
            </Field>
          ))}
        </FormDrawer>
      ) : null}
    </Section>
  );
};

/** FIX-27: contingent commission and profit sharing for agencies. */
export const ProfitPrograms = ({ config }: { readonly config: Configuration }) => {
  const [chosen, setChosen] = useState<string | null>(null);
  const program =
    config.profitPrograms.find((item) => item.id === chosen) ?? config.profitPrograms[0];
  return (
    <>
      <Section
        title="Profit-based pay"
        about="Contingent commission and profit sharing, mostly for property and casualty agencies."
        actions={
          <EditButton anchor="new-profit" change={{ type: 'CREATE_PROFIT_PROGRAM' }}>
            New profit program
          </EditButton>
        }
      >
        <Table
          label="Profit programs"
          empty="None yet. Agencies can be paid by their loss ratio, or a share of the profit."
          rows={config.profitPrograms}
          rowKey={(row) => row.id}
          open={(row) => setChosen(row.id)}
          columns={[
            { name: 'Program', show: (row) => row.name },
            {
              name: 'Period',
              show: (row) => `${showDate(row.periodStart)} to ${showDate(row.periodEnd)}`,
            },
            { name: 'Pays', fill: true, show: (row) => saysHow(row.rules) },
          ]}
        />
      </Section>
      {program ? <Results program={program} /> : null}
    </>
  );
};

type Band = { lossRatioUpTo: string; growthAtLeast: string; pct: string };

/** The form behind a new profit program. Bands travel in one hidden field. */
export const ProfitFields = ({ change }: { readonly change: Change }) => {
  const given = change.rules as ProfitRules | undefined;
  const [method, setMethod] = useState<ProfitRules['method']>(given?.method ?? 'LOSS_RATIO');
  const [bands, setBands] = useState<Band[]>(
    given?.bands.map((band) => ({ ...band, growthAtLeast: band.growthAtLeast ?? '' })) ?? [
      { lossRatioUpTo: '40', growthAtLeast: '', pct: '2' },
    ],
  );
  const set = (index: number, next: Partial<Band>): void =>
    setBands(bands.map((band, at) => (at === index ? { ...band, ...next } : band)));
  const number = { inputMode: 'decimal', pattern: '\\d+(\\.\\d+)?' } as const;
  return (
    <>
      <Field label="Name" hint="Use the same name each year, so a loss can be carried on.">
        <input name="name" required minLength={2} defaultValue={String(change.name ?? '')} />
      </Field>
      <div className="form-grid">
        <Field label="Starts">
          <input
            name="periodStart"
            type="date"
            required
            defaultValue={String(change.periodStart ?? '')}
          />
        </Field>
        <Field label="Ends">
          <input
            name="periodEnd"
            type="date"
            required
            defaultValue={String(change.periodEnd ?? '')}
          />
        </Field>
      </div>
      <Field label="How it pays">
        <select
          name="method"
          value={method}
          onChange={(event) => setMethod(event.target.value as ProfitRules['method'])}
        >
          <option value="LOSS_RATIO">A percent of premium, by loss ratio</option>
          <option value="PROFIT_SHARE">A share of the profit</option>
        </select>
      </Field>
      {method === 'LOSS_RATIO' ? (
        <fieldset className="stack tight">
          <legend>Bands. The best one an agency meets is paid.</legend>
          {bands.map((band, index) => (
            <div key={index} className="form-grid">
              <Field label="Loss ratio up to, percent">
                <input
                  {...number}
                  required
                  value={band.lossRatioUpTo}
                  onChange={(event) => set(index, { lossRatioUpTo: event.target.value })}
                />
              </Field>
              <Field label="Growth of at least, percent">
                <input
                  {...number}
                  value={band.growthAtLeast}
                  onChange={(event) => set(index, { growthAtLeast: event.target.value })}
                />
              </Field>
              <Field label="Pays, percent of premium">
                <input
                  {...number}
                  required
                  value={band.pct}
                  onChange={(event) => set(index, { pct: event.target.value })}
                />
              </Field>
            </div>
          ))}
          <div className="row">
            <button
              type="button"
              className="button text"
              onClick={() =>
                setBands([...bands, { lossRatioUpTo: '', growthAtLeast: '', pct: '' }])
              }
            >
              Add a band
            </button>
            {bands.length > 1 ? (
              <button
                type="button"
                className="button text"
                onClick={() => setBands(bands.slice(0, -1))}
              >
                Remove the last band
              </button>
            ) : null}
          </div>
        </fieldset>
      ) : (
        <>
          <div className="form-grid">
            <Field label="Carrier costs, percent of premium">
              <input
                name="expensePct"
                {...number}
                required
                defaultValue={given?.expensePct ?? '30'}
              />
            </Field>
            <Field label="Share paid, percent of profit">
              <input name="sharePct" {...number} required defaultValue={given?.sharePct ?? '20'} />
            </Field>
          </div>
          <label className="check">
            <input type="checkbox" name="carriesLoss" defaultChecked={given?.carriesLoss ?? true} />
            Take a loss off the next period’s profit
          </label>
        </>
      )}
      <input
        type="hidden"
        name="bandsJson"
        value={JSON.stringify(method === 'LOSS_RATIO' ? bands : [])}
      />
      <div className="form-grid">
        <Field label="Least earned premium">
          <input
            name="minimumPremium"
            {...number}
            required
            defaultValue={given?.minimumPremium ?? '0'}
          />
        </Field>
        <Field label="Most it pays, in dollars" hint="Leave empty for no limit.">
          <input name="mostPaid" {...number} defaultValue={given?.mostPaid ?? ''} />
        </Field>
      </div>
    </>
  );
};
