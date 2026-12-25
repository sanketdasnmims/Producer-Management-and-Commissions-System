import { dec } from '@pmc/domain';
import {
  Conversation,
  DisputeStatus,
  ExportLink,
  Field,
  Load,
  Money,
  Page,
  Problem,
  Section,
  StatementDrawer,
  Table,
  Tag,
  api,
  plural,
  post,
  showDate,
  useSession,
  useToast,
  words,
  type Dispute,
  type Payment,
  type Run,
  ConfirmButton,
} from '@pmc/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { Sim } from './parts.js';

const RunTag = ({ status }: { readonly status: Run['status'] }) => (
  <Tag tone={status === 'PAID' ? 'good' : 'wait'}>
    {{ PREPARED: 'Needs approval', APPROVED: 'Ready to pay', PAID: 'Paid' }[status]}
  </Tag>
);

export const RunsPage = () => {
  const { today } = useSession();
  const navigate = useNavigate();
  const client = useQueryClient();
  const prepare = useMutation({
    mutationFn: (body: object) => post<{ id: string }>('/runs', body),
    onSuccess: async ({ id }) => {
      await client.invalidateQueries();
      await navigate(`/production/runs/${id}`);
    },
  });
  return (
    <Page
      title="Payment runs"
      lead="One person prepares and another approves. Then it can be paid."
      actions={<ExportLink href="/export/runs" />}
    >
      <form
        className="row"
        onSubmit={(event) => {
          event.preventDefault();
          prepare.mutate(Object.fromEntries(new FormData(event.currentTarget)));
        }}
      >
        <Field label="Paid">
          <select name="frequency" defaultValue="MONTHLY">
            {['WEEKLY', 'BIWEEKLY', 'MONTHLY', 'QUARTERLY'].map((value) => (
              <option key={value} value={value}>
                {words(value)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Period to">
          <input name="periodEnd" type="date" defaultValue={today} max={today} required />
        </Field>
        <button className="button main" style={{ alignSelf: 'end' }} disabled={prepare.isPending}>
          Prepare run
        </button>
      </form>
      <Problem error={prepare.error} />
      <Load<Run[]> path="/runs">
        {(runs) => (
          <Table
            label="Runs"
            empty="No payment run yet. Prepare one to pay what producers have earned."
            rows={runs}
            rowKey={(run) => run.id}
            open={(run) => void navigate(`/production/runs/${run.id}`)}
            columns={[
              { name: 'Period to', show: (run) => showDate(run.periodEnd) },
              { name: 'Paid', show: (run) => words(run.frequency) },
              { name: 'Status', show: (run) => <RunTag status={run.status} /> },
              { name: 'People', number: true, show: (run) => run.people },
              { name: 'Held', number: true, show: (run) => run.held || '' },
              { name: 'Amount', number: true, show: (run) => <Money value={run.paid} /> },
            ]}
          />
        )}
      </Load>
    </Page>
  );
};

interface RunDetail {
  readonly run: Run;
  readonly payments: Payment[];
  readonly journal: { readonly account: string; readonly debit: string; readonly credit: string }[];
}

export const RunPage = () => {
  const { id = '' } = useParams();
  const [open, setOpen] = useState<string | null>(null);
  const { id: me } = useSession();
  const toast = useToast();
  const navigate = useNavigate();
  const client = useQueryClient();
  const act = useMutation({
    mutationFn: ({ method, path }: { method: 'POST' | 'DELETE'; path: string; said: string }) =>
      api(method, `/runs/${id}${path}`),
    onSuccess: async (_, { said, method }) => {
      toast(said);
      if (method === 'DELETE') await navigate('/production/runs');
      await client.invalidateQueries();
    },
  });
  return (
    <Load<RunDetail> path={`/runs/${id}`}>
      {({ run, payments, journal }) => (
        <Page
          title={`${words(run.frequency)} run to ${showDate(run.periodEnd)}`}
          lead={
            <>
              <Money value={run.paid} /> to {plural(run.people - run.held, 'person', 'people')}.
              Prepared by {run.preparedBy}
              {run.approvedBy ? `, approved by ${run.approvedBy}` : ''}.
            </>
          }
          back={{ to: '/production/runs', label: 'payment runs' }}
          tags={<RunTag status={run.status} />}
          actions={
            <>
              {run.status === 'PREPARED' ? (
                <button
                  className="button"
                  onClick={() => act.mutate({ method: 'DELETE', path: '', said: 'Run discarded' })}
                >
                  Discard run
                </button>
              ) : null}
              {run.status === 'PREPARED' && run.preparedById === me ? (
                <span className="quiet small">A colleague approves the run you prepared.</span>
              ) : null}
              {run.status === 'PREPARED' && run.preparedById !== me ? (
                <button
                  className="button main"
                  onClick={() =>
                    act.mutate({ method: 'POST', path: '/approve', said: 'Run approved' })
                  }
                >
                  Approve run
                </button>
              ) : null}
              {run.status === 'APPROVED' ? (
                <ConfirmButton
                  label="Pay run"
                  title="Release these payments?"
                  className="button main"
                  busy={act.isPending}
                  act={() => act.mutate({ method: 'POST', path: '/pay', said: 'Run paid' })}
                >
                  <p>
                    <Money value={run.paid} /> goes to{' '}
                    {plural(run.people - run.held, 'person', 'people')}. This cannot be undone.
                    Later mistakes are corrected in the next run.
                  </p>
                </ConfirmButton>
              ) : null}
              {run.status === 'PAID' ? (
                <>
                  <ExportLink href={`/runs/${id}/files/ledger`}>Ledger file</ExportLink>
                  <ExportLink href={`/runs/${id}/files/payments`}>Payment file</ExportLink>
                </>
              ) : null}
            </>
          }
        >
          <Problem error={act.error} />
          {run.status === 'PAID' ? (
            <p className="quiet small">
              <Sim /> The files use a sample layout until your bank and ledger formats are set.
            </p>
          ) : null}
          <Table
            label="Payments"
            empty="No one has anything to pay in this period."
            rows={payments}
            rowKey={(row) => row.id}
            open={(row) => setOpen(row.id)}
            columns={[
              { name: 'Producer', whole: true, show: (row) => row.partyName },
              {
                name: 'Look at',
                tall: true,
                show: (row) => (
                  <>
                    {row.holdReason ? (
                      <>
                        <Tag tone="wait">Held</Tag> <span className="small">{row.holdReason}</span>
                      </>
                    ) : null}
                    {row.unusual ? <span className="tag wait">{row.unusual}</span> : null}
                  </>
                ),
              },
              {
                name: 'Carried in',
                number: true,
                show: (row) => <Money value={row.openingBalance} />,
              },
              { name: 'This period', number: true, show: (row) => <Money value={row.activity} /> },
              {
                name: 'Carried forward',
                number: true,
                show: (row) => <Money value={row.closingBalance} />,
              },
              {
                name: 'Pay',
                number: true,
                show: (row) => (
                  <strong>
                    <Money value={row.paid} />
                  </strong>
                ),
              },
            ]}
            foot={
              <tr>
                <td colSpan={5}>Total</td>
                <td className="number">
                  <Money value={run.paid} />
                </td>
              </tr>
            }
          />
          {open ? (
            <StatementDrawer path={`/statements/${open}`} close={() => setOpen(null)} />
          ) : null}
          {journal.length > 0 ? (
            <Section title="Ledger entries">
              <Table
                label="Ledger entries"
                empty=""
                rows={journal}
                rowKey={(row) => row.account}
                columns={[
                  { name: 'Account', show: (row) => row.account },
                  {
                    name: 'Debit',
                    number: true,
                    show: (row) => (Number(row.debit) ? <Money value={row.debit} /> : ''),
                  },
                  {
                    name: 'Credit',
                    number: true,
                    show: (row) => (Number(row.credit) ? <Money value={row.credit} /> : ''),
                  },
                ]}
              />
            </Section>
          ) : null}
        </Page>
      )}
    </Load>
  );
};

export const DisputesPage = () => {
  const navigate = useNavigate();
  return (
    <Page
      title="Pay questions"
      lead="The assistant answers first. These show what it said and what still needs a person."
    >
      <Load<Dispute[]> path="/disputes">
        {(disputes) => (
          <Table
            label="Pay questions"
            empty="No one has asked about a payment."
            rows={disputes}
            rowKey={(row) => row.id}
            open={(row) => void navigate(`/production/questions/${row.id}`)}
            columns={[
              { name: 'Producer', show: (row) => row.partyName },
              { name: 'Question', show: (row) => row.messages[0]?.body },
              { name: 'Policy', show: (row) => row.policyNumber },
              { name: 'Status', show: (row) => <DisputeStatus dispute={row} /> },
              {
                name: 'Correction found',
                number: true,
                show: (row) => (row.proposedAmount ? <Money value={row.proposedAmount} /> : ''),
              },
            ]}
          />
        )}
      </Load>
    </Page>
  );
};

export const DisputePage = () => {
  const { id = '' } = useParams();
  const toast = useToast();
  const client = useQueryClient();
  const resolve = useMutation({
    mutationFn: (body: object) => post(`/disputes/${id}/resolve`, body),
    onSuccess: async () => {
      toast('Answer sent');
      await client.invalidateQueries();
    },
  });
  return (
    <Load<Dispute> path={`/disputes/${id}`}>
      {(dispute) => (
        <Page
          title={`${dispute.partyName} asked about ${dispute.policyNumber ?? 'a payment'}`}
          back={{ to: '/production/questions', label: 'pay questions' }}
          tags={<DisputeStatus dispute={dispute} />}
        >
          <Conversation dispute={dispute} />
          {dispute.status === 'WITH_PERSON' ? (
            <form
              className="stack narrow"
              onSubmit={(event) => {
                event.preventDefault();
                const form = new FormData(event.currentTarget);
                resolve.mutate({
                  reply: form.get('reply'),
                  amount: String(form.get('amount')) || null,
                });
              }}
            >
              <Field label="Your answer">
                <textarea name="reply" rows={4} required minLength={3} />
              </Field>
              <Field
                label="Correction to post"
                hint="Leave empty to post nothing. A minus sign takes money back."
              >
                <input
                  name="amount"
                  inputMode="decimal"
                  pattern="-?\d+(\.\d{1,2})?"
                  defaultValue={dispute.proposedAmount ?? ''}
                />
              </Field>
              <Problem error={resolve.error} />
              <div>
                <button className="button main" disabled={resolve.isPending}>
                  Send answer
                </button>
              </div>
            </form>
          ) : null}
        </Page>
      )}
    </Load>
  );
};

interface LedgerEntry {
  readonly date: string;
  readonly account: string;
  readonly debit: string;
  readonly credit: string;
  readonly memo: string;
}

export const LedgerPage = () => {
  const { today } = useSession();
  const [from, setFrom] = useState(`${today.slice(0, 4)}-01-01`);
  const [to, setTo] = useState(today);
  const range = `from=${from}&to=${to}`;
  return (
    <Page
      title="Ledger"
      lead="Every entry from paid runs and write-offs. Entries are only ever added."
      actions={
        <>
          <Field label="From">
            <input
              type="date"
              value={from}
              max={to}
              onChange={(event) => event.target.value && setFrom(event.target.value)}
            />
          </Field>
          <Field label="To">
            <input
              type="date"
              value={to}
              min={from}
              onChange={(event) => event.target.value && setTo(event.target.value)}
            />
          </Field>
          <ExportLink href={`/ledger/file?${range}`} />
        </>
      }
    >
      <Load<LedgerEntry[]> path={`/ledger?${range}`}>
        {(rows) => {
          const sum = (key: 'debit' | 'credit'): string =>
            rows.reduce((total, row) => total.plus(row[key]), dec(0)).toFixed(2);
          return (
            <Table
              label="Ledger entries"
              empty="No entries in this time."
              rows={rows.map((row, index) => ({ ...row, key: String(index) }))}
              rowKey={(row) => row.key}
              columns={[
                { name: 'Date', show: (row) => showDate(row.date) },
                { name: 'Account', show: (row) => row.account },
                { name: 'For', show: (row) => row.memo },
                {
                  name: 'Debit',
                  number: true,
                  show: (row) => (Number(row.debit) ? <Money value={row.debit} /> : ''),
                },
                {
                  name: 'Credit',
                  number: true,
                  show: (row) => (Number(row.credit) ? <Money value={row.credit} /> : ''),
                },
              ]}
              foot={
                <tr>
                  <td colSpan={3}>Total</td>
                  <td className="number">
                    <Money value={sum('debit')} />
                  </td>
                  <td className="number">
                    <Money value={sum('credit')} />
                  </td>
                </tr>
              }
            />
          );
        }}
      </Load>
    </Page>
  );
};
