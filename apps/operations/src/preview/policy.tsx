import {
  FormDrawer,
  api,
  Details,
  Drawer,
  Field,
  Figure,
  LINE_NAMES,
  type Line,
  Load,
  Money,
  Page,
  Problem,
  Section,
  Table,
  Tag,
  post,
  showDate,
  useSession,
  useToast,
  words,
} from '@pmc/ui';
import { type ProductLine, spokenText } from '@pmc/domain';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router';
import { DebtHistory } from './balances.js';
import { LineTable, Notes } from './parts.js';
import { Ladder } from './producer.js';
import { newId } from './sale.js';
import { useSellers } from '../configuration/what-if.js';

interface PolicyRecord {
  readonly id: string;
  readonly number: string;
  readonly status: string;
  readonly product: string;
  readonly productLine: ProductLine;
  readonly customer: string;
  readonly state: string;
  readonly saleDate: string;
  readonly effectiveOn: string;
  readonly termEndsOn: string;
  readonly endedOn: string | null;
  readonly endReason: string | null;
  readonly annualPremium: string;
  readonly monthlyPremium: string;
  readonly insuredAge: number | null;
  readonly faceAmount: string | null;
  readonly premiumMode: string | null;
  readonly paidBy: string | null;
  readonly servicingId: string | null;
  readonly servicingAgent: string | null;
  readonly paidTo: string | null;
  readonly sellers: {
    readonly partyId: string;
    readonly name: string;
    readonly pct: string;
    readonly plan: string;
    readonly problems: string[];
    readonly chain: Parameters<typeof Ladder>[0]['chain'];
  }[];
  readonly balances: Record<
    'premium' | 'earned' | 'held' | 'waiting' | 'paid' | 'chargebacks',
    string
  >;
  readonly debts: {
    readonly id: string;
    readonly partyId: string;
    readonly name: string;
    readonly advanced: string;
    readonly owed: string;
    readonly writtenOff: string;
    readonly secured: boolean;
  }[];
  readonly events: {
    readonly id: string;
    readonly sourceEventId: string;
    readonly kind: string;
    readonly amount: string;
    readonly date: string;
    readonly earned: string;
    readonly payable: string;
  }[];
  readonly lines: Line[];
  readonly activity: { readonly at: string; readonly actor: string; readonly summary: string }[];
}

const END_REASONS = {
  LAPSED: 'Lapsed',
  CANCELLED: 'Cancelled',
  FREE_LOOK: 'Returned in the free look period',
  SURRENDERED: 'Surrendered',
  DEATH: 'Death',
  CARRIER_ERROR: 'Our error',
} as const;

/** Premium in, or the policy ending. Either works out pay, or takes it back, at once. */
const EventDrawer = ({
  policy,
  close,
}: {
  readonly policy: PolicyRecord;
  readonly close: () => void;
}) => {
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
      toast('Recorded, and commission worked out');
      close();
      await client.invalidateQueries();
    },
  });
  return (
    <Drawer title={`Record something on ${policy.number}`} close={close}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate(new FormData(event.currentTarget));
        }}
      >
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
          <button className="button main" disabled={save.isPending}>
            Record
          </button>
        </div>
      </form>
    </Drawer>
  );
};

export const PREMIUM_MODES: Readonly<Record<string, string>> = {
  MONTHLY: 'Every month',
  QUARTERLY: 'Every quarter',
  SEMIANNUAL: 'Twice a year',
  ANNUAL: 'Once a year',
  SINGLE: 'One payment only',
};
export const PAID_BY: Readonly<Record<string, string>> = {
  BANK_DRAFT: 'Bank draft',
  CARD: 'Card',
  CHECK: 'Check',
  PAYROLL: 'Payroll deduction',
  DIRECT_BILL: 'Bill sent to the customer',
};
const choices = (values: Readonly<Record<string, string>>): ReactNode => (
  <>
    <option value="">Not known</option>
    {Object.entries(values).map(([value, label]) => (
      <option key={value} value={value}>
        {label}
      </option>
    ))}
  </>
);

/** FIX-22: details that never change commission. */
const PolicyDetailsDrawer = ({
  policy,
  close,
}: {
  readonly policy: PolicyRecord;
  readonly close: () => void;
}) => {
  const sellers = useSellers();
  return (
    <FormDrawer
      title="Service and premium details"
      button="Save details"
      close={close}
      save={async (form) => {
        await api('PUT', `/policies/${policy.id}/details`, {
          servicingId: form.optional('servicingId'),
          premiumMode: form.optional('premiumMode'),
          paidBy: form.optional('paidBy'),
        });
        return 'Details saved';
      }}
    >
      <p>These change no commission. To move the commission, move the policy.</p>
      <Field label="Servicing agent" hint="Who looks after the customer now.">
        <select key={sellers.length} name="servicingId" defaultValue={policy.servicingId ?? ''}>
          <option value="">The first seller</option>
          {sellers.map((seller) => (
            <option key={seller.id} value={seller.id}>
              {seller.name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Premium is due">
        <select name="premiumMode" defaultValue={policy.premiumMode ?? ''}>
          {choices(PREMIUM_MODES)}
        </select>
      </Field>
      <Field label="Paid by">
        <select name="paidBy" defaultValue={policy.paidBy ?? ''}>
          {choices(PAID_BY)}
        </select>
      </Field>
    </FormDrawer>
  );
};

const DetailsTab = ({ policy }: { readonly policy: PolicyRecord }) => {
  const [changing, setChanging] = useState(false);
  return (
    <div className="columns">
      <div>
        <Section
          title="Policy"
          icon="file"
          actions={
            <button type="button" className="button" onClick={() => setChanging(true)}>
              Change
            </button>
          }
        >
          <Details
            rows={[
              ['Customer', policy.customer],
              ['Product', policy.product],
              ['Line', LINE_NAMES[policy.productLine]],
              ['State', policy.state],
              ['Sold', showDate(policy.saleDate)],
              ['Starts', showDate(policy.effectiveOn)],
              ['Term ends', showDate(policy.termEndsOn)],
              ['Ended', policy.endedOn ? showDate(policy.endedOn) : 'No'],
              ['Yearly premium', <Money key="y" value={policy.annualPremium} />],
              ['Monthly premium', <Money key="m" value={policy.monthlyPremium} />],
              ['Last premium received', showDate(policy.paidTo)],
              ['Premium is due', PREMIUM_MODES[policy.premiumMode ?? ''] ?? 'Not known'],
              ['Paid by', PAID_BY[policy.paidBy ?? ''] ?? 'Not known'],
              ['Insured’s age', policy.insuredAge ?? 'Not known'],
              ...(policy.faceAmount
                ? [['Face amount', <Money key="f" value={policy.faceAmount} />] as const]
                : []),
              ['Servicing agent', policy.servicingAgent ?? policy.sellers[0]?.name ?? 'None'],
            ]}
          />
          {changing ? (
            <PolicyDetailsDrawer policy={policy} close={() => setChanging(false)} />
          ) : null}
        </Section>
        <Section title="Premium and changes" icon="data">
          <Table
            label="Events"
            empty="Nothing has arrived for this policy."
            rows={policy.events}
            rowKey={(row) => row.id}
            columns={[
              { name: 'What', show: (row) => words(row.kind) },
              { name: 'Date', show: (row) => showDate(row.date) },
              { name: 'Amount', number: true, show: (row) => <Money value={row.amount} /> },
              { name: 'Commission', number: true, show: (row) => <Money value={row.earned} /> },
              {
                name: 'To pay, after advances',
                number: true,
                show: (row) => <Money value={row.payable} />,
              },
            ]}
          />
        </Section>
      </div>
      <div>
        {policy.sellers.map((seller) => (
          <Section
            key={seller.partyId}
            title={policy.sellers.length > 1 ? `${seller.name}, ${seller.pct}%` : seller.name}
            icon="people"
          >
            <Details rows={[['Paid on', seller.plan]]} />
            {seller.problems.length > 0 ? (
              <p className="note hold">{seller.problems.join(' ')}</p>
            ) : null}
            <div className="stack tight">
              <h3>Hierarchy on the day of sale</h3>
              <Ladder chain={seller.chain} />
            </div>
          </Section>
        ))}
      </div>
    </div>
  );
};

const BalancesTab = ({ policy }: { readonly policy: PolicyRecord }) => {
  const [open, setOpen] = useState<PolicyRecord['debts'][number] | null>(null);
  const { balances } = policy;
  return (
    <>
      <div className="figures">
        <Figure label="Premium received" value={<Money value={balances.premium} />} />
        <Figure label="Commission earned" value={<Money value={balances.earned} />} />
        <Figure label="Taken back" value={<Money value={balances.chargebacks} />} />
        <Figure label="Held" value={<Money value={balances.held} />} />
        <Figure label="Waiting for a run" value={<Money value={balances.waiting} />} />
        <Figure label="In paid runs, with advances" value={<Money value={balances.paid} />} />
      </div>
      <Section title="Advances on this policy" icon="scale">
        <Table
          label="Advances"
          empty="Nothing was paid early on this policy."
          rows={policy.debts}
          rowKey={(row) => row.id}
          open={setOpen}
          columns={[
            { name: 'Producer', show: (row) => row.name },
            {
              name: 'Covered by',
              show: (row) => (
                <Tag tone={row.secured ? 'good' : 'bad'}>
                  {row.secured ? 'Premium still to come' : 'Other pay only'}
                </Tag>
              ),
            },
            { name: 'Paid early', number: true, show: (row) => <Money value={row.advanced} /> },
            { name: 'Written off', number: true, show: (row) => <Money value={row.writtenOff} /> },
            { name: 'Still owed', number: true, show: (row) => <Money value={row.owed} /> },
          ]}
        />
      </Section>
      {open ? (
        <Drawer title={`${open.name}, ${policy.number}`} close={() => setOpen(null)} wide>
          <DebtHistory id={open.id} />
        </Drawer>
      ) : null}
    </>
  );
};

const TABS: Record<
  string,
  readonly [label: string, show: (props: { readonly policy: PolicyRecord }) => ReactNode]
> = {
  details: ['Details', DetailsTab],
  balances: ['Balances', BalancesTab],
  commissions: [
    'Commissions',
    ({ policy }) => (
      <LineTable
        showParty
        lines={policy.lines.filter((line) =>
          ['COMMISSION', 'OVERRIDE', 'BONUS'].includes(line.kind),
        )}
      />
    ),
  ],
  chargebacks: [
    'Chargebacks',
    ({ policy }) => (
      <LineTable
        showParty
        empty="Nothing has been taken back."
        lines={policy.lines.filter((line) => line.kind === 'CHARGEBACK')}
      />
    ),
  ],
  ledger: ['All entries', ({ policy }) => <LineTable showParty lines={policy.lines} />],
  activity: [
    'Activity',
    ({ policy }) => (
      <Table
        label="Activity"
        empty="Nothing recorded yet."
        rows={policy.activity.map((row, index) => ({ ...row, key: String(index) }))}
        rowKey={(row) => row.key}
        columns={[
          { name: 'What', tall: true, show: (row) => spokenText(row.summary) },
          { name: 'Who', show: (row) => row.actor },
          { name: 'When', show: (row) => showDate(row.at) },
        ]}
      />
    ),
  ],
  notes: [
    'Notes',
    ({ policy }) => (
      <Section title="Notes" icon="note" about="Only colleagues see these.">
        <Notes type="policy" id={policy.id} />
      </Section>
    ),
  ],
};

export const PolicyPage = () => {
  const { id = '', tab } = useParams();
  const [recording, setRecording] = useState(false);
  const base = `/production/policies/${id}`;
  const Shown = tab ? TABS[tab]?.[1] : undefined;
  if (!Shown) return <Navigate to={`${base}/details`} replace />;
  return (
    <Load<PolicyRecord> path={`/policies/${id}`}>
      {(policy) => (
        <Page
          title={policy.number}
          back={{ to: '/production/policies', label: 'policies' }}
          tags={
            <>
              <Tag tone={policy.status === 'IN_FORCE' ? 'good' : 'plain'}>
                {policy.status === 'IN_FORCE'
                  ? 'In force'
                  : words(policy.endReason ?? policy.status)}
              </Tag>
              {Number(policy.balances.held) > 0 ? <Tag tone="wait">Commission held</Tag> : null}
            </>
          }
          facts={[
            ['Customer', policy.customer],
            ['Product', policy.product],
            [
              'Sold by',
              policy.sellers.map((seller, index) => (
                <span key={seller.partyId}>
                  {index > 0 ? ', ' : ''}
                  <Link to={`/production/producers/${seller.partyId}`}>{seller.name}</Link>
                </span>
              )),
            ],
            ['On', showDate(policy.saleDate)],
          ]}
          tabs={Object.entries(TABS).map(([key, [label]]) => ({ to: `${base}/${key}`, label }))}
          actions={
            policy.status === 'IN_FORCE' ? (
              <button type="button" className="button main" onClick={() => setRecording(true)}>
                Record something new
              </button>
            ) : null
          }
        >
          <Shown policy={policy} />
          {recording ? <EventDrawer policy={policy} close={() => setRecording(false)} /> : null}
        </Page>
      )}
    </Load>
  );
};
