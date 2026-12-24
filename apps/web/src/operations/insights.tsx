import type { ProductLine } from '@pmc/domain';
import { formatMoney } from '@pmc/domain';
import { useNavigate } from 'react-router';
import { LINE_NAMES } from '../ui/format.js';
import { Ledger, Load, Money, Page, Section } from '../ui/ui.js';

interface Data {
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

const monthName = (month: string): string =>
  new Date(`${month}-15T00:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    timeZone: 'UTC',
  });

/** One measure over time, so one color and no legend. Each bar carries its exact value. */
const MonthBars = ({ rows }: { readonly rows: Data['paidByMonth'] }) => {
  const [width, height, base] = [640, 220, 190];
  const top = Math.max(1, ...rows.map((row) => Number(row.paid)));
  const slot = width / Math.max(1, rows.length);
  const last = rows.length - 1;
  return (
    <svg
      className="bars"
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label="Commission paid each month"
    >
      <line x1="0" x2={width} y1={base} y2={base} />
      {rows.map((row, index) => {
        const tall = (Number(row.paid) / top) * (base - 24);
        const x = index * slot;
        const wide = Math.min(28, slot - 6);
        const left = x + (slot - wide) / 2;
        return (
          <g key={row.month} tabIndex={0}>
            <title>{`${monthName(row.month)} ${row.month.slice(0, 4)}: ${formatMoney(row.paid)}`}</title>
            <rect x={x} y="0" width={slot} height={base} style={{ fill: 'transparent' }} />
            <rect x={left} y={base - tall} width={wide} height={tall} rx={Math.min(4, tall)} />
            <text x={x + slot / 2} y={height - 10} textAnchor="middle">
              {monthName(row.month)}
            </text>
            {Number(row.paid) === top || index === last ? (
              <text x={x + slot / 2} y={base - tall - 8} textAnchor="middle">
                ${Math.round(Number(row.paid) / 1000)}k
              </text>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
};

export const InsightsPage = () => {
  const navigate = useNavigate();
  return (
    <Load<Data> path="/insights">
      {(data) => {
        const most = Math.max(1, ...data.premiumByLine.map((row) => Number(row.premium)));
        return (
          <Page title="Insights">
            <dl className="facts">
              <div>
                <dt>Active producers</dt>
                <dd>{data.totals.activeProducers}</dd>
              </div>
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
            </dl>
            <div className="two">
              <Section title="Commission paid each month">
                <MonthBars rows={data.paidByMonth} />
                <details>
                  <summary>Show as a table</summary>
                  <Ledger
                    label="Paid each month"
                    empty=""
                    rows={data.paidByMonth}
                    rowKey={(row) => row.month}
                    columns={[
                      { name: 'Month', show: (row) => row.month },
                      { name: 'Paid', number: true, show: (row) => <Money value={row.paid} /> },
                    ]}
                  />
                </details>
              </Section>
              <Section title="Premium in force by line">
                <ul className="stack">
                  {data.premiumByLine.map((row) => (
                    <li key={row.line} className="stack tight">
                      <span className="row between">
                        <span>{LINE_NAMES[row.line]}</span>
                        <Money value={row.premium} />
                      </span>
                      <span
                        aria-hidden
                        style={{
                          height: 10,
                          borderRadius: '0 4px 4px 0',
                          background: 'var(--brand)',
                          width: `${(Number(row.premium) / most) * 100}%`,
                        }}
                      />
                    </li>
                  ))}
                </ul>
              </Section>
            </div>
            <Section title="Most premium sold this year">
              <Ledger
                label="Top producers"
                empty="No sales this year."
                rows={data.topProducers}
                rowKey={(row) => row.id}
                open={(row) => void navigate(`/producers/${row.id}`)}
                columns={[
                  { name: 'Producer', show: (row) => row.name },
                  {
                    name: 'Premium sold',
                    number: true,
                    show: (row) => <Money value={row.premium} />,
                  },
                  {
                    name: 'Earned this year',
                    number: true,
                    show: (row) => <Money value={row.earned} />,
                  },
                ]}
              />
            </Section>
          </Page>
        );
      }}
    </Load>
  );
};
