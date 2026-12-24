import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { post } from '../api.js';
import type { Advance, Dispute, Line, Payment } from '../types.js';
import { kindName, showDate } from '../ui/format.js';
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
  Trace,
} from '../ui/ui.js';

const LineDrawer = ({ line, close }: { readonly line: Line; readonly close: () => void }) => {
  const client = useQueryClient();
  const navigate = useNavigate();
  const ask = useMutation({
    mutationFn: (question: string) => post<Dispute>('/me/disputes', { lineId: line.id, question }),
    onSuccess: async (dispute) => {
      await client.invalidateQueries();
      await navigate(`/questions/${dispute.id}`);
    },
  });
  return (
    <Drawer title={line.policyNumber ?? kindName(line.kind)} close={close}>
      <p>
        {kindName(line.kind)} of{' '}
        <strong>
          <Money value={line.amount} />
        </strong>
        , earned {showDate(line.earnedOn)}
        {line.sellerName && line.sellerName !== line.partyName
          ? `, sold by ${line.sellerName}`
          : ''}
        .
      </p>
      {line.holdReason ? <p className="note hold">Held: {line.holdReason}</p> : null}
      <h3>How it was worked out</h3>
      <Trace steps={line.trace} />
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          ask.mutate(String(new FormData(event.currentTarget).get('question')));
        }}
      >
        <Field
          label="Something look wrong?"
          hint="You get an answer now. If it does not settle it, a person takes over."
        >
          <textarea
            name="question"
            rows={3}
            required
            minLength={3}
            placeholder="My rate should be 82%"
          />
        </Field>
        <Problem error={ask.error} />
        <div>
          <button className="button main" disabled={ask.isPending}>
            Ask about this line
          </button>
        </div>
      </form>
    </Drawer>
  );
};

export const PayPage = () => {
  const [open, setOpen] = useState<Line | null>(null);
  return (
    <Page title="Pay">
      <Load<Line[]> path="/me/lines">
        {(lines) => (
          <Section title="Every line">
            <Ledger
              label="Commission lines"
              empty="Your first commission will show here after your first sale."
              rows={lines}
              rowKey={(line) => line.id}
              open={setOpen}
              columns={[
                { name: 'Policy', show: (line) => line.policyNumber ?? 'No policy' },
                { name: 'What', show: (line) => kindName(line.kind) },
                { name: 'Product', show: (line) => line.product },
                { name: 'Earned', show: (line) => showDate(line.earnedOn) },
                {
                  name: 'Status',
                  show: (line) =>
                    line.holdReason ? (
                      <Tag tone="wait">Held</Tag>
                    ) : line.runId ? (
                      <Tag tone="good">In a payment</Tag>
                    ) : (
                      <Tag tone="plain">Next payment</Tag>
                    ),
                },
                { name: 'Amount', number: true, show: (line) => <Money value={line.amount} /> },
              ]}
            />
          </Section>
        )}
      </Load>
      <Load<Advance[]> path="/me/advances">
        {(advances) =>
          advances.length > 0 ? (
            <Section title="Advances still to repay">
              <Ledger
                label="Advances"
                empty=""
                rows={advances}
                rowKey={(advance) => advance.id}
                columns={[
                  { name: 'Policy', show: (item) => item.policyNumber },
                  {
                    name: 'How it is repaid',
                    show: (item) =>
                      item.policyStatus === 'ENDED'
                        ? `The policy ended, so up to ${Number(item.recoveryPct)}% of other pay`
                        : 'From commission on this policy as premium comes in',
                  },
                  {
                    name: 'Advanced',
                    number: true,
                    show: (item) => <Money value={item.advanced} />,
                  },
                  {
                    name: 'Still owed',
                    number: true,
                    show: (item) => <Money value={item.balance} />,
                  },
                ]}
              />
            </Section>
          ) : null
        }
      </Load>
      <Load<Payment[]> path="/me/statements">
        {(statements) => (
          <Section title="Statements">
            <Ledger
              label="Statements"
              empty="Your first statement appears after your first payment."
              rows={statements}
              rowKey={(row) => row.id}
              columns={[
                { name: 'Period to', show: (row) => showDate(row.periodEnd) },
                {
                  name: 'Carried in',
                  number: true,
                  show: (row) => <Money value={row.openingBalance} />,
                },
                {
                  name: 'Earned less repaid',
                  number: true,
                  show: (row) => <Money value={row.activity} />,
                },
                {
                  name: 'Paid',
                  number: true,
                  show: (row) => (
                    <strong>
                      <Money value={row.paid} />
                    </strong>
                  ),
                },
                {
                  name: 'Carried forward',
                  number: true,
                  show: (row) => <Money value={row.closingBalance} />,
                },
                { name: 'Note', show: (row) => row.holdReason ?? '' },
              ]}
            />
          </Section>
        )}
      </Load>
      {open ? <LineDrawer line={open} close={() => setOpen(null)} /> : null}
    </Page>
  );
};
