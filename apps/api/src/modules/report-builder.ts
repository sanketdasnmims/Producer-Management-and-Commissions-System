import { type IsoDate, addDays, addMonths, formatDate } from '@pmc/domain';
import { z } from 'zod';
import { invalid } from '../http/errors.js';
import { LINE_LABELS } from './clearance.js';
import type { Ctx } from './context.js';
import { levelNames } from './levels.js';
import {
  type Filters,
  type Kind,
  LINES,
  LINE_FILTER,
  POLICY_FILTER,
  type Report,
  type Resolved,
  levelOn,
  params,
  resolve,
} from './reports.js';

/**
 * FIX-37: a report somebody builds. They pick from this list by name and never write SQL, so a
 * report can only ever read what is offered here.
 */
interface Dimension {
  readonly label: string;
  readonly sql: string;
  readonly kind?: Kind;
  readonly say?: 'LINE' | 'LEVEL' | 'WORDS' | 'MONTH';
}
interface Measure {
  readonly label: string;
  readonly sql: string;
  readonly kind: Kind;
}
interface Source {
  readonly label: string;
  /** What the period filter means here, or null when it does nothing. */
  readonly period: string | null;
  readonly from: string;
  readonly dimensions: Readonly<Record<string, Dimension>>;
  readonly measures: Readonly<Record<string, Measure>>;
}

const NOT_EARNED = `('ADVANCE', 'RECOVERY', 'LOAN', 'LOAN_REPAID', 'DRAW', 'DRAW_REPAID')`;
/** PostgreSQL wants every parameter used, also by a source that ignores some of them. */
const USES_ALL = `($1::date IS NOT NULL AND $2::date IS NOT NULL AND ($3::text IS NULL OR true) AND ($4::text IS NULL OR true)
  AND ($5::text IS NULL OR true) AND ($6::uuid[] IS NULL OR true))`;
const uplineOf = (party: string): string =>
  `(SELECT u.name FROM hierarchy_link h JOIN party u ON u.id = h.upper_id WHERE h.lower_id = ${party} AND h.kind = 'COMPENSATION'
     AND h.effective_from <= current_date AND (h.effective_to IS NULL OR h.effective_to >= current_date) ORDER BY h.product_line NULLS FIRST LIMIT 1)`;
const CREDITED = 'y.annual_premium * s.credit_pct / 100';

const SOURCES = {
  SALES: {
    label: 'Policies sold',
    period: 'Sold between these dates',
    from: `policy y JOIN policy_seller s ON s.policy_id = y.id JOIN product d ON d.id = y.product_id JOIN party p ON p.id = s.party_id
      WHERE y.sale_date BETWEEN $1 AND $2 AND ${POLICY_FILTER}`,
    dimensions: {
      month: { label: 'Month', sql: `to_char(y.sale_date, 'YYYY-MM')`, say: 'MONTH' },
      producer: { label: 'Producer', sql: 'p.name' },
      npn: { label: 'NPN', sql: 'p.npn' },
      upline: { label: 'Reports to', sql: uplineOf('p.id') },
      level: { label: 'Level', sql: levelOn('s.party_id', 'y.sale_date'), say: 'LEVEL' },
      line: { label: 'Line', sql: 'd.product_line', say: 'LINE' },
      product: { label: 'Product', sql: 'd.name' },
      state: { label: 'State', sql: 'y.state' },
      status: { label: 'Policy status', sql: 'y.status', say: 'WORDS' },
      endReason: { label: 'Why it ended', sql: 'y.end_reason', say: 'WORDS' },
      policy: { label: 'Policy', sql: 'y.number' },
      saleDate: { label: 'Sold on', sql: 'y.sale_date', kind: 'date' },
    },
    measures: {
      policies: { label: 'Policies', sql: 'count(DISTINCT y.id)::int', kind: 'number' },
      premium: {
        label: 'Premium',
        sql: `coalesce(sum(${CREDITED}), 0)::numeric(14,2)::text`,
        kind: 'money',
      },
      average: {
        label: 'Premium per policy',
        sql: `(sum(${CREDITED}) / nullif(count(DISTINCT y.id), 0))::numeric(14,2)::text`,
        kind: 'money',
      },
      sellers: { label: 'Sellers', sql: 'count(DISTINCT s.party_id)::int', kind: 'number' },
    },
  },
  COMMISSION: {
    label: 'Commission',
    period: 'Earned between these dates',
    from: `${LINES} WHERE ${LINE_FILTER.replace("l.status = 'READY'", "l.status IN ('READY', 'HELD')")}`,
    dimensions: {
      month: { label: 'Month', sql: `to_char(l.earned_on, 'YYYY-MM')`, say: 'MONTH' },
      producer: { label: 'Producer', sql: 'p.name' },
      npn: { label: 'NPN', sql: 'p.npn' },
      upline: { label: 'Reports to', sql: uplineOf('p.id') },
      level: { label: 'Level', sql: levelOn('l.party_id', 'l.earned_on'), say: 'LEVEL' },
      kind: { label: 'Kind of pay', sql: 'l.kind', say: 'WORDS' },
      line: { label: 'Line', sql: 'd.product_line', say: 'LINE' },
      product: { label: 'Product', sql: 'd.name' },
      state: { label: 'State', sql: 'y.state' },
      policy: { label: 'Policy', sql: 'y.number' },
      run: {
        label: 'Paid in run to',
        sql: `CASE WHEN r.status = 'PAID' THEN r.period_end END`,
        kind: 'date',
      },
    },
    measures: {
      earned: {
        label: 'Earned',
        sql: `coalesce(sum(l.amount) FILTER (WHERE l.status = 'READY' AND l.kind NOT IN ${NOT_EARNED}), 0)::text`,
        kind: 'money',
      },
      advances: {
        label: 'Advances, loans and draws, net',
        sql: `coalesce(sum(l.amount) FILTER (WHERE l.status = 'READY' AND l.kind IN ${NOT_EARNED}), 0)::text`,
        kind: 'money',
      },
      chargebacks: {
        label: 'Taken back',
        sql: `coalesce(sum(l.amount) FILTER (WHERE l.status = 'READY' AND l.kind = 'CHARGEBACK'), 0)::text`,
        kind: 'money',
      },
      held: {
        label: 'Held',
        sql: `coalesce(sum(l.amount) FILTER (WHERE l.status = 'HELD'), 0)::text`,
        kind: 'money',
      },
      paid: {
        label: 'In paid runs',
        sql: `coalesce(sum(l.amount) FILTER (WHERE r.status = 'PAID'), 0)::text`,
        kind: 'money',
      },
    },
  },
  PRODUCERS: {
    label: 'Producers',
    period: 'Counts for premium and commission',
    from: `(SELECT p.*, ${levelOn('p.id', 'current_date')} AS level,
        (SELECT count(*) FROM license x WHERE x.party_id = p.id AND x.status = 'ACTIVE') AS licenses,
        (SELECT count(*) FROM appointment x WHERE x.party_id = p.id AND x.status = 'ACTIVE') AS appointments,
        (SELECT min(c.effective_from) FROM contract c WHERE c.party_id = p.id) AS joined,
        (SELECT coalesce(sum(${CREDITED}), 0) FROM policy_seller s JOIN policy y ON y.id = s.policy_id
           WHERE s.party_id = p.id AND y.sale_date BETWEEN $1 AND $2) AS premium,
        (SELECT coalesce(sum(l.amount), 0) FROM commission_line l WHERE l.party_id = p.id AND l.status = 'READY'
           AND l.kind NOT IN ${NOT_EARNED} AND l.earned_on BETWEEN $1 AND $2) AS earned
      FROM party p WHERE p.status <> 'PROSPECT') p
      WHERE ($3::text IS NULL OR EXISTS (SELECT 1 FROM plan_assignment a WHERE a.party_id = p.id AND a.product_line = $3
          AND a.effective_from <= $2 AND (a.effective_to IS NULL OR a.effective_to >= $2)))
        AND ($4::text IS NULL OR EXISTS (SELECT 1 FROM license x WHERE x.party_id = p.id AND x.state = $4 AND x.status = 'ACTIVE'))
        AND ($5::text IS NULL OR p.level = $5) AND ($6::uuid[] IS NULL OR p.id = ANY($6))`,
    dimensions: {
      producer: { label: 'Producer', sql: 'p.name' },
      npn: { label: 'NPN', sql: 'p.npn' },
      kind: {
        label: 'Person or agency',
        sql: `CASE p.kind WHEN 'PERSON' THEN 'Person' ELSE 'Agency' END`,
      },
      status: { label: 'Status', sql: 'p.status', say: 'WORDS' },
      level: { label: 'Level', sql: 'p.level', say: 'LEVEL' },
      upline: { label: 'Reports to', sql: uplineOf('p.id') },
      joined: { label: 'First contract', sql: 'p.joined', kind: 'date' },
    },
    measures: {
      people: { label: 'Producers', sql: 'count(*)::int', kind: 'number' },
      licenses: {
        label: 'Active licenses',
        sql: 'coalesce(sum(p.licenses), 0)::int',
        kind: 'number',
      },
      appointments: {
        label: 'Active appointments',
        sql: 'coalesce(sum(p.appointments), 0)::int',
        kind: 'number',
      },
      premium: {
        label: 'Premium sold',
        sql: 'coalesce(sum(p.premium), 0)::numeric(14,2)::text',
        kind: 'money',
      },
      earned: {
        label: 'Earned',
        sql: 'coalesce(sum(p.earned), 0)::numeric(14,2)::text',
        kind: 'money',
      },
    },
  },
  LICENSES: {
    label: 'Licenses',
    period: null,
    from: `license x JOIN party p ON p.id = x.party_id WHERE ${USES_ALL} AND p.status <> 'PROSPECT'
      AND ($4::text IS NULL OR x.state = $4) AND ($5::text IS NULL OR ${levelOn('p.id', 'current_date')} = $5)
      AND ($6::uuid[] IS NULL OR p.id = ANY($6))`,
    dimensions: {
      state: { label: 'State', sql: 'x.state' },
      producer: { label: 'Producer', sql: 'p.name' },
      npn: { label: 'NPN', sql: 'p.npn' },
      authority: { label: 'Covers', sql: 'x.line_of_authority', say: 'WORDS' },
      status: { label: 'License status', sql: 'x.status', say: 'WORDS' },
      month: { label: 'Month it ends', sql: `to_char(x.expires_on, 'YYYY-MM')`, say: 'MONTH' },
      ends: { label: 'Ends', sql: 'x.expires_on', kind: 'date' },
    },
    measures: {
      licenses: { label: 'Licenses', sql: 'count(*)::int', kind: 'number' },
      people: { label: 'Producers', sql: 'count(DISTINCT p.id)::int', kind: 'number' },
    },
  },
} as const satisfies Record<string, Source>;

export type SourceKey = keyof typeof SOURCES;
const sourceOf = (key: SourceKey): Source => SOURCES[key];

export const layoutSchema = z.object({
  source: z.enum(Object.keys(SOURCES) as [SourceKey, ...SourceKey[]]),
  /** In the order they are shown, with names before numbers. */
  columns: z.array(z.string().max(30)).min(1, 'Choose at least one column.').max(12),
  chart: z.enum(['NONE', 'BARS', 'MONTHS']).default('NONE'),
  sort: z.string().max(30).nullable().default(null),
  descending: z.boolean().default(true),
});
export type Layout = z.output<typeof layoutSchema>;

/** What the builder page offers. */
export const reportChoices = () =>
  Object.entries(SOURCES).map(([key, source]) => ({
    key,
    label: source.label,
    period: source.period,
    dimensions: Object.entries(source.dimensions).map(([name, { label }]) => ({
      key: name,
      label,
    })),
    measures: Object.entries(source.measures).map(([name, { label }]) => ({ key: name, label })),
  }));

export interface BuiltReport extends Report {
  readonly chart: {
    readonly kind: 'BARS' | 'MONTHS';
    readonly by: string;
    readonly measure: string;
    readonly unit: Kind;
    readonly rows: { readonly name: string; readonly value: string }[];
  } | null;
  /** False when the dates do nothing, as for licenses, which are shown as they are today. */
  readonly usesDates: boolean;
  /** More rows matched than are shown. */
  readonly cut: boolean;
}

const MOST = 2000;
const words = (text: string): string => {
  const plain = text.toLowerCase().replaceAll('_', ' ');
  return plain.charAt(0).toUpperCase() + plain.slice(1);
};

const monthsBetween = (from: IsoDate, to: IsoDate): string[] => {
  const months: string[] = [];
  for (let day = `${from.slice(0, 7)}-01`; day <= to && months.length < 60; day = addMonths(day, 1))
    months.push(day.slice(0, 7));
  return months;
};

export const buildReport = async (
  ctx: Ctx,
  layout: Layout,
  chosen: Filters,
): Promise<BuiltReport> => {
  const source = sourceOf(layout.source);
  // Names come before numbers, whatever was ticked first.
  const isDimension = (key: string): boolean => Object.hasOwn(source.dimensions, key);
  const wanted = [...new Set(layout.columns)];
  const columns = [...wanted.filter(isDimension), ...wanted.filter((key) => !isDimension(key))];
  const dims = columns.flatMap((key) => {
    const found = isDimension(key) ? source.dimensions[key] : undefined;
    return found ? [{ key, ...found }] : [];
  });
  const measures = columns.flatMap((key) => {
    const found = Object.hasOwn(source.measures, key) ? source.measures[key] : undefined;
    return found ? [{ key, ...found }] : [];
  });
  if (dims.length + measures.length !== columns.length)
    throw invalid('One of these columns is not part of this kind of report.');
  const filters: Resolved = await resolve(ctx, chosen);
  const values = params(filters);
  const levels = await levelNames(ctx);
  const say = (dim: Dimension, value: unknown): unknown => {
    // The first day of the month, without the day.
    if (dim.say === 'MONTH')
      return `${formatDate(`${String(value)}-01`).slice(0, 3)} ${String(value).slice(0, 4)}`;
    if (value === null || value === undefined || value === '')
      return dim.kind === 'date' ? '' : 'None';
    const text = String(value);
    if (dim.say === 'LINE') return LINE_LABELS[text as keyof typeof LINE_LABELS] ?? text;
    if (dim.say === 'LEVEL') return levels[text] ?? text;
    return dim.say === 'WORDS' ? words(text) : text;
  };
  const picked = [...dims, ...measures];
  const place = (key: string): number => picked.findIndex((item) => item.key === key) + 1;
  const first = measures[0];
  // Months read best in order. Anything else starts with the biggest.
  const natural =
    dims[0]?.key === 'month' || !first ? 'ORDER BY 1' : `ORDER BY sum_first DESC NULLS LAST`;
  const order =
    layout.sort && place(layout.sort) > 0
      ? `ORDER BY ${measures.some((item) => item.key === layout.sort) ? 'sort_value' : place(layout.sort)} ${layout.descending ? 'DESC' : 'ASC'} NULLS LAST`
      : natural;
  // Amounts come back as text to keep every cent, so they are sorted as numbers on their own.
  const asNumber = (measure: Measure | undefined): string =>
    measure ? `(${measure.sql})::numeric` : '0';
  const sortBy = measures.find((item) => item.key === layout.sort);
  const select = picked.map((item, index) => `${item.sql} AS c${index}`);
  const rows = await ctx.tx.query<Record<string, unknown>>(
    `SELECT ${[...select, `${asNumber(first)} AS sum_first`, `${asNumber(sortBy)} AS sort_value`].join(', ')}
     FROM ${source.from}
     ${dims.length > 0 ? `GROUP BY ${dims.map((_, index) => index + 1).join(', ')}` : ''}
     ${order}${dims.length > 1 ? `, ${dims.map((_, index) => index + 1).join(', ')}` : ''} LIMIT ${MOST + 1}`,
    values,
  );
  const [total] =
    measures.length > 0
      ? await ctx.tx.query<Record<string, unknown>>(
          `SELECT ${measures.map((item, index) => `${item.sql} AS c${index}`).join(', ')} FROM ${source.from}`,
          values,
        )
      : [];
  const chart = await chartFor(ctx, layout, source, dims[0], first, filters, say);
  return {
    key: 'built',
    title: source.label,
    about: '',
    columns: columns.flatMap((key) => {
      const item = picked.find((other) => other.key === key);
      return item ? [{ key, label: item.label, kind: item.kind ?? 'text' }] : [];
    }),
    rows: rows
      .slice(0, MOST)
      .map((row) =>
        Object.fromEntries(
          picked.map((item, index) => [
            item.key,
            index < dims.length ? say(item, row[`c${index}`]) : row[`c${index}`],
          ]),
        ),
      ),
    total:
      total && dims.length > 0
        ? {
            ...(dims[0] ? { [dims[0].key]: 'Total' } : {}),
            ...Object.fromEntries(measures.map((item, index) => [item.key, total[`c${index}`]])),
          }
        : null,
    ties: [],
    chart,
    usesDates: source.period !== null,
    cut: rows.length > MOST,
  };
};

/** The chart shows the first number by the first name, or by month. It is always added up on its own. */
const chartFor = async (
  ctx: Ctx,
  layout: Layout,
  source: Source,
  firstDim: (Dimension & { readonly key: string }) | undefined,
  measure: (Measure & { readonly key: string }) | undefined,
  filters: Resolved,
  say: (dim: Dimension, value: unknown) => unknown,
): Promise<BuiltReport['chart']> => {
  if (layout.chart === 'NONE') return null;
  const by = layout.chart === 'MONTHS' ? source.dimensions.month : firstDim;
  if (!by) {
    throw invalid(
      layout.chart === 'MONTHS'
        ? 'This kind of report has no months. Choose bars instead.'
        : 'Choose something to show the chart by, such as Producer.',
    );
  }
  if (!measure) throw invalid('Choose a number for the chart, such as Premium.');
  const months = layout.chart === 'MONTHS';
  const found = await ctx.tx.query<{ name: unknown; value: string }>(
    `SELECT ${by.sql} AS name, (${measure.sql})::numeric(14,2)::text AS value FROM ${source.from} GROUP BY 1
     ORDER BY ${months ? '1' : `(${measure.sql})::numeric DESC NULLS LAST, 1`} LIMIT ${months ? 60 : 10}`,
    params(filters),
  );
  const values = new Map(found.map((row) => [String(row.name), row.value]));
  // A month with nothing in it is a zero, not a gap. License months run ahead, so those stay as found.
  const all =
    months && source.period !== null ? monthsBetween(filters.from, filters.to) : [...values.keys()];
  return {
    kind: layout.chart,
    by: by.label,
    measure: measure.label,
    unit: measure.kind,
    rows: months
      ? all.map((name) => ({ name, value: values.get(name) ?? '0' }))
      : found.map((row) => ({ name: String(say(by, row.name)), value: row.value ?? '0' })),
  };
};

export const PERIODS = {
  DATES: 'These dates',
  LAST_12_MONTHS: 'Last 12 months',
  THIS_YEAR: 'This year',
  LAST_YEAR: 'Last year',
  THIS_MONTH: 'This month',
  LAST_MONTH: 'Last month',
} as const;
export type Period = keyof typeof PERIODS;

/** A saved report moves with the calendar unless it was saved for set dates. */
export const datesOf = (
  period: Exclude<Period, 'DATES'>,
  today: IsoDate,
): { readonly from: IsoDate; readonly to: IsoDate } => {
  const month = `${today.slice(0, 7)}-01`;
  const year = Number(today.slice(0, 4));
  switch (period) {
    case 'LAST_12_MONTHS':
      return { from: addMonths(month, -11), to: today };
    case 'THIS_YEAR':
      return { from: `${year}-01-01`, to: today };
    case 'LAST_YEAR':
      return { from: `${year - 1}-01-01`, to: `${year - 1}-12-31` };
    case 'THIS_MONTH':
      return { from: month, to: today };
    case 'LAST_MONTH':
      return { from: addMonths(month, -1), to: addDays(month, -1) };
  }
};
