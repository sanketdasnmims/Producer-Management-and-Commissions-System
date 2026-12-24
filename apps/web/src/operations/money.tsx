import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { api, post } from '../api.js';
import { useCan, useSession } from '../session/session.js';
import type { Advance, Dispute, Line, Payment, Policy, Run } from '../types.js';
import { Conversation, DisputeStatus } from '../ui/dispute.js';
import { plural, showDate, words } from '../ui/format.js';
import { PolicyLedger } from '../ui/policies.js';
import {
  Drawer,
  Field,
  Ledger,
  Load,
  Money,
  Page,
  Problem,
  Section,
  Tag,
  useToast,
} from '../ui/ui.js';
import { LineLedger } from './producers.js';

export const PoliciesPage = () => {
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<Policy | null>(null);
  return (
    <Page
      title="Policies"
      actions={
        <input
          className="search"
          type="search"
          aria-label="Find a policy or customer"
          placeholder="Policy or customer"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      }
    >
      <Load<Policy[]> path={`/policies?search=${encodeURIComponent(search)}`}>
        {(policies) => <PolicyLedger policies={policies} open={setOpen} />}
      </Load>
      {open ? (
        <Drawer title={open.number} close={() => setOpen(null)}>
          <p>
            {open.product} for {open.customer}, sold {showDate(open.saleDate)}.
          </p>
          <Load<Line[]> path={`/lines?policyId=${open.id}`}>
            {(lines) => <LineLedger lines={lines} showParty />}
          </Load>
        </Drawer>
      ) : null}
    </Page>
  );
};

const RunTag = ({ status }: { readonly status: Run['status'] }) => (
  <Tag tone={status === 'PAID' ? 'good' : 'wait'}>
    {{ PREPARED: 'Needs approval', APPROVED: 'Ready to pay', PAID: 'Paid' }[status]}
  </Tag>
);

export const RunsPage = () => {
  const can = useCan();
  const { today } = useSession();
  const navigate = useNavigate();
  const client = useQueryClient();
  const prepare = useMutation({
    mutationFn: (body: object) => post<{ id: string }>('/runs', body),
    onSuccess: async ({ id }) => {
      await client.invalidateQueries();
      await navigate(`/runs/${id}`);
    },
  });
  return (
    <Page title="Payment runs" lead="One person prepares, another approves, and Finance pays.">
      {can('runs.prepare') ? (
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
      ) : null}
      <Problem error={prepare.error} />
      <Load<Run[]> path="/runs">
        {(runs) => (
          <Ledger
            label="Runs"
            empty="No runs yet."
            rows={runs}
            rowKey={(run) => run.id}
            open={(run) => void navigate(`/runs/${run.id}`)}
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
      <Load<Advance[]> path="/advances">
        {(advances) => (
          <Section title="Advances still owed">
            <Ledger
              label="Advances"
              empty="No advances are owed."
              rows={advances}
              rowKey={(row) => row.id}
              columns={[
                { name: 'Producer', show: (row) => row.partyName },
                { name: 'Policy', show: (row) => row.policyNumber },
                {
                  name: 'Recovery',
                  show: (row) =>
                    row.policyStatus === 'ENDED'
                      ? `${Number(row.recoveryPct)}% of other pay`
                      : 'As premium comes in',
                },
                { name: 'Advanced', number: true, show: (row) => <Money value={row.advanced} /> },
                { name: 'Owed', number: true, show: (row) => <Money value={row.balance} /> },
              ]}
            />
          </Section>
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
  const can = useCan();
  const toast = useToast();
  const navigate = useNavigate();
  const client = useQueryClient();
  const act = useMutation({
    mutationFn: ({ method, path }: { method: 'POST' | 'DELETE'; path: string; said: string }) =>
      api(method, `/runs/${id}${path}`),
    onSuccess: async (_, { said, method }) => {
      toast(said);
      if (method === 'DELETE') await navigate('/runs');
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
          actions={
            <>
              <RunTag status={run.status} />
              {run.status === 'PREPARED' && can('runs.prepare') ? (
                <button
                  className="button"
                  onClick={() => act.mutate({ method: 'DELETE', path: '', said: 'Run discarded' })}
                >
                  Discard run
                </button>
              ) : null}
              {run.status === 'PREPARED' && can('runs.approve') ? (
                <button
                  className="button main"
                  onClick={() =>
                    act.mutate({ method: 'POST', path: '/approve', said: 'Run approved' })
                  }
                >
                  Approve run
                </button>
              ) : null}
              {run.status === 'APPROVED' && can('runs.pay') ? (
                <button
                  className="button main"
                  onClick={() => act.mutate({ method: 'POST', path: '/pay', said: 'Run paid' })}
                >
                  Pay run
                </button>
              ) : null}
              {run.status === 'PAID' && can('runs.pay') ? (
                <a className="button" href={`/api/runs/${id}/payment-file`}>
                  Download payment file
                </a>
              ) : null}
            </>
          }
        >
          <Problem error={act.error} />
          <Ledger
            label="Payments"
            empty="No one has anything to pay in this period."
            rows={payments}
            rowKey={(row) => row.id}
            columns={[
              { name: 'Producer', show: (row) => row.partyName },
              {
                name: 'Look at',
                show: (row) => (
                  <>
                    {row.holdReason ? <Tag tone="wait">Held: {row.holdReason}</Tag> : null}
                    {row.unusual ? <span className="hold">{row.unusual}</span> : null}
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
          {journal.length > 0 ? (
            <Section title="Ledger entries">
              <Ledger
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
          <Ledger
            label="Pay questions"
            empty="No one has asked about a payment."
            rows={disputes}
            rowKey={(row) => row.id}
            open={(row) => void navigate(`/disputes/${row.id}`)}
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
  const can = useCan();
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
          actions={<DisputeStatus dispute={dispute} />}
        >
          <Conversation dispute={dispute} />
          {dispute.status === 'WITH_PERSON' && can('disputes.work') ? (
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
