import {
  Details,
  Drawer,
  Field,
  FormDrawer,
  Load,
  Money,
  Problem,
  type Producer,
  Table,
  plural,
  post,
  showDate,
  useSession,
  useToast,
  authorityName,
} from '@pmc/ui';
import { addMonths } from '@pmc/domain';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { ProducerRow } from './producers.js';

interface Ending {
  readonly appointments: { readonly state: string; readonly lineOfAuthority: string }[];
  readonly policies: number;
  readonly premium: string;
  readonly held: string;
  readonly waiting: string;
  readonly owed: string;
  readonly agreements: string;
  readonly vesting: { readonly pct: number; readonly years: number; readonly hasScale: boolean };
  readonly team: { readonly id: string; readonly name: string }[];
}

/** FIX-08: what ending a contract touches, before anyone confirms it. */
export const EndingDrawer = ({
  producer,
  close,
}: {
  readonly producer: Producer;
  readonly close: () => void;
}) => {
  const { today } = useSession();
  const [moving, setMoving] = useState(false);
  if (moving) return <TransferDrawer producer={producer} close={() => setMoving(false)} />;
  return (
    <FormDrawer
      title={`End ${producer.name}'s contract`}
      button="End the contract"
      close={close}
      wide
      save={async (form) => {
        await post(`/producers/${producer.id}/ending`, {
          endsOn: form.text('endsOn'),
          reason: form.text('reason'),
          forCause: form.checked('forCause'),
          renewals: form.text('renewals'),
        });
        return 'The contract is set to end, and they were told';
      }}
    >
      <Load<Ending> path={`/producers/${producer.id}/ending`}>
        {(ending) => (
          <>
            <Details
              rows={[
                [
                  'Appointments that end',
                  ending.appointments
                    .map(
                      (item) =>
                        `${item.state} ${authorityName(item.lineOfAuthority).toLowerCase()}`,
                    )
                    .join(', ') || 'None',
                ],
                [
                  'Policies in force',
                  <span key="p">
                    {ending.policies} with <Money value={ending.premium} /> of premium
                  </span>,
                ],
                ['Waiting to be paid', <Money key="w" value={ending.waiting} />],
                ['Held commission', <Money key="h" value={ending.held} />],
                ['Advances owed', <Money key="o" value={ending.owed} />],
                ['Loans and guarantees owed', <Money key="l" value={ending.agreements} />],
                [
                  'Renewals kept',
                  ending.vesting.hasScale
                    ? `${ending.vesting.pct}% after ${plural(ending.vesting.years, 'year')}. Less if it ends for cause.`
                    : 'All of them. Their contract has no vesting scale.',
                ],
                [
                  'People under them',
                  ending.team.map((person) => person.name).join(', ') || 'No one',
                ],
              ]}
            />
            <p className="quiet">
              Pay already earned is still paid. Advances owed are still collected from it.
              {ending.team.length > 0
                ? ' The people under them need a new upline. A task will remind you.'
                : ''}
            </p>
            {ending.policies > 0 ? (
              <div>
                <button type="button" className="button" onClick={() => setMoving(true)}>
                  Move their policies first
                </button>
              </div>
            ) : null}
          </>
        )}
      </Load>
      <div className="form-grid">
        <Field label="Last day">
          <input name="endsOn" type="date" required min={today} defaultValue={today} />
        </Field>
        <Field label="Renewal commission after that day">
          <select name="renewals">
            <option value="KEEP">Keep paying it</option>
            <option value="STOP">Stop it</option>
          </select>
        </Field>
      </div>
      <Field label="Reason" hint="Kept in history. The producer is told the date, not the reason.">
        <textarea name="reason" rows={2} required minLength={3} />
      </Field>
      <label className="check">
        <input type="checkbox" name="forCause" />
        For cause. Most states must be told why.
      </label>
      <p className="note hold">
        You can cancel this until the last day. After that, the appointments are ended with the
        states and cannot be brought back without new ones.
      </p>
    </FormDrawer>
  );
};

interface Preview {
  readonly policies: {
    readonly id: string;
    readonly number: string;
    readonly customer: string;
    readonly product: string;
    readonly state: string;
    readonly premium: string;
    readonly earned: string;
    readonly owed: string;
    readonly problems: string[];
  }[];
  readonly premium: string;
  readonly earnedLastYear: string;
  readonly owed: string;
  readonly notes: string[];
}

/** FIX-24: choose who takes over, see what moves and what it earns, then confirm. */
export const TransferDrawer = ({
  producer,
  close,
}: {
  readonly producer: Producer;
  readonly close: () => void;
}) => {
  const { today } = useSession();
  const client = useQueryClient();
  const toast = useToast();
  const [toId, setTo] = useState('');
  const [effectiveFrom, setFrom] = useState(addMonths(`${today.slice(0, 7)}-01`, 1));
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const preview = useMutation({
    mutationFn: () =>
      post<Preview>('/transfers/preview', {
        fromId: producer.id,
        toId,
        effectiveFrom,
        policyIds: null,
      }),
  });
  const move = useMutation({
    mutationFn: (reason: string) =>
      post<{ moved: number }>('/transfers', {
        fromId: producer.id,
        toId,
        effectiveFrom,
        reason,
        policyIds:
          left.size === 0
            ? null
            : preview.data?.policies.filter((row) => !left.has(row.id)).map((row) => row.id),
      }),
    onSuccess: async ({ moved }) => {
      toast(`${plural(moved, 'policy', 'policies')} moved`);
      close();
      await client.invalidateQueries();
    },
  });
  const data = preview.data;
  const count = (data?.policies.length ?? 0) - left.size;
  return (
    <Drawer title={`Move ${producer.name}'s policies`} close={close} wide>
      <div className="form-grid">
        <Field label="Who takes them over">
          <Load<ProducerRow[]> path="/producers">
            {(rows) => (
              <select
                value={toId}
                onChange={(event) => {
                  setTo(event.target.value);
                  preview.reset();
                }}
              >
                <option value="">Choose</option>
                {rows
                  .filter((row) => row.status === 'ACTIVE' && row.id !== producer.id)
                  .map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.name}
                    </option>
                  ))}
              </select>
            )}
          </Load>
        </Field>
        <Field label="From">
          <input
            type="date"
            value={effectiveFrom}
            onChange={(event) => {
              setFrom(event.target.value);
              preview.reset();
            }}
          />
        </Field>
      </div>
      <Problem error={preview.error} />
      {!data ? (
        <div>
          <button
            type="button"
            className="button main"
            disabled={!toId || preview.isPending}
            onClick={() => preview.mutate()}
          >
            See what moves
          </button>
        </div>
      ) : (
        <>
          <Details
            rows={[
              ['Policies in force', data.policies.length],
              ['Premium', <Money key="p" value={data.premium} />],
              ['Commission in the last 12 months', <Money key="e" value={data.earnedLastYear} />],
              ['Advances still owed on them', <Money key="o" value={data.owed} />],
            ]}
          />
          <ul className="stack tight">
            {data.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
          <Table
            label="Policies that move"
            empty="They have no policy in force."
            rows={data.policies}
            rowKey={(row) => row.id}
            columns={[
              {
                name: 'Move',
                show: (row) => (
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={!left.has(row.id)}
                      onChange={() => {
                        const next = new Set(left);
                        if (!next.delete(row.id)) next.add(row.id);
                        setLeft(next);
                      }}
                    />
                    {row.number}
                  </label>
                ),
              },
              { name: 'Customer', show: (row) => row.customer },
              { name: 'Product', show: (row) => `${row.product}, ${row.state}` },
              {
                name: 'Cleared to sell it',
                show: (row) =>
                  row.problems.length === 0 ? 'Yes' : `No: ${row.problems.join(' ')}`,
              },
              { name: 'Premium', number: true, show: (row) => <Money value={row.premium} /> },
            ]}
          />
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault();
              move.mutate(String(new FormData(event.currentTarget).get('reason')));
            }}
          >
            <Field label="Reason">
              <textarea name="reason" rows={2} required minLength={3} />
            </Field>
            <Problem error={move.error} />
            <div>
              <button className="button main" disabled={count === 0 || move.isPending}>
                Move {plural(count, 'policy', 'policies')} from {showDate(effectiveFrom)}
              </button>
            </div>
          </form>
        </>
      )}
    </Drawer>
  );
};
