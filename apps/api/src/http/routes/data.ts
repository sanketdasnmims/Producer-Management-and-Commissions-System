import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { toCsv } from '../../csv.js';
import { createApiKey, listApiKeys, revokeApiKey } from '../../modules/api-keys.js';
import { FORMATS } from '../../ports/exchange.js';
import { importEvents, importPolicies, recordsIn } from '../../modules/imports.js';
import {
  type Filters,
  REPORT_KEYS,
  defaultPeriod,
  insights,
  runReport,
} from '../../modules/reports.js';
import {
  PERIODS,
  type Period,
  buildReport,
  datesOf,
  layoutSchema,
  reportChoices,
} from '../../modules/report-builder.js';
import {
  changeReport,
  dashboardSchema,
  deleteDashboard,
  deleteSavedReport,
  getSavedReport,
  listDashboards,
  listSavedReports,
  openDashboard,
  runSavedReport,
  saveDashboard,
  saveReport,
  saveSchema,
} from '../../modules/saved-reports.js';
import { listServices, retryService } from '../../modules/outside-services.js';
import { listLedger } from '../../modules/runs.js';
import { listUnmatched, recordEvent, recordPolicy, repairEvent } from '../../modules/sales.js';
import {
  assumptionsSchema,
  createScenario,
  deleteScenario,
  getScenario,
  listScenarios,
  runScenario,
  saveScenario,
  scenarioChangeSchema,
} from '../../modules/scenarios.js';
import { TAX_QUESTIONS, yearEndTotals } from '../../modules/statements.js';
import { API_DESCRIPTION } from '../api-description.js';
import { SERVICE_NAMES, type ServiceKey } from '../../ports/guard.js';
import { forbidden } from '../errors.js';
import { sendFile } from '../files.js';
import { type Services, asSystem, byId, parseWith, routesFor } from '../route.js';
import { arrival, date, document, positiveAmount, productLine, reason, state } from '../schemas.js';
import { applicationArrived } from '../../modules/just-in-time.js';
import { eventSchema, policySchema } from './commissions.js';

const filters = z.object({
  from: date.optional(),
  to: date.optional(),
  line: productLine.optional(),
  state: state.optional(),
  level: z.string().max(30).optional(),
  partyId: z.uuid().optional(),
  team: z.enum(['0', '1']).optional(),
  period: z.enum(Object.keys(PERIODS) as [Period, ...Period[]]).optional(),
});
/** A layout travels in the address, so a report somebody builds can be bookmarked and sent on. */
const layoutQuery = filters.extend({
  source: z.string(),
  columns: z.string().min(1, 'Choose at least one column.').max(400),
  chart: z.string().optional(),
  sort: z.string().optional(),
  descending: z.enum(['0', '1']).default('1'),
});
const toLayout = (query: z.output<typeof layoutQuery>) =>
  parseWith(layoutSchema, {
    ...query,
    columns: query.columns.split(',').filter(Boolean),
    sort: query.sort || null,
    descending: query.descending === '1',
  });
const savedBody = saveSchema.extend({
  layout: layoutSchema.nullable().default(null),
  filters: filters.default({}),
});
const toSave = ({
  filters: { team, period: _, ...rest },
  ...body
}: z.output<typeof savedBody>) => ({
  ...body,
  filters: {
    ...Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined)),
    ...(team === '1' ? { team: true } : {}),
  },
});
const pickDates = ({ from, to }: { from?: string | undefined; to?: string | undefined }) => ({
  ...(from ? { from } : {}),
  ...(to ? { to } : {}),
});
const toFilters = (query: z.output<typeof filters>, today: string): Filters => {
  const period =
    query.period && query.period !== 'DATES'
      ? datesOf(query.period, today)
      : { ...defaultPeriod(today), ...pickDates(query) };
  return {
    ...period,
    line: query.line ?? null,
    state: query.state ?? null,
    level: query.level ?? null,
    partyId: query.partyId ?? null,
    team: query.team === '1',
  };
};
const reportKey = z.object({ key: z.enum(REPORT_KEYS) });

const byService = z.object({
  key: z.enum(Object.keys(SERVICE_NAMES) as [ServiceKey, ...ServiceKey[]]),
});

/** Reports, scenarios, imports, unmatched events and the API other systems call. */
export const dataRoutes = (app: FastifyInstance, services: Services): void => {
  const route = routesFor(app, services);
  const ops = 'OPERATIONS' as const;

  route('GET', '/api/insights', {
    for: ops,
    query: filters,
    handle: (ctx, { query }) => insights(ctx, toFilters(query, ctx.today)),
  });
  route('GET', '/api/reports', { for: ops, handle: listSavedReports });
  route('POST', '/api/reports', {
    for: ops,
    body: savedBody,
    handle: (ctx, { body }) => saveReport(ctx, toSave(body)),
  });
  route('PUT', '/api/reports/:id', {
    for: ops,
    params: byId,
    body: savedBody,
    handle: (ctx, { params, body }) => changeReport(ctx, params.id, toSave(body)),
  });
  route('GET', '/api/saved-reports/:id', {
    for: ops,
    params: byId,
    handle: (ctx, { params }) => getSavedReport(ctx, params.id),
  });
  route('GET', '/api/saved-reports/:id/run', {
    for: ops,
    params: byId,
    handle: (ctx, { params }) => runSavedReport(ctx, params.id),
  });
  route('GET', '/api/report-choices', { for: ops, handle: async () => reportChoices() });
  route('GET', '/api/built-report', {
    for: ops,
    query: layoutQuery,
    handle: (ctx, { query }) => buildReport(ctx, toLayout(query), toFilters(query, ctx.today)),
  });
  route('GET', '/api/built-report/file', {
    for: ops,
    query: layoutQuery,
    handle: async (ctx, { query }, reply) => {
      const report = await buildReport(ctx, toLayout(query), toFilters(query, ctx.today));
      return sendFile(reply, {
        name: `report-${ctx.today}.csv`,
        mediaType: 'text/csv',
        body: toCsv(report.columns, [...report.rows, ...(report.total ? [report.total] : [])]),
      });
    },
  });
  route('GET', '/api/dashboards', { for: ops, handle: listDashboards });
  route('POST', '/api/dashboards', {
    for: ops,
    body: dashboardSchema,
    handle: (ctx, { body }) => saveDashboard(ctx, null, body),
  });
  route('GET', '/api/dashboards/:id', {
    for: ops,
    params: byId,
    handle: (ctx, { params }) => openDashboard(ctx, params.id),
  });
  route('PUT', '/api/dashboards/:id', {
    for: ops,
    params: byId,
    body: dashboardSchema,
    handle: (ctx, { params, body }) => saveDashboard(ctx, params.id, body),
  });
  route('DELETE', '/api/dashboards/:id', {
    for: ops,
    params: byId,
    handle: (ctx, { params }) => deleteDashboard(ctx, params.id),
  });
  route('DELETE', '/api/reports/:id', {
    for: ops,
    params: byId,
    handle: (ctx, { params }) => deleteSavedReport(ctx, params.id),
  });
  route('GET', '/api/reports/:key', {
    for: ops,
    params: reportKey,
    query: filters,
    handle: (ctx, { params, query }) => runReport(ctx, params.key, toFilters(query, ctx.today)),
  });
  route('GET', '/api/reports/:key/file', {
    for: ops,
    params: reportKey,
    query: filters,
    handle: async (ctx, { params, query }, reply) => {
      const used = toFilters(query, ctx.today);
      const report = await runReport(ctx, params.key, used);
      return sendFile(reply, {
        name: `${params.key}-${used.from}-to-${used.to}.csv`,
        mediaType: 'text/csv',
        body: toCsv(report.columns, [...report.rows, ...(report.total ? [report.total] : [])]),
      });
    },
  });
  route('GET', '/api/ledger', {
    for: ops,
    query: z.object({ from: date.optional(), to: date.optional() }),
    handle: (ctx, { query }) => {
      const period = defaultPeriod(ctx.today);
      return listLedger(ctx, { from: query.from ?? period.from, to: query.to ?? period.to });
    },
  });
  route('GET', '/api/ledger/file', {
    for: ops,
    query: z.object({ from: date, to: date }),
    handle: async (ctx, { query }, reply) =>
      sendFile(
        reply,
        services.ports.payouts.ledger(`${query.from}-to-${query.to}`, await listLedger(ctx, query)),
      ),
  });
  route('GET', '/api/year-end/:year', {
    for: ops,
    params: z.object({ year: z.coerce.number().int().min(2000).max(2100) }),
    handle: async (ctx, { params }) => ({
      rows: await yearEndTotals(ctx, params.year),
      questions: TAX_QUESTIONS,
    }),
  });

  route('GET', '/api/scenarios', { for: ops, handle: listScenarios });
  route('POST', '/api/scenarios', {
    for: ops,
    body: z.object({
      name: z.string().trim().min(2).max(80),
      periodFrom: date,
      periodTo: date,
    }),
    handle: async (ctx, { body }) => ({ id: await createScenario(ctx, body) }),
  });
  route('GET', '/api/scenarios/:id', {
    for: ops,
    params: byId,
    handle: (ctx, { params }) => getScenario(ctx, params.id),
  });
  route('PUT', '/api/scenarios/:id', {
    for: ops,
    params: byId,
    body: z.object({
      changes: z.array(scenarioChangeSchema).max(100),
      assumptions: assumptionsSchema,
    }),
    handle: (ctx, { params, body }) => saveScenario(ctx, params.id, body),
  });
  route('POST', '/api/scenarios/:id/run', {
    for: ops,
    params: byId,
    handle: (ctx, { params }) => runScenario(ctx, params.id),
  });
  route('DELETE', '/api/scenarios/:id', {
    for: ops,
    params: byId,
    handle: (ctx, { params }) => deleteScenario(ctx, params.id),
  });

  route('GET', '/api/unmatched', { for: ops, handle: listUnmatched });
  route('POST', '/api/unmatched/:id', {
    for: ops,
    params: byId,
    body: z.discriminatedUnion('action', [
      z.object({
        action: z.literal('MATCH'),
        policyNumber: z.string().trim().min(1, 'Enter a policy number.').max(60),
        amount: positiveAmount.optional(),
        date: date.optional(),
      }),
      z.object({ action: z.literal('DISMISS'), reason }),
    ]),
    handle: (ctx, { params, body }) => repairEvent(ctx, params.id, body),
  });
  route('GET', '/api/import/formats', {
    for: ops,
    handle: async () => FORMATS.map(({ rows: _rows, ...format }) => format),
  });
  route('POST', '/api/import/:kind', {
    for: ops,
    params: z.object({ kind: z.enum(['events', 'policies']) }),
    body: document.extend({
      save: z.boolean().default(false),
      format: z.string().max(20).default('CSV'),
    }),
    handle: (ctx, { params, body }) => {
      const records = recordsIn(
        Buffer.from(body.base64, 'base64').toString('utf8'),
        body.format,
        params.kind,
      );
      return params.kind === 'events'
        ? importEvents(ctx, records, body.save, (row) =>
            parseWith(eventSchema, {
              sourceEventId: row.event_id,
              policyNumber: row.policy_number,
              kind: row.kind?.toUpperCase(),
              date: row.date,
              ...(row.kind?.toUpperCase() === 'ENDED'
                ? { reason: row.reason?.toUpperCase() }
                : { amount: row.amount }),
            }),
          )
        : importPolicies(ctx, services.ports, records, body.save, (row) => ({
            ...parseWith(policySchema.omit({ sellers: true }), {
              number: row.policy_number,
              productCode: row.product_code,
              state: row.state,
              customer: row.customer,
              saleDate: row.sale_date,
              effectiveOn: row.effective_on || row.sale_date,
              termEndsOn: row.term_ends_on,
              annualPremium: row.annual_premium,
              monthlyPremium: row.monthly_premium,
              ...(row.premium_mode ? { premiumMode: row.premium_mode.toUpperCase() } : {}),
              ...(row.paid_by ? { paidBy: row.paid_by.toUpperCase() } : {}),
              ...(row.insured_age ? { insuredAge: row.insured_age } : {}),
            }),
            sellerNpn: row.seller_npn ?? '',
          }));
    },
  });

  // Services we call
  route('GET', '/api/services', {
    for: ops,
    handle: (ctx) => listServices(ctx, services.ports, services.monitor),
  });
  route('POST', '/api/services/:key/retry', {
    for: ops,
    params: byService,
    handle: async (ctx, { params }) => ({
      said: await retryService(ctx, services.ports, params.key),
    }),
  });
  route('PUT', '/api/services/:key/pretend', {
    for: ops,
    params: byService,
    body: z.object({ how: z.enum(['DOWN', 'SLOW']).nullable() }),
    handle: async (ctx, { params, body }) => {
      const service = (await listServices(ctx, services.ports, services.monitor)).find(
        (item) => item.key === params.key,
      );
      if (!services.demo || !service?.simulated)
        throw forbidden('Only a simulator in a demo can pretend to be down.');
      services.monitor.pretend(params.key, body.how);
      return { ok: true };
    },
  });
  route('GET', '/api/keys', { for: ops, handle: listApiKeys });
  route('POST', '/api/keys', {
    for: ops,
    body: z.object({ name: z.string().trim().min(2, 'Name the system.').max(80) }),
    handle: (ctx, { body }) => createApiKey(ctx, body.name),
  });
  route('DELETE', '/api/keys/:id', {
    for: ops,
    params: byId,
    handle: (ctx, { params }) => revokeApiKey(ctx, params.id),
  });

  // For policy administration and billing systems. TXN-9.
  app.get('/api/v1/openapi.json', () => API_DESCRIPTION);
  app.post('/api/v1/policies', (request) =>
    asSystem(services, request, async (ctx) => ({
      id: await recordPolicy(ctx, services.ports, parseWith(policySchema, request.body)),
    })),
  );
  // An application came in. A held appointment is sent now (APT-4).
  app.post('/api/v1/applications', (request) =>
    asSystem(services, request, (ctx) =>
      applicationArrived(ctx, services.ports, parseWith(arrival, request.body)),
    ),
  );
  app.post('/api/v1/events', (request) =>
    asSystem(services, request, async (ctx) => ({
      outcome: await recordEvent(ctx, parseWith(eventSchema, request.body)),
    })),
  );
};
