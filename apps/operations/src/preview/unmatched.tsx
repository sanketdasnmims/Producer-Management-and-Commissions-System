import {
  Drawer,
  Field,
  Load,
  Money,
  Page,
  Pills,
  Problem,
  Table,
  Tag,
  showDate,
  useAct,
  words,
} from '@pmc/ui';
import { useState } from 'react';

interface UnmatchedEvent {
  readonly id: string;
  readonly sourceEventId: string;
  readonly policyNumber: string;
  readonly kind: string;
  readonly amount: string;
  readonly date: string;
  readonly status: 'SUSPENSE' | 'CORRECTED' | 'DISMISSED';
  readonly resolvedBy: string | null;
  readonly resolvedAt: string | null;
  readonly resolution: string | null;
}

/** TXN-10: match an event to the right policy, or close it with a reason. */
export const RepairForm = ({ id, done }: { readonly id: string; readonly done: () => void }) => {
  const act = useAct(done);
  const [action, setAction] = useState<'MATCH' | 'DISMISS'>('MATCH');
  return (
    <Load<UnmatchedEvent[]> path="/unmatched">
      {(events) => {
        const event = events.find((item) => item.id === id);
        if (!event) return <p>This event has already been dealt with.</p>;
        return (
          <form
            className="stack"
            onSubmit={(submit) => {
              submit.preventDefault();
              const form = new FormData(submit.currentTarget);
              const text = (name: string): string => {
                const value = form.get(name);
                return typeof value === 'string' ? value.trim() : '';
              };
              act.mutate({
                path: `/unmatched/${id}`,
                said: action === 'MATCH' ? 'Matched, and commission worked out' : 'Dismissed',
                body:
                  action === 'DISMISS'
                    ? { action, reason: text('reason') }
                    : {
                        action,
                        policyNumber: text('policyNumber'),
                        date: text('date'),
                        ...(event.kind === 'ENDED' ? {} : { amount: text('amount') }),
                      },
              });
            }}
          >
            <Pills
              label="What to do"
              value={action}
              choose={setAction}
              options={[
                { key: 'MATCH', label: 'Match to a policy' },
                { key: 'DISMISS', label: 'Dismiss' },
              ]}
            />
            {action === 'MATCH' ? (
              <div className="form-grid">
                <Field label="Policy number">
                  <input name="policyNumber" required defaultValue={event.policyNumber} />
                </Field>
                {event.kind === 'ENDED' ? null : (
                  <Field label="Amount">
                    <input
                      name="amount"
                      inputMode="decimal"
                      required
                      pattern="\d+(\.\d{1,2})?"
                      defaultValue={event.amount}
                    />
                  </Field>
                )}
                <Field label="Date">
                  <input name="date" type="date" required defaultValue={event.date} />
                </Field>
              </div>
            ) : (
              <Field label="Reason">
                <textarea name="reason" rows={2} required minLength={3} />
              </Field>
            )}
            <Problem error={act.error} />
            <div>
              <button className="button main" disabled={act.isPending}>
                {action === 'MATCH' ? 'Match and post' : 'Dismiss event'}
              </button>
            </div>
            <p className="quiet small">
              The first event stays as it arrived. A correction is recorded next to it.
            </p>
          </form>
        );
      }}
    </Load>
  );
};

export const UnmatchedPage = () => {
  const [show, setShow] = useState<'SUSPENSE' | 'DONE'>('SUSPENSE');
  const [open, setOpen] = useState<UnmatchedEvent | null>(null);
  return (
    <Page
      title="Unmatched events"
      lead="Premium and policy events that did not fit any open policy."
    >
      <Load<UnmatchedEvent[]> path="/unmatched">
        {(events) => {
          const waiting = events.filter((event) => event.status === 'SUSPENSE');
          const done = events.filter((event) => event.status !== 'SUSPENSE');
          return (
            <>
              <Pills
                label="Status"
                value={show}
                choose={setShow}
                options={[
                  { key: 'SUSPENSE', label: 'Waiting', count: waiting.length },
                  { key: 'DONE', label: 'Dealt with', count: done.length },
                ]}
              />
              <Table
                label="Unmatched events"
                empty={
                  show === 'SUSPENSE' ? 'Every event has found its policy.' : 'Nothing here yet.'
                }
                rows={show === 'SUSPENSE' ? waiting : done}
                rowKey={(event) => event.id}
                open={setOpen}
                columns={[
                  { name: 'Event', show: (event) => event.sourceEventId },
                  { name: 'Policy number sent', show: (event) => event.policyNumber },
                  { name: 'What', show: (event) => words(event.kind) },
                  { name: 'Date', show: (event) => showDate(event.date) },
                  {
                    name: 'Status',
                    show: (event) =>
                      event.status === 'SUSPENSE' ? (
                        <Tag tone="wait">Waiting</Tag>
                      ) : (
                        <Tag tone={event.status === 'CORRECTED' ? 'good' : 'plain'}>
                          {event.status === 'CORRECTED' ? 'Matched' : 'Dismissed'}
                        </Tag>
                      ),
                  },
                  { name: 'Amount', number: true, show: (event) => <Money value={event.amount} /> },
                ]}
              />
            </>
          );
        }}
      </Load>
      {open ? (
        <Drawer title={`Event ${open.sourceEventId}`} close={() => setOpen(null)}>
          {open.status === 'SUSPENSE' ? (
            <RepairForm id={open.id} done={() => setOpen(null)} />
          ) : (
            <p>
              {open.resolution}, by {open.resolvedBy} on {showDate(open.resolvedAt)}.
            </p>
          )}
        </Drawer>
      ) : null}
    </Page>
  );
};
