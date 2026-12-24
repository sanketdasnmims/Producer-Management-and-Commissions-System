import {
  type Advance,
  Details,
  Drawer,
  ExportLink,
  Field,
  Load,
  Money,
  Page,
  Pills,
  Problem,
  Table,
  Tag,
  plural,
  post,
  showDate,
  useAct,
  useToast,
  words,
} from '@pmc/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { formatMoney } from '@pmc/domain';

interface DebtStep {
  readonly date: string;
  readonly what: string;
  readonly amount: string;
  readonly balance: string;
}

/** How one advance grew and shrank, with the balance after each step. */
export const DebtHistory = ({ id }: { readonly id: string }) => (
  <Load<DebtStep[]> path={`/advances/${id}/history`}>
    {(steps) => (
      <Table
        label="History of this advance"
        empty="No steps yet."
        rows={steps.map((step, index) => ({ ...step, key: String(index) }))}
        rowKey={(step) => step.key}
        columns={[
          { name: 'Date', show: (step) => showDate(step.date) },
          { name: 'What', show: (step) => step.what },
          { name: 'Amount', number: true, show: (step) => <Money value={step.amount} /> },
          { name: 'Owed after', number: true, show: (step) => <Money value={step.balance} /> },
        ]}
      />
    )}
  </Load>
);

/** ADV-5: a person can slow, stop or forgive recovery, always with a reason. */
export const DebtDrawer = ({
  advance,
  close,
}: {
  readonly advance: Advance;
  readonly close: () => void;
}) => {
  const client = useQueryClient();
  const toast = useToast();
  const [action, setAction] = useState<'PAUSE' | 'SPREAD' | 'SET_PERCENT' | 'WRITE_OFF'>('SPREAD');
  const save = useMutation({
    mutationFn: (form: FormData) =>
      post(`/advances/${advance.id}`, {
        action,
        reason: form.get('reason'),
        ...(action === 'PAUSE' ? { until: form.get('until') } : {}),
        ...(action === 'SPREAD' ? { perRun: form.get('perRun') } : {}),
        ...(action === 'SET_PERCENT' ? { percent: Number(form.get('percent')) } : {}),
        ...(action === 'WRITE_OFF' ? { amount: form.get('amount') } : {}),
      }),
    onSuccess: async () => {
      toast('Sent to a colleague to approve');
      close();
      await client.invalidateQueries();
    },
  });
  return (
    <Drawer title={`${advance.partyName}, ${advance.policyNumber}`} close={close} wide>
      <Details
        rows={[
          ['Paid early', <Money key="a" value={advance.advanced} />],
          ['Earned back', <Money key="b" value={advance.repaid} />],
          ['Recovered from other pay', <Money key="c" value={advance.recovered} />],
          ['Still owed', <Money key="d" value={advance.balance} />],
        ]}
      />
      <DebtHistory id={advance.id} />
      {advance.waiting ? (
        <p className="note hold">
          {advance.waiting.askedBy} asked to change this. A colleague approves it under Tasks.
        </p>
      ) : null}
      <h3>Change the recovery</h3>
      <p className="quiet">A second person approves this before it counts.</p>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate(new FormData(event.currentTarget));
        }}
      >
        <Field label="Change">
          <select
            value={action}
            onChange={(event) => setAction(event.target.value as typeof action)}
          >
            <option value="SPREAD">Spread it out: a set amount from each payment</option>
            <option value="PAUSE">Pause recovery until a date</option>
            <option value="SET_PERCENT">Take a different share of other pay</option>
            <option value="WRITE_OFF">Forgive some or all of it</option>
          </select>
        </Field>
        {action === 'PAUSE' ? (
          <Field label="Until">
            <input name="until" type="date" required />
          </Field>
        ) : null}
        {action === 'SPREAD' ? (
          <Field
            label="Most to take from each payment"
            hint="In dollars. Premium on the same policy still pays it back first."
          >
            <input
              name="perRun"
              inputMode="decimal"
              pattern="\d+(\.\d{1,2})?"
              required
              defaultValue={advance.perRun ?? ''}
            />
          </Field>
        ) : null}
        {action === 'SET_PERCENT' ? (
          <Field label="Percent of other pay">
            <input
              name="percent"
              type="number"
              min={0}
              max={100}
              required
              defaultValue={Number(advance.recoveryPct)}
            />
          </Field>
        ) : null}
        {action === 'WRITE_OFF' ? (
          <Field label="Amount to forgive">
            <input
              name="amount"
              inputMode="decimal"
              pattern="\d+(\.\d{1,2})?"
              required
              defaultValue={advance.balance}
            />
          </Field>
        ) : null}
        <Field label="Reason">
          <textarea name="reason" rows={2} required minLength={3} />
        </Field>
        <Problem error={save.error} />
        <div>
          <button className="button main" disabled={save.isPending}>
            Ask for approval
          </button>
        </div>
      </form>
    </Drawer>
  );
};

export interface Debt {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly owed: string;
  readonly unsecured: string;
  readonly policies: number;
  readonly oldestDays: number;
}

export const DebtPage = () => {
  const [show, setShow] = useState<'PEOPLE' | 'POLICIES'>('PEOPLE');
  const [open, setOpen] = useState<Advance | null>(null);
  const navigate = useNavigate();
  return (
    <Page
      title="Debt"
      lead="Commission paid early that has not been earned back yet."
      actions={<ExportLink href={show === 'PEOPLE' ? '/export/debts' : '/export/advances'} />}
    >
      <Pills
        label="Show by"
        value={show}
        choose={setShow}
        options={[
          { key: 'PEOPLE', label: 'By producer' },
          { key: 'POLICIES', label: 'By policy' },
        ]}
      />
      {show === 'PEOPLE' ? (
        <Load<Debt[]> path="/debts">
          {(debts) => (
            <Table
              label="Debt by producer"
              empty="No one owes an advance."
              rows={debts}
              rowKey={(row) => row.id}
              open={(row) => void navigate(`/production/producers/${row.id}/pay/advances`)}
              columns={[
                { name: 'Producer', show: (row) => row.name },
                { name: 'Policies', number: true, show: (row) => row.policies },
                { name: 'Oldest', show: (row) => plural(row.oldestDays, 'day') },
                {
                  name: 'On ended policies',
                  number: true,
                  show: (row) =>
                    Number(row.unsecured) > 0 ? <Money value={row.unsecured} /> : 'None',
                },
                { name: 'Owed', number: true, show: (row) => <Money value={row.owed} /> },
              ]}
            />
          )}
        </Load>
      ) : (
        <Load<Advance[]> path="/advances">
          {(advances) => (
            <Table
              label="Debt by policy"
              empty="No advances are owed."
              rows={advances}
              rowKey={(row) => row.id}
              open={setOpen}
              columns={[
                { name: 'Producer', show: (row) => row.partyName },
                { name: 'Policy', show: (row) => row.policyNumber },
                {
                  name: 'How it comes back',
                  show: (row) =>
                    row.pausedUntil ? (
                      <Tag tone="wait">Paused until {showDate(row.pausedUntil)}</Tag>
                    ) : row.fromOtherPay ? (
                      row.perRun ? (
                        `Up to ${formatMoney(row.perRun)} from each payment`
                      ) : (
                        `Up to ${Number(row.recoveryPct)}% of other pay`
                      )
                    ) : (
                      'As premium comes in'
                    ),
                },
                { name: 'Paid early', number: true, show: (row) => <Money value={row.advanced} /> },
                { name: 'Still owed', number: true, show: (row) => <Money value={row.balance} /> },
              ]}
            />
          )}
        </Load>
      )}
      {open ? <DebtDrawer advance={open} close={() => setOpen(null)} /> : null}
    </Page>
  );
};

interface HeldPolicy {
  readonly policyId: string;
  readonly number: string;
  readonly producers: string;
  readonly amount: string;
  readonly reasons: string[];
  readonly since: string;
}

export const HeldPage = () => {
  const act = useAct();
  const navigate = useNavigate();
  return (
    <Page
      title="Held commission"
      lead="Fix the reason, then try again. The commission is worked out fresh each time."
      actions={<ExportLink href="/export/held" />}
    >
      <Problem error={act.error} />
      <Load<HeldPolicy[]> path="/held">
        {(rows) => (
          <Table
            label="Held commission"
            empty="No commission is held. It shows here when something stops a payment, with what to fix."
            rows={rows}
            rowKey={(row) => row.policyId}
            open={(row) => void navigate(`/production/policies/${row.policyId}/balances`)}
            columns={[
              { name: 'Policy', show: (row) => row.number },
              { name: 'Producer', show: (row) => row.producers },
              { name: 'Why', show: (row) => row.reasons.join(' ') },
              { name: 'Since', show: (row) => showDate(row.since) },
              { name: 'Amount', number: true, show: (row) => <Money value={row.amount} /> },
              {
                name: 'Action',
                show: (row) => (
                  <button
                    type="button"
                    className="link-button"
                    disabled={act.isPending}
                    onClick={(event) => {
                      event.stopPropagation();
                      act.mutate({
                        path: `/policies/${row.policyId}/retry`,
                        said: 'Worked out again',
                      });
                    }}
                  >
                    Try again
                  </button>
                ),
              },
            ]}
          />
        )}
      </Load>
    </Page>
  );
};

interface Payee {
  readonly id: string;
  readonly name: string;
  readonly payFrequency: string;
  readonly bankName: string | null;
  readonly bankLast4: string | null;
  readonly hold: string | null;
  readonly lastPaid: string | null;
  readonly lastPaidOn: string | null;
  readonly balance: string;
}

export const PayeesPage = () => {
  const navigate = useNavigate();
  return (
    <Page
      title="Payees"
      lead="Who is paid, how often and into which account."
      actions={<ExportLink href="/export/payees" />}
    >
      <Load<Payee[]> path="/payees">
        {(rows) => (
          <Table
            label="Payees"
            empty="Producers show here once they are approved, with where they are paid."
            rows={rows}
            rowKey={(row) => row.id}
            open={(row) => void navigate(`/production/producers/${row.id}/pay/statements`)}
            columns={[
              { name: 'Name', show: (row) => row.name },
              { name: 'Paid', show: (row) => words(row.payFrequency) },
              {
                name: 'Account',
                show: (row) =>
                  row.bankLast4 ? (
                    `${row.bankName ?? 'Bank'} ending ${row.bankLast4}`
                  ) : (
                    <Tag tone="wait">Not on file</Tag>
                  ),
              },
              {
                name: 'Status',
                show: (row) =>
                  row.hold ? <Tag tone="wait">On hold</Tag> : <Tag tone="good">Ready</Tag>,
              },
              { name: 'Last paid', show: (row) => showDate(row.lastPaidOn) || 'Never' },
              {
                name: 'Amount',
                number: true,
                show: (row) => (row.lastPaid ? <Money value={row.lastPaid} /> : ''),
              },
              { name: 'Carried', number: true, show: (row) => <Money value={row.balance} /> },
            ]}
          />
        )}
      </Load>
    </Page>
  );
};
