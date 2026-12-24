import { formatMoney } from '@pmc/domain';
import {
  Figure,
  Load,
  Money,
  Page,
  PairBars,
  Section,
  Spark,
  Table,
  Tag,
  type WorkItem,
  plural,
} from '@pmc/ui';
import { Link, useNavigate } from 'react-router';
import type { Debt } from './balances.js';

interface Compared {
  readonly value: string;
  readonly change: string | null;
}
interface Home {
  readonly paid: Compared;
  readonly paidByMonth: { readonly month: string; readonly amount: string }[];
  readonly onboarding: number;
  readonly producers: number;
  readonly premium: Compared;
  readonly issued: Compared;
  readonly writing: Compared;
  readonly insurance: number;
  readonly licenses: number;
  readonly education: number;
  readonly debt: string;
  readonly advanced: string;
  readonly held: string;
  readonly heldPolicies: number;
  readonly momentum: {
    readonly id: string;
    readonly name: string;
    readonly now: string;
    readonly before: string;
  }[];
  readonly debts: Debt[];
}

export const HomePage = () => {
  const navigate = useNavigate();
  return (
    <Load<Home> path="/home">
      {(home) => (
        <Page
          title="Home"
          actions={
            <Link className="button" to="/production/insights">
              Open insights
            </Link>
          }
        >
          <div className="figures">
            <Figure
              label="Paid last month"
              value={<Money value={home.paid.value} />}
              change={home.paid.change}
              note={home.paid.change ? 'on the month before' : 'in paid runs'}
              to="/production/runs"
            >
              <Spark label="Commission paid each month" rows={home.paidByMonth} />
            </Figure>
            <Figure
              label="Premium sold this year"
              value={<Money value={home.premium.value} />}
              change={home.premium.change}
              note="on the same days last year"
              to="/production/insights"
            />
            <Figure
              label="Policies sold, 30 days"
              value={home.issued.value}
              change={home.issued.change}
              note="on the 30 days before"
              to="/production/policies"
            />
            <Figure
              label="Producers selling"
              value={home.writing.value}
              change={home.writing.change}
              note={`in 6 months, of ${home.producers} active`}
              to="/production/producers"
            />
            <Figure
              label="In onboarding"
              value={home.onboarding}
              note="open applications"
              to="/production/onboarding"
            />
            <Figure
              label="Licenses ending"
              value={home.licenses}
              note="within 90 days"
              to="/production/expiring"
            />
            <Figure
              label="E&O cover ending"
              value={home.insurance}
              note="within 90 days"
              to="/production/expiring?kind=INSURANCE"
            />
            <Figure
              label="Short of education"
              value={home.education}
              note="producers with hours to finish"
              to="/production/education"
            />
            <Figure
              label="Held commission"
              value={<Money value={home.held} />}
              note={`on ${plural(home.heldPolicies, 'policy', 'policies')}`}
              to="/production/held"
            />
            <Figure
              label="Advances owed"
              value={<Money value={home.debt} />}
              note={`of ${formatMoney(home.advanced)} paid early`}
              to="/production/debt"
            />
          </div>
          <Section
            title="Do first"
            icon="tasks"
            actions={<Link to="/production/tasks">All tasks</Link>}
          >
            <Load<WorkItem[]> path="/work-items">
              {(items) => (
                <Table
                  label="Tasks"
                  empty="Nothing is waiting."
                  rows={items.slice(0, 5)}
                  rowKey={(item) => item.id}
                  open={(item) => void navigate(`/production/tasks?open=${item.id}`)}
                  columns={[
                    { name: 'Task', show: (item) => item.title },
                    { name: 'Why now', show: (item) => item.why },
                    {
                      name: 'With',
                      show: (item) => item.assignee ?? <span className="quiet">No one yet</span>,
                    },
                  ]}
                />
              )}
            </Load>
          </Section>
          <div className="even">
            <Section title="Who is selling" icon="chart" about="Premium, by producer">
              {home.momentum.length === 0 ? (
                <p className="quiet">No sales in the last 12 months.</p>
              ) : (
                <PairBars
                  now="Last 6 months"
                  before="6 months before"
                  rows={home.momentum.map((row) => ({ ...row, key: row.id, label: row.name }))}
                />
              )}
            </Section>
            <Section
              title="Who owes most"
              icon="scale"
              actions={<Link to="/production/debt">All debt</Link>}
            >
              <Table
                label="Debt"
                empty="No one owes an advance."
                rows={home.debts.slice(0, 6)}
                rowKey={(row) => row.id}
                open={(row) => void navigate(`/production/producers/${row.id}/pay/advances`)}
                columns={[
                  { name: 'Producer', show: (row) => row.name },
                  {
                    name: 'Risk',
                    show: (row) =>
                      Number(row.unsecured) > 0 ? (
                        <Tag tone="bad">Policy ended</Tag>
                      ) : (
                        <Tag tone="plain">Covered by premium</Tag>
                      ),
                  },
                  { name: 'Owed', number: true, show: (row) => <Money value={row.owed} /> },
                ]}
              />
            </Section>
          </div>
        </Page>
      )}
    </Load>
  );
};
