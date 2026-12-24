import { type IsoDate, addDays, addMonths, formatDate, formatMoney } from '@pmc/domain';
import { z } from 'zod';
import { conflict, forbidden, invalid, notFound } from '../http/errors.js';
import type { Ports } from '../ports/registry.js';
import { type Ctx, audit } from './context.js';
import { sendMessage } from './messages.js';
import {
  type BuiltReport,
  type Layout,
  PERIODS,
  type Period,
  buildReport,
  datesOf,
} from './report-builder.js';
import { type Filters, REPORT_KEYS, type Report, type ReportKey, runReport } from './reports.js';

/** The word kept in place of a ready-made report's name when somebody built their own. */
const BUILT = 'built';
export type Schedule = 'NONE' | 'WEEKLY' | 'MONTHLY';

export interface SavedReport {
  readonly id: string;
  readonly name: string;
  /** A ready-made report, or 'built' with a layout of its own. */
  readonly report: ReportKey | typeof BUILT;
  readonly layout: Layout | null;
  readonly filters: Partial<Filters>;
  readonly period: Period;
  readonly shared: boolean;
  readonly schedule: Schedule;
  readonly sendTo: string[];
  readonly nextSendOn: IsoDate | null;
  readonly createdBy: string;
  readonly isMine: boolean;
}

export interface SaveInput {
  readonly name: string;
  readonly report: ReportKey | typeof BUILT;
  readonly layout: Layout | null;
  readonly filters: Partial<Filters>;
  readonly period: Period;
  readonly shared: boolean;
  readonly schedule: Schedule;
  readonly sendTo: readonly string[];
}

/** Weekly is seven days after the last one. Monthly is the first day of the next month. */
export const nextSend = (schedule: Schedule, last: IsoDate | null): IsoDate | null => {
  if (schedule === 'NONE' || last === null) return null;
  return schedule === 'WEEKLY' ? addDays(last, 7) : addMonths(`${last.slice(0, 7)}-01`, 1);
};

interface Row extends Omit<SavedReport, 'nextSendOn' | 'isMine'> {
  readonly ownerId: string | null;
  readonly lastSentOn: IsoDate | null;
}
const COLUMNS = `SELECT id, name, report, layout, filters, period, shared, schedule, send_to AS "sendTo",
  last_sent_on AS "lastSentOn", owner_id AS "ownerId", created_by AS "createdBy" FROM saved_report`;
/** A private report is its owner's alone. One whose owner has left belongs to everyone. */
const VISIBLE = '(shared OR owner_id = $1 OR owner_id IS NULL)';

const present = (ctx: Ctx, { ownerId, lastSentOn, ...row }: Row): SavedReport => ({
  ...row,
  nextSendOn: nextSend(row.schedule, lastSentOn),
  isMine: ownerId === null || ownerId === ctx.actor.id,
});

export const listSavedReports = async (ctx: Ctx): Promise<SavedReport[]> =>
  (await ctx.tx.query<Row>(`${COLUMNS} WHERE ${VISIBLE} ORDER BY name`, [ctx.actor.id])).map(
    (row) => present(ctx, row),
  );

export const getSavedReport = async (ctx: Ctx, id: string): Promise<SavedReport> => {
  const [row] = await ctx.tx.query<Row>(`${COLUMNS} WHERE ${VISIBLE} AND id = $2`, [
    ctx.actor.id,
    id,
  ]);
  if (!row) throw notFound('That report');
  return present(ctx, row);
};

/** The filters it was saved with, on today's dates. */
const filtersOf = (saved: Pick<SavedReport, 'filters' | 'period'>, today: IsoDate): Filters => ({
  line: null,
  state: null,
  level: null,
  partyId: null,
  team: false,
  from: addMonths(today, -12),
  to: today,
  ...saved.filters,
  ...(saved.period === 'DATES' ? {} : datesOf(saved.period, today)),
});

export type RanReport = Report & Pick<BuiltReport, 'chart' | 'cut'> & { readonly dates: string };

const runSaved = async (ctx: Ctx, saved: SavedReport): Promise<RanReport> => {
  const filters = filtersOf(saved, ctx.today);
  const dates = `${formatDate(filters.from)} to ${formatDate(filters.to)}`;
  if (saved.report === BUILT) {
    if (!saved.layout) throw new Error('A built report is always saved with its layout.');
    const report = await buildReport(ctx, saved.layout, filters);
    return { ...report, dates: report.usesDates ? dates : `As of ${formatDate(ctx.today)}` };
  }
  return { ...(await runReport(ctx, saved.report, filters)), chart: null, cut: false, dates };
};
export const runSavedReport = async (ctx: Ctx, id: string) => {
  const saved = await getSavedReport(ctx, id);
  return { saved, report: await runSaved(ctx, saved) };
};

const check = async (ctx: Ctx, input: SaveInput): Promise<void> => {
  if ((input.report === BUILT) !== (input.layout !== null))
    throw invalid('Choose a ready-made report, or columns of your own.');
  // Run it once, so a report that cannot work is never saved.
  if (input.layout) await buildReport(ctx, input.layout, filtersOf(input, ctx.today));
  if (input.schedule === 'NONE') return;
  if (input.sendTo.length === 0) throw invalid('Choose who gets it.');
  if (!input.shared && input.sendTo.some((id) => id !== ctx.actor.id))
    throw invalid('Share the report first. Others cannot open one that only you can see.');
  const people = await ctx.tx.query(
    "SELECT 1 FROM app_user WHERE id = ANY($1) AND role = 'OPERATIONS'",
    [input.sendTo],
  );
  if (people.length !== new Set(input.sendTo).size)
    throw invalid('Reports go only to people who work in Operations.');
};

export const saveReport = async (ctx: Ctx, input: SaveInput): Promise<{ id: string }> => {
  await check(ctx, input);
  const [row] = await ctx.tx.query<{ id: string }>(
    `INSERT INTO saved_report (name, report, layout, filters, period, shared, schedule, send_to, last_sent_on, owner_id, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
    [
      input.name,
      input.report,
      input.layout && JSON.stringify(input.layout),
      JSON.stringify(input.filters),
      input.period,
      input.shared,
      input.schedule,
      input.schedule === 'NONE' ? [] : input.sendTo,
      input.schedule === 'NONE' ? null : ctx.today,
      ctx.actor.id,
      ctx.actor.name,
    ],
  );
  if (!row) throw new Error('An insert returns its row.');
  await audit(ctx, {
    action: 'REPORT_SAVED',
    subject: ['saved_report', row.id],
    summary: input.name,
    after: input,
  });
  return row;
};

/** Only the person who made it changes it. Anyone who can see it can save a copy. */
const mine = async (ctx: Ctx, id: string): Promise<SavedReport> => {
  const saved = await getSavedReport(ctx, id);
  if (!saved.isMine) throw forbidden(`${saved.createdBy} made this report. Save a copy instead.`);
  return saved;
};

export const changeReport = async (ctx: Ctx, id: string, input: SaveInput): Promise<void> => {
  const before = await mine(ctx, id);
  await check(ctx, input);
  await ctx.tx.query(
    `UPDATE saved_report SET name = $2, report = $3, layout = $4, filters = $5, period = $6, shared = $7, schedule = $8, send_to = $9,
       last_sent_on = CASE WHEN $8 = 'NONE' THEN NULL WHEN schedule = $8 THEN last_sent_on ELSE $10::date END WHERE id = $1`,
    [
      id,
      input.name,
      input.report,
      input.layout && JSON.stringify(input.layout),
      JSON.stringify(input.filters),
      input.period,
      input.shared,
      input.schedule,
      input.schedule === 'NONE' ? [] : input.sendTo,
      ctx.today,
    ],
  );
  await audit(ctx, {
    action: 'REPORT_CHANGED',
    subject: ['saved_report', id],
    summary: input.name,
    before,
    after: input,
  });
};

export const deleteSavedReport = async (ctx: Ctx, id: string): Promise<void> => {
  const saved = await mine(ctx, id);
  const [used] = await ctx.tx.query<{ name: string }>(
    `SELECT name FROM dashboard WHERE tiles @> $1::jsonb LIMIT 1`,
    [JSON.stringify([{ reportId: id }])],
  );
  if (used)
    throw conflict(`The dashboard ${used.name} shows this report. Take it off there first.`);
  await ctx.tx.query('DELETE FROM saved_report WHERE id = $1', [id]);
  await audit(ctx, {
    action: 'REPORT_DELETED',
    subject: ['saved_report', id],
    summary: saved.name,
  });
};

const say = (value: unknown, kind: string): string =>
  kind === 'money'
    ? formatMoney(String(value ?? 0))
    : kind === 'percent'
      ? `${String(value)}%`
      : String(value ?? 0);

/** Totals and where to look. The rows stay behind the sign-in. */
const emailText = (saved: SavedReport, report: RanReport): string => {
  const totals = report.total
    ? report.columns
        .filter((column) => column.kind !== 'text' && column.kind !== 'date')
        .filter((column) => report.total?.[column.key] !== undefined)
        .map((column) => `${column.label}: ${say(report.total?.[column.key], column.kind)}`)
    : [];
  return [
    `${report.dates}.`,
    ...totals,
    `${report.rows.length} ${report.rows.length === 1 ? 'row' : 'rows'}.`,
    `Sign in and open Insights, then Reports, to see “${saved.name}” in full.`,
  ].join('\n');
};

/** Part of the daily job. A layout is run once before it is saved, so one here always works. */
export const sendDueReports = async (ctx: Ctx, ports: Ports): Promise<number> => {
  const rows = await ctx.tx.query<Row>(`${COLUMNS} WHERE schedule <> 'NONE' ORDER BY name`);
  let sent = 0;
  for (const row of rows) {
    const due = nextSend(row.schedule, row.lastSentOn);
    if (due === null || due > ctx.today) continue;
    const saved = present(ctx, row);
    const text = emailText(saved, await runSaved(ctx, saved));
    const people = await ctx.tx.query<{ id: string; email: string }>(
      "SELECT id, email FROM app_user WHERE id = ANY($1) AND role = 'OPERATIONS'",
      [row.sendTo],
    );
    for (const person of people) {
      await sendMessage(ctx, ports, {
        partyId: null,
        to: person.email,
        subject: saved.name,
        body: text,
        onceKey: `report:${row.id}:${person.id}:${ctx.today}`,
      });
      sent += 1;
    }
    await ctx.tx.query('UPDATE saved_report SET last_sent_on = $2 WHERE id = $1', [
      row.id,
      ctx.today,
    ]);
  }
  return sent;
};

export const saveSchema = z.object({
  name: z.string().trim().min(2, 'Give it a name.').max(80),
  report: z.enum([BUILT, ...REPORT_KEYS]),
  period: z.enum(Object.keys(PERIODS) as [Period, ...Period[]]).default('DATES'),
  shared: z.boolean().default(true),
  schedule: z.enum(['NONE', 'WEEKLY', 'MONTHLY']).default('NONE'),
  sendTo: z.array(z.uuid()).max(30).default([]),
});

// Dashboards

export const dashboardSchema = z.object({
  name: z.string().trim().min(2, 'Give it a name.').max(80),
  shared: z.boolean().default(true),
  tiles: z
    .array(z.object({ reportId: z.uuid(), wide: z.boolean().default(false) }))
    .max(12, 'A dashboard has room for 12 reports.'),
});
export type DashboardInput = z.output<typeof dashboardSchema>;
interface Dashboard extends DashboardInput {
  readonly id: string;
  readonly isMine: boolean;
  readonly createdBy: string | null;
}

const DASHBOARDS = `SELECT b.id, b.name, b.shared, b.tiles, (b.owner_id IS NULL OR b.owner_id = $1) AS "isMine", u.name AS "createdBy"
  FROM dashboard b LEFT JOIN app_user u ON u.id = b.owner_id WHERE (b.shared OR b.owner_id = $1 OR b.owner_id IS NULL)`;

export const listDashboards = (ctx: Ctx): Promise<Dashboard[]> =>
  ctx.tx.query<Dashboard>(`${DASHBOARDS} ORDER BY b.name`, [ctx.actor.id]);

const findDashboard = async (ctx: Ctx, id: string): Promise<Dashboard> => {
  const [row] = await ctx.tx.query<Dashboard>(`${DASHBOARDS} AND b.id = $2`, [ctx.actor.id, id]);
  if (!row) throw notFound('That dashboard');
  return row;
};

export const openDashboard = async (ctx: Ctx, id: string) => {
  const dashboard = await findDashboard(ctx, id);
  const reports = new Map((await listSavedReports(ctx)).map((report) => [report.id, report]));
  const tiles = [];
  for (const tile of dashboard.tiles) {
    const saved = reports.get(tile.reportId);
    // A report its owner made private again leaves an empty tile that says so.
    tiles.push({
      ...tile,
      name: saved?.name ?? null,
      report: saved ? await runSaved(ctx, saved) : null,
    });
  }
  return { ...dashboard, tiles };
};

export const saveDashboard = async (
  ctx: Ctx,
  id: string | null,
  input: DashboardInput,
): Promise<{ id: string }> => {
  if (id !== null && !(await findDashboard(ctx, id)).isMine)
    throw forbidden('Only the person who made a dashboard can change it.');
  const reports = new Map((await listSavedReports(ctx)).map((report) => [report.id, report]));
  for (const { reportId } of input.tiles) {
    const report = reports.get(reportId);
    if (!report) throw notFound('One of these reports');
    if (input.shared && !report.shared)
      throw invalid(`Only you can see “${report.name}”. Share that report first, or leave it out.`);
  }
  const values = [input.name, input.shared, JSON.stringify(input.tiles)];
  const [row] = await ctx.tx.query<{ id: string }>(
    id === null
      ? 'INSERT INTO dashboard (name, shared, tiles, owner_id) VALUES ($1, $2, $3, $4) RETURNING id'
      : 'UPDATE dashboard SET name = $1, shared = $2, tiles = $3 WHERE id = $4 RETURNING id',
    [...values, id ?? ctx.actor.id],
  );
  if (!row) throw notFound('That dashboard');
  await audit(ctx, {
    action: 'DASHBOARD_SAVED',
    subject: ['dashboard', row.id],
    summary: input.name,
    after: input,
  });
  return row;
};

export const deleteDashboard = async (ctx: Ctx, id: string): Promise<void> => {
  const found = await findDashboard(ctx, id);
  if (!found.isMine) throw forbidden('Only the person who made a dashboard can delete it.');
  await ctx.tx.query('DELETE FROM dashboard WHERE id = $1', [id]);
  await audit(ctx, {
    action: 'DASHBOARD_DELETED',
    subject: ['dashboard', id],
    summary: found.name,
  });
};
