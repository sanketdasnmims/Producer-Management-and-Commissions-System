import { type ProductLine, addDays, addMonths, formatMoney } from '@pmc/domain';
import {
  ExportLink,
  Field,
  Figure,
  FormDrawer,
  LINE_NAMES,
  Load,
  Meters,
  Money,
  MonthBars,
  Page,
  Problem,
  Section,
  Table,
  Tag,
  post,
  showDate,
  useAct,
  useSession,
  useLevelName,
} from '@pmc/ui';
import { type ReactNode, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import type { ProducerRow } from './producers.js';

const FILTERS = ['from', 'to', 'line', 'state', 'level', 'partyId'] as const;
type FilterKey = (typeof FILTERS)[number];

/** The filters live in the address, so a filtered page can be bookmarked, saved or sent on. */
const useFilters = (defaults: Partial<Record<FilterKey, string>>) => {
  const [params, setParams] = useSearchParams();
  const value = (key: FilterKey): string => params.get(key) ?? defaults[key] ?? '';
  const query = new URLSearchParams(
    FILTERS.flatMap((key) => (value(key) ? [[key, value(key)]] : [])),
  ).toString();
  const change = (key: FilterKey, next: string): void => {
    const copy = new URLSearchParams(params);
    if (next || defaults[key]) copy.set(key, next);
    else copy.delete(key);
    setParams(copy, { replace: true });
  };
  return { value, change, query, reset: () => setParams({}, { replace: true }) };
};

const FilterBar = ({
  filters,
  shown = FILTERS,
}: {
  readonly filters: ReturnType<typeof useFilters>;
  readonly shown?: readonly FilterKey[];
}) => {
  const levelName = useLevelName();
  const day = (key: 'from' | 'to', label: string): ReactNode => (
    <Field label={label}>
      <input
        type="date"
        value={filters.value(key)}
        onChange={(event) => event.target.value && filters.change(key, event.target.value)}
      />
    </Field>
  );
  return (
    <Load<ProducerRow[]> path="/producers">
      {(producers) => (
        <div className="form-grid note" role="group" aria-label="Filters">
          {shown.includes('from') ? day('from', 'From') : null}
          {day('to', 'To')}
          {shown.includes('line') ? (
            <Field label="Line">
              <select
                value={filters.value('line')}
                onChange={(event) => filters.change('line', event.target.value)}
              >
                <option value="">Every line</option>
                {Object.entries(LINE_NAMES).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}
          {shown.includes('state') ? (
            <Field label="State">
              <input
                key={filters.value('state')}
                maxLength={2}
                placeholder="All"
                defaultValue={filters.value('state')}
                onChange={(event) => {
                  const text = event.target.value.toUpperCase();
                  if (text.length !== 1) filters.change('state', text);
                }}
              />
            </Field>
          ) : null}
          {shown.includes('level') ? (
            <Field label="Level">
              <select
                value={filters.value('level')}
                onChange={(event) => filters.change('level', event.target.value)}
              >
                <option value="">Every level</option>
                {[...new Set(producers.flatMap((row) => row.level ?? []))].sort().map((level) => (
                  <option key={level} value={level}>
                    {levelName(level)}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}
          {shown.includes('partyId') ? (
            <Field label="Producer">
              <select
                value={filters.value('partyId')}
                onChange={(event) => filters.change('partyId', event.target.value)}
              >
                <option value="">Everyone</option>
                {producers.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}
        </div>
      )}
    </Load>
  );
};

interface Insights {
  readonly premiumByMonth: { readonly month: string; readonly amount: string }[];
  readonly commissionByMonth: { readonly month: string; readonly amount: string }[];
  readonly premiumByLine: { readonly line: ProductLine; readonly amount: string }[];
  readonly premiumByState: { readonly state: string; readonly amount: string }[];
  readonly producers: {
    readonly id: string;
    readonly name: string;
    readonly policies: number;
    readonly premium: string;
    readonly earned: string;
  }[];
  readonly totals: {
    readonly premium: string;
    readonly policies: number;
    readonly earned: string;
    readonly chargebacks: string;
    readonly held: string;
  };
}

/** The last twelve whole months and this one, so no month is cut short on the left. */
const yearBack = (today: string): string => `${addMonths(today, -11).slice(0, 7)}-01`;

export const InsightsPage = () => {
  const { today } = useSession();
  const filters = useFilters({ from: yearBack(today), to: today });
  const navigate = useNavigate();
  return (
    <Page
      title="Insights"
      actions={
        <>
          <button type="button" className="button" onClick={filters.reset}>
            Clear filters
          </button>
          <Link className="button" to="/production/reports">
            Reports
          </Link>
        </>
      }
    >
      <FilterBar filters={filters} />
      <Load<Insights> path={`/insights?${filters.query}`}>
        {({ totals, ...data }) => (
          <>
            <div className="figures">
              <Figure label="Premium sold" value={<Money value={totals.premium} />} />
              <Figure label="Policies sold" value={totals.policies} />
              <Figure label="Commission earned" value={<Money value={totals.earned} />} />
              <Figure label="Taken back" value={<Money value={totals.chargebacks} />} />
              <Figure label="Held" value={<Money value={totals.held} />} />
            </div>
            <div className="even">
              <Section title="Premium sold each month" icon="chart">
                <MonthBars label="Premium sold each month" rows={data.premiumByMonth} />
              </Section>
              <Section title="Commission earned each month" icon="chart">
                <MonthBars label="Commission earned each month" rows={data.commissionByMonth} />
              </Section>
              <Section title="Premium by line">
                <Meters
                  rows={data.premiumByLine.map((row) => ({
                    label: LINE_NAMES[row.line],
                    value: Number(row.amount),
                    text: formatMoney(row.amount),
                  }))}
                />
              </Section>
              <Section title="Premium by state">
                <Meters
                  rows={data.premiumByState.slice(0, 8).map((row) => ({
                    label: row.state,
                    value: Number(row.amount),
                    text: formatMoney(row.amount),
                  }))}
                />
              </Section>
            </div>
            <Section title="Producers" icon="people">
              <Table
                label="Producers"
                empty="No sales match these filters."
                rows={data.producers}
                rowKey={(row) => row.id}
                open={(row) => void navigate(`/production/producers/${row.id}/insights`)}
                columns={[
                  { name: 'Producer', show: (row) => row.name },
                  { name: 'Policies', number: true, show: (row) => row.policies },
                  { name: 'Premium', number: true, show: (row) => <Money value={row.premium} /> },
                  { name: 'Earned', number: true, show: (row) => <Money value={row.earned} /> },
                ]}
              />
            </Section>
          </>
        )}
      </Load>
    </Page>
  );
};

const REPORTS: Record<string, readonly [title: string, about: string]> = {
  'commission-by-line': [
    'Commission by line',
    'Earned by product line, checked against the ledger.',
  ],
  persistency: ['Persistency', 'How much premium lasted 13 months.'],
  chargebacks: ['Chargebacks', 'Commission taken back, and why.'],
  'advances-owed': ['Advances owed', 'Paid early and not yet earned back.'],
  'expiring-licenses': ['Expiring licenses', 'Licenses, cover and documents that end soon.'],
  'time-to-onboard': ['Time to onboard', 'How long applications take.'],
  'year-end': ['Year-end totals', 'Cash paid to each payee, for 1099 preparation.'],
};

interface SavedReport {
  readonly id: string;
  readonly name: string;
  readonly report: string;
  readonly filters: Partial<Record<FilterKey, string>>;
  readonly createdBy: string;
}

export const ReportsPage = () => {
  const act = useAct();
  return (
    <Page title="Reports" lead="Open one, choose the filters, then save or export it.">
      <Problem error={act.error} />
      <div className="figures">
        {Object.entries(REPORTS).map(([key, [title, about]]) => (
          <Link key={key} className="figure" to={`/production/reports/${key}`}>
            <strong>{title}</strong>
            <span className="quiet">{about}</span>
          </Link>
        ))}
      </div>
      <Section title="Saved reports" icon="file">
        <Load<SavedReport[]> path="/reports">
          {(saved) =>
            saved.length === 0 ? (
              <p className="quiet">No saved reports yet. Open one above and choose Save.</p>
            ) : (
              <ul className="rows">
                {saved.map((row) => (
                  <li key={row.id}>
                    <Link
                      className="grow"
                      to={`/production/reports/${row.report}?${new URLSearchParams(row.filters).toString()}`}
                    >
                      {row.name}
                    </Link>
                    <span className="quiet small">
                      {REPORTS[row.report]?.[0]}, saved by {row.createdBy}
                    </span>
                    <button
                      type="button"
                      className="link-button"
                      aria-label={`Delete ${row.name}`}
                      onClick={() =>
                        act.mutate({
                          method: 'DELETE',
                          path: `/reports/${row.id}`,
                          said: 'Saved report deleted',
                        })
                      }
                    >
                      Delete
                    </button>
                  </li>
                ))}
              </ul>
            )
          }
        </Load>
      </Section>
    </Page>
  );
};

interface Report {
  readonly title: string;
  readonly about: string;
  readonly columns: {
    readonly key: string;
    readonly label: string;
    readonly kind: 'text' | 'money' | 'number' | 'date' | 'percent';
  }[];
  readonly rows: Record<string, unknown>[];
  readonly total: Record<string, unknown> | null;
  readonly ties: { readonly label: string; readonly amount: string; readonly ok: boolean | null }[];
}

const cell = (value: unknown, kind: Report['columns'][number]['kind']): ReactNode => {
  if (value === null || value === undefined || value === '') return '';
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  switch (kind) {
    case 'money':
      return <Money value={text} />;
    case 'date':
      return /^\d{4}-/.test(text) ? showDate(text) : text;
    case 'percent':
      return `${text}%`;
    default:
      return text;
  }
};

const ReportView = ({ name }: { readonly name: string }) => {
  const { today } = useSession();
  // Licenses that end soon are in the future, so that one report looks ahead.
  const ahead = name === 'expiring-licenses';
  const filters = useFilters({
    ...(ahead || name === 'year-end' ? {} : { from: yearBack(today) }),
    to: ahead ? addDays(today, 90) : today,
  });
  const [saving, setSaving] = useState(false);
  const shown: readonly FilterKey[] = ahead
    ? ['to', 'state', 'partyId']
    : name === 'year-end'
      ? ['to', 'partyId']
      : FILTERS;
  return (
    <Page
      title={REPORTS[name]?.[0] ?? name}
      back={{ to: '/production/reports', label: 'reports' }}
      actions={
        <>
          <button type="button" className="button" onClick={() => setSaving(true)}>
            Save
          </button>
          <ExportLink href={`/reports/${name}/file?${filters.query}`} />
        </>
      }
    >
      <FilterBar filters={filters} shown={shown} />
      <Load<Report> path={`/reports/${name}?${filters.query}`}>
        {(report) => (
          <>
            <p className="quiet">{report.about}</p>
            <Table<{ row: Record<string, unknown>; key: string }>
              label={report.title}
              empty="Nothing matches these filters."
              rows={report.rows.map((row, index) => ({ row, key: String(index) }))}
              rowKey={(row) => row.key}
              columns={report.columns.map((column) => ({
                name: column.label,
                number: ['money', 'number', 'percent'].includes(column.kind),
                show: (item) => cell(item.row[column.key], column.kind),
              }))}
              foot={
                report.total ? (
                  <tr>
                    {report.columns.map((column) => (
                      <td
                        key={column.key}
                        className={
                          ['money', 'number', 'percent'].includes(column.kind)
                            ? 'number'
                            : undefined
                        }
                      >
                        {cell(report.total?.[column.key], column.kind)}
                      </td>
                    ))}
                  </tr>
                ) : undefined
              }
            />
            {report.ties.length > 0 ? (
              <Section title="Checked against runs and the ledger" icon="scale" about="All time">
                <ul className="rows">
                  {report.ties.map((tie) => (
                    <li key={tie.label}>
                      <span className="grow">{tie.label}</span>
                      {tie.ok === null ? null : (
                        <Tag tone={tie.ok ? 'good' : 'bad'}>
                          {tie.ok ? 'Agrees' : 'Does not agree'}
                        </Tag>
                      )}
                      <Money value={tie.amount} />
                    </li>
                  ))}
                </ul>
              </Section>
            ) : null}
          </>
        )}
      </Load>
      {saving ? (
        <FormDrawer
          title="Save this report"
          button="Save report"
          close={() => setSaving(false)}
          save={async (form) => {
            await post('/reports', {
              name: form.text('name'),
              report: name,
              filters: Object.fromEntries(new URLSearchParams(filters.query)),
            });
            return 'Report saved';
          }}
        >
          <Field label="Name">
            <input name="name" required minLength={2} defaultValue={REPORTS[name]?.[0]} />
          </Field>
        </FormDrawer>
      ) : null}
    </Page>
  );
};

export const ReportPage = () => {
  const { name = '' } = useParams();
  return REPORTS[name] ? (
    <ReportView key={name} name={name} />
  ) : (
    <Page title="Reports">
      <p>
        That report does not exist. <Link to="/production/reports">See all reports</Link>
      </p>
    </Page>
  );
};
