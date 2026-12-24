import { usePageLabel, useSettings } from '../settings.js';
import {
  Drawer,
  Field,
  Load,
  Money,
  Page,
  Problem,
  Section,
  Table,
  Tag,
  Trace,
  kindName,
  post,
  showDate,
  type Advance,
  type Dispute,
  type Line,
  type Payment,
} from '@pmc/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { useNavigate } from 'react-router';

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

const STATEMENT: Record<string, (row: Payment) => ReactNode> = {
  opening: (row) => <Money value={row.openingBalance} />,
  activity: (row) => <Money value={row.activity} />,
  paid: (row) => (
    <strong>
      <Money value={row.paid} />
    </strong>
  ),
  closing: (row) => <Money value={row.closingBalance} />,
  note: (row) => row.holdReason ?? '',
};

export const PayPage = () => {
  const [open, setOpen] = useState<Line | null>(null);
  const title = usePageLabel('pay');
  const { statement } = useSettings();
  return (
    <Page title={title}>
      <Load<Line[]> path="/me/lines">
        {(lines) => (
          <Section title="Every line">
            <Table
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
              <Table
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
            <Table
              label="Statements"
              empty="Your first statement appears after your first payment."
              rows={statements}
              rowKey={(row) => row.id}
              columns={[
                { name: 'Period to', show: (row) => showDate(row.periodEnd) },
                ...statement.columns
                  .filter((column) => column.visible)
                  .map((column) => ({
                    name: column.label,
                    number: column.key !== 'note',
                    show: STATEMENT[column.key] ?? (() => null),
                  })),
              ]}
            />
            {statement.footnote ? <p className="quiet small">{statement.footnote}</p> : null}
          </Section>
        )}
      </Load>
      {open ? <LineDrawer line={open} close={() => setOpen(null)} /> : null}
    </Page>
  );
};
