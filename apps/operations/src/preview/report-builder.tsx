import { formatMoney } from '@pmc/domain';
import { ExportLink, Field, Load, Meters, MonthBars, Page, Section, useSession } from '@pmc/ui';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import {
  FilterBar,
  type FilterKey,
  type Report,
  ReportTable,
  useFilters,
  yearBack,
} from './reports.js';
import { type Layout, SaveButtons, layoutParams } from './saved-reports.js';

interface Choice {
  readonly key: string;
  readonly label: string;
}
interface SourceChoice extends Choice {
  readonly period: string | null;
  readonly dimensions: readonly Choice[];
  readonly measures: readonly Choice[];
}
export interface BuiltReport extends Report {
  readonly chart: {
    readonly kind: 'BARS' | 'MONTHS';
    readonly by: string;
    readonly measure: string;
    readonly unit: string;
    readonly rows: readonly { readonly name: string; readonly value: string }[];
  } | null;
  readonly cut: boolean;
}

export const ReportChart = ({ chart }: { readonly chart: NonNullable<BuiltReport['chart']> }) => {
  const money = chart.unit === 'money';
  const title = `${chart.measure} by ${chart.by.toLowerCase()}`;
  if (chart.rows.length === 0) return <p className="quiet">Nothing to draw for these filters.</p>;
  return (
    <figure className="stack tight">
      <figcaption className="quiet small">
        {title}
        {chart.kind === 'BARS' && chart.rows.length === 10 ? ', the first 10' : ''}
      </figcaption>
      {chart.kind === 'MONTHS' ? (
        <MonthBars
          label={title}
          money={money}
          rows={chart.rows.map((row) => ({ month: row.name, amount: row.value }))}
        />
      ) : (
        <Meters
          rows={chart.rows.map((row) => ({
            label: row.name,
            value: Number(row.value),
            text: money ? formatMoney(row.value) : Number(row.value).toLocaleString('en-US'),
          }))}
        />
      )}
    </figure>
  );
};

/** What a new report starts as, so there is something on the page to change. */
const START: Layout = {
  source: 'SALES',
  columns: ['producer', 'premium', 'policies'],
  chart: 'BARS',
  sort: null,
  descending: true,
};
/** Changing what a report is about starts it again with a column and a number that always exist. */
const FIRST: Readonly<Record<string, readonly string[]>> = {
  SALES: ['producer', 'premium', 'policies'],
  COMMISSION: ['producer', 'earned'],
  PRODUCERS: ['producer', 'premium', 'level'],
  LICENSES: ['state', 'licenses', 'people'],
};
const SHOWN: readonly FilterKey[] = [
  'period',
  'from',
  'to',
  'line',
  'state',
  'level',
  'partyId',
  'team',
];

const layoutIn = (params: URLSearchParams): Layout => {
  const columns = params.get('columns');
  return columns === null
    ? START
    : {
        source: params.get('source') ?? START.source,
        columns: columns.split(',').filter(Boolean),
        chart: (params.get('chart') ?? 'NONE') as Layout['chart'],
        sort: params.get('sort'),
        descending: params.get('descending') !== '0',
      };
};

/** Kept on the page so quick ticks are never lost, and in the address so it can be sent on. */
const useLayout = () => {
  const [params, setParams] = useSearchParams();
  const [layout, setLayout] = useState(() => layoutIn(params));
  const change = (next: Partial<Layout>): void => {
    const changed = { ...layout, ...next };
    setLayout(changed);
    const copy = new URLSearchParams(params);
    for (const key of ['source', 'columns', 'chart', 'sort', 'descending']) copy.delete(key);
    for (const [key, value] of Object.entries(layoutParams(changed))) copy.set(key, value);
    setParams(copy, { replace: true });
  };
  return { layout, change };
};

const Ticks = ({
  legend,
  choices,
  layout,
  change,
}: {
  readonly legend: string;
  readonly choices: readonly Choice[];
  readonly layout: Layout;
  readonly change: (next: Partial<Layout>) => void;
}) => (
  <fieldset className="ticks">
    <legend>{legend}</legend>
    {choices.map(({ key, label }) => (
      <label key={key} className="check">
        <input
          type="checkbox"
          checked={layout.columns.includes(key)}
          onChange={(event) =>
            change({
              columns: event.target.checked
                ? [...layout.columns, key]
                : layout.columns.filter((item) => item !== key),
              ...(layout.sort === key ? { sort: null } : {}),
            })
          }
        />
        {label}
      </label>
    ))}
  </fieldset>
);

const Builder = ({ sources }: { readonly sources: readonly SourceChoice[] }) => {
  const { today } = useSession();
  const { layout, change } = useLayout();
  const filters = useFilters({ from: yearBack(today), to: today });
  const source = sources.find((item) => item.key === layout.source) ?? sources[0];
  if (!source) return null;
  const chosen = [...source.dimensions, ...source.measures].filter((item) =>
    layout.columns.includes(item.key),
  );
  const query = `${new URLSearchParams(layoutParams(layout)).toString()}&${filters.query}`;
  const hasMonths = source.dimensions.some((item) => item.key === 'month');
  return (
    <Page
      title="Build a report"
      back={{ to: '/production/reports', label: 'reports' }}
      actions={
        <>
          <SaveButtons
            name={`${source.label} by ${(source.dimensions.find((item) => layout.columns.includes(item.key))?.label ?? 'total').toLowerCase()}`}
            report="built"
            layout={layout}
            filters={filters.chosen}
            period={filters.value('period')}
          />
          {layout.columns.length > 0 ? <ExportLink href={`/built-report/file?${query}`} /> : null}
        </>
      }
    >
      <Section
        title="What to show"
        icon="data"
        about="In the order you tick them, names before numbers"
      >
        <div className="stack">
          <div className="form-grid">
            <Field label="About">
              <select
                value={source.key}
                onChange={(event) =>
                  change({
                    source: event.target.value,
                    columns: FIRST[event.target.value] ?? [],
                    chart: 'BARS',
                    sort: null,
                  })
                }
              >
                {sources.map((item) => (
                  <option key={item.key} value={item.key}>
                    {item.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Chart" hint="Draws the first number you ticked">
              <select
                value={layout.chart}
                onChange={(event) => change({ chart: event.target.value as Layout['chart'] })}
              >
                <option value="NONE">No chart</option>
                <option value="BARS">Bars, biggest first</option>
                {hasMonths ? <option value="MONTHS">Month by month</option> : null}
              </select>
            </Field>
            <Field label="Sort by">
              <select
                value={layout.sort ? `${layout.sort}:${layout.descending ? '1' : '0'}` : ''}
                onChange={(event) => {
                  const [key, down] = event.target.value.split(':');
                  change({ sort: key || null, descending: down !== '0' });
                }}
              >
                <option value="">Biggest first, or by month</option>
                {chosen.flatMap((item) => [
                  <option key={`${item.key}0`} value={`${item.key}:0`}>
                    {item.label}, lowest first
                  </option>,
                  <option key={`${item.key}1`} value={`${item.key}:1`}>
                    {item.label}, highest first
                  </option>,
                ])}
              </select>
            </Field>
          </div>
          <Ticks
            legend="One row for each"
            choices={source.dimensions}
            layout={layout}
            change={change}
          />
          <Ticks legend="Numbers" choices={source.measures} layout={layout} change={change} />
        </div>
      </Section>
      <FilterBar filters={filters} shown={SHOWN} />
      <p className="quiet small">
        {source.period
          ? `${source.period}.`
          : 'Shows licenses as they are today, whatever the dates.'}
      </p>
      {layout.columns.length === 0 ? (
        <p className="empty">Tick at least one column.</p>
      ) : (
        <Load<BuiltReport> path={`/built-report?${query}`}>
          {(report) => (
            <>
              {report.chart ? <ReportChart chart={report.chart} /> : null}
              <ReportTable report={report} />
              {report.cut ? (
                <p className="note hold">
                  Only the first {report.rows.length.toLocaleString('en-US')} rows are shown. The
                  total counts all of them. Narrow the filters to see the rest.
                </p>
              ) : null}
            </>
          )}
        </Load>
      )}
    </Page>
  );
};

export const ReportBuilderPage = () => (
  <Load<SourceChoice[]> path="/report-choices">{(sources) => <Builder sources={sources} />}</Load>
);
