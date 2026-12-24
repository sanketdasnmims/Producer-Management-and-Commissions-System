import { usePageLabel, useSettings } from '../settings.js';
import {
  Drawer,
  Field,
  Load,
  Money,
  Page,
  Pills,
  Problem,
  Section,
  StatementDrawer,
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
import { useNavigate, useSearchParams } from 'react-router';
import { formatMoney } from '@pmc/domain';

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

interface AdvanceStep {
  readonly date: string;
  readonly what: string;
  readonly amount: string;
  readonly balance: string;
}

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

const SHOWS = [
  { key: 'statements', label: 'Statements' },
  { key: 'lines', label: 'Every line' },
  { key: 'advances', label: 'Advances' },
] as const;

export const PayPage = () => {
  const [params, setParams] = useSearchParams();
  const show = SHOWS.find((item) => item.key === params.get('show'))?.key ?? 'statements';
  const [open, setOpen] = useState<Line | null>(null);
  const [statementId, setStatement] = useState<string | null>(null);
  const [advance, setAdvance] = useState<Advance | null>(null);
  const title = usePageLabel('pay');
  const { statement } = useSettings();
  return (
    <Page title={title}>
      <Pills
        label="Show"
        value={show}
        choose={(key) => setParams({ show: key }, { replace: true })}
        options={SHOWS}
      />
      {show === 'statements' ? (
        <Load<Payment[]> path="/me/statements">
          {(statements) => (
            <Section title="Statements">
              <Table
                label="Statements"
                empty="Your first statement appears after your first payment."
                rows={statements}
                rowKey={(row) => row.id}
                open={(row) => setStatement(row.id)}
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
      ) : null}
      {show === 'lines' ? (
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
      ) : null}
      {show === 'advances' ? (
        <Load<Advance[]> path="/me/advances">
          {(advances) => (
            <Section title="Advances still to repay">
              <Table
                label="Advances"
                empty="You owe no advances."
                rows={advances}
                rowKey={(item) => item.id}
                open={setAdvance}
                columns={[
                  { name: 'Policy', show: (item) => item.policyNumber },
                  {
                    name: 'How it is repaid',
                    show: (item) =>
                      item.pausedUntil
                        ? `Paused until ${showDate(item.pausedUntil)}`
                        : !item.fromOtherPay
                          ? 'From commission on this policy as premium comes in'
                          : item.perRun
                            ? `The policy ended, so up to ${formatMoney(item.perRun)} from each payment`
                            : `The policy ended, so up to ${Number(item.recoveryPct)}% of other pay`,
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
          )}
        </Load>
      ) : null}
      {statementId ? (
        <StatementDrawer
          path={`/me/statements/${statementId}`}
          close={() => setStatement(null)}
          ask={(line) => {
            setStatement(null);
            setOpen(line);
          }}
        />
      ) : null}
      {advance ? (
        <Drawer title={`Advance on ${advance.policyNumber}`} close={() => setAdvance(null)}>
          <Load<AdvanceStep[]> path={`/me/advances/${advance.id}/history`}>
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
                  {
                    name: 'Owed after',
                    number: true,
                    show: (step) => <Money value={step.balance} />,
                  },
                ]}
              />
            )}
          </Load>
        </Drawer>
      ) : null}
      {open ? <LineDrawer line={open} close={() => setOpen(null)} /> : null}
    </Page>
  );
};
