import type { ProductLine } from '@pmc/domain';
import {
  LINE_NAMES,
  Load,
  Meters,
  Money,
  MonthBars,
  Page,
  Section,
  Table,
  type WorkItem,
} from '@pmc/ui';
import { formatMoney } from '@pmc/domain';
import { Link, useNavigate } from 'react-router';
import { type Funnel, FunnelMeters } from './onboarding.js';

interface Insights {
  readonly paidByMonth: { readonly month: string; readonly paid: string }[];
  readonly premiumByLine: { readonly line: ProductLine; readonly premium: string }[];
  readonly topProducers: {
    readonly id: string;
    readonly name: string;
    readonly premium: string;
    readonly earned: string;
  }[];
  readonly totals: {
    readonly advancesOwed: string;
    readonly held: string;
    readonly unpaid: string;
    readonly activeProducers: number;
  };
}

export const DashboardPage = () => {
  const navigate = useNavigate();
  return (
    <Load<Insights> path="/insights">
      {(data) => (
        <Page title="Home">
          <dl className="facts large">
            <div>
              <dt>Ready for the next runs</dt>
              <dd>
                <Money value={data.totals.unpaid} />
              </dd>
            </div>
            <div>
              <dt>Held</dt>
              <dd>
                <Money value={data.totals.held} />
              </dd>
            </div>
            <div>
              <dt>Advances owed</dt>
              <dd>
                <Money value={data.totals.advancesOwed} />
              </dd>
            </div>
            <div>
              <dt>Active producers</dt>
              <dd>{data.totals.activeProducers}</dd>
            </div>
          </dl>
          <div className="two">
            <Section title="Do first" actions={<Link to="/production/tasks">All tasks</Link>}>
              <Load<WorkItem[]> path="/work-items">
                {(items) => (
                  <Table
                    label="Tasks"
                    empty="Nothing is waiting."
                    rows={items.slice(0, 4)}
                    rowKey={(item) => item.id}
                    open={() => void navigate('/production/tasks')}
                    columns={[
                      { name: 'Task', show: (item) => item.title },
                      { name: 'Why now', show: (item) => item.why },
                    ]}
                  />
                )}
              </Load>
            </Section>
            <Section
              title="Onboarding"
              actions={<Link to="/production/onboarding">Applications</Link>}
            >
              <Load<Funnel> path="/onboarding/funnel">
                {(funnel) => <FunnelMeters funnel={funnel} />}
              </Load>
            </Section>
          </div>
          <div className="two">
            <Section title="Commission paid each month">
              <MonthBars
                label="Commission paid each month"
                rows={data.paidByMonth.map((row) => ({ month: row.month, amount: row.paid }))}
              />
            </Section>
            <Section title="Premium in force">
              <Meters
                rows={data.premiumByLine.map((row) => ({
                  label: LINE_NAMES[row.line],
                  value: Number(row.premium),
                  text: formatMoney(row.premium),
                }))}
              />
            </Section>
          </div>
          <Section title="Most premium sold this year">
            <Table
              label="Top producers"
              empty="No sales this year."
              rows={data.topProducers}
              rowKey={(row) => row.id}
              open={(row) => void navigate(`/production/producers/${row.id}/overview`)}
              columns={[
                { name: 'Producer', show: (row) => row.name },
                {
                  name: 'Premium sold',
                  number: true,
                  show: (row) => <Money value={row.premium} />,
                },
                { name: 'Earned', number: true, show: (row) => <Money value={row.earned} /> },
              ]}
            />
          </Section>
        </Page>
      )}
    </Load>
  );
};
