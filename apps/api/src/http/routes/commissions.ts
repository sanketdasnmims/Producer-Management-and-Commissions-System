import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  changeRecovery,
  listAdvances,
  listLines,
  postAdjustment,
  replayLine,
  retryHeld,
} from '../../modules/commissions.js';
import { getDispute, listDisputes, resolveDispute } from '../../modules/disputes.js';
import { finalizeProgram, listPrograms, programStandings } from '../../modules/incentives.js';
import { insights } from '../../modules/insights.js';
import {
  approveRun,
  discardRun,
  getRun,
  listRuns,
  payRun,
  paymentFile,
  prepareRun,
} from '../../modules/runs.js';
import { listPolicies, recordEvent, recordPolicy } from '../../modules/sales.js';
import { type Services, byId, routesFor } from '../route.js';
import { amount, date, frequency, percent, positiveAmount, reason, state } from '../schemas.js';

const eventBase = {
  sourceEventId: z.string().min(1).max(120),
  policyNumber: z.string().min(1).max(60),
  date,
};
const event = z.discriminatedUnion('kind', [
  z.object({
    ...eventBase,
    kind: z.enum(['ISSUED', 'COLLECTED', 'ENROLLMENT', 'ACCOUNT_VALUE']),
    amount: positiveAmount,
  }),
  z.object({
    ...eventBase,
    kind: z.literal('ENDED'),
    reason: z.enum([
      'FREE_LOOK',
      'RESCINDED',
      'LAPSED',
      'CANCELLED',
      'SURRENDERED',
      'DEATH',
      'CARRIER_ERROR',
    ]),
  }),
]);

const policy = z.object({
  number: z.string().min(1).max(60),
  productCode: z.string().min(1),
  state,
  customer: z.string().min(1).max(120),
  saleDate: date,
  effectiveOn: date,
  termEndsOn: date,
  annualPremium: positiveAmount,
  monthlyPremium: positiveAmount,
  targetPremium: positiveAmount.optional(),
  sellers: z
    .array(
      z.object({
        partyId: z.uuid(),
        planCode: z.string().min(1),
        premiumPct: percent,
        creditPct: percent.optional(),
      }),
    )
    .min(1)
    .max(10),
});

const recovery = z.discriminatedUnion('action', [
  z.object({ action: z.literal('PAUSE'), until: date, reason }),
  z.object({ action: z.literal('SET_PERCENT'), percent: z.number().min(0).max(100), reason }),
  z.object({ action: z.literal('WRITE_OFF'), amount: positiveAmount, reason }),
]);

export const commissionRoutes = (app: FastifyInstance, services: Services): void => {
  const route = routesFor(app, services);

  route('GET', '/api/policies', {
    permission: 'commissions.read',
    query: z.object({ search: z.string().max(80).default('') }),
    handle: (ctx, { query }) => listPolicies(ctx, query),
  });
  route('POST', '/api/policies', {
    permission: 'sales.write',
    body: policy,
    handle: async (ctx, { body }) => ({ id: await recordPolicy(ctx, services.ports, body) }),
  });
  route('POST', '/api/events', {
    permission: 'sales.write',
    body: event,
    handle: async (ctx, { body }) => ({ outcome: await recordEvent(ctx, body) }),
  });
  route('POST', '/api/policies/:id/retry', {
    permission: 'commissions.adjust',
    params: byId,
    handle: (ctx, { params }) => retryHeld(ctx, params.id),
  });

  route('GET', '/api/lines', {
    permission: 'commissions.read',
    query: z.object({
      partyId: z.uuid().optional(),
      policyId: z.uuid().optional(),
      runId: z.uuid().optional(),
    }),
    handle: (ctx, { query }) => listLines(ctx, query),
  });
  route('GET', '/api/lines/:id/replay', {
    permission: 'commissions.read',
    params: byId,
    handle: (ctx, { params }) => replayLine(ctx, params.id),
  });
  route('POST', '/api/adjustments', {
    permission: 'commissions.adjust',
    body: z.object({ partyId: z.uuid(), amount, reason, correctsId: z.uuid().nullish() }),
    handle: async (ctx, { body }) => ({
      id: await postAdjustment(ctx, { ...body, correctsId: body.correctsId ?? null }),
    }),
  });
  route('GET', '/api/advances', {
    permission: 'commissions.read',
    query: z.object({ partyId: z.uuid().optional() }),
    handle: (ctx, { query }) => listAdvances(ctx, query.partyId ?? null),
  });
  route('POST', '/api/advances/:id', {
    permission: 'commissions.adjust',
    params: byId,
    body: recovery,
    handle: (ctx, { params, body }) => changeRecovery(ctx, params.id, body),
  });

  route('GET', '/api/runs', { permission: 'commissions.read', handle: listRuns });
  route('GET', '/api/runs/:id', {
    permission: 'commissions.read',
    params: byId,
    handle: (ctx, { params }) => getRun(ctx, params.id),
  });
  route('POST', '/api/runs', {
    permission: 'runs.prepare',
    body: z.object({ frequency, periodEnd: date }),
    handle: async (ctx, { body }) => ({ id: await prepareRun(ctx, body) }),
  });
  route('POST', '/api/runs/:id/approve', {
    permission: 'runs.approve',
    params: byId,
    handle: (ctx, { params }) => approveRun(ctx, params.id),
  });
  route('POST', '/api/runs/:id/pay', {
    permission: 'runs.pay',
    params: byId,
    handle: (ctx, { params }) => payRun(ctx, params.id),
  });
  route('DELETE', '/api/runs/:id', {
    permission: 'runs.prepare',
    params: byId,
    handle: (ctx, { params }) => discardRun(ctx, params.id),
  });
  route('GET', '/api/runs/:id/payment-file', {
    permission: 'runs.pay',
    params: byId,
    handle: async (ctx, { params }, reply) => {
      const csv = await paymentFile(ctx, params.id);
      reply
        .header('content-type', 'text/csv; charset=utf-8')
        .header('content-disposition', 'attachment; filename="payments.csv"');
      return csv;
    },
  });

  route('GET', '/api/programs', { permission: 'commissions.read', handle: listPrograms });
  route('GET', '/api/programs/:id', {
    permission: 'commissions.read',
    params: byId,
    handle: (ctx, { params }) => programStandings(ctx, params.id),
  });
  route('POST', '/api/programs/:id/finalize', {
    permission: 'commissions.approve',
    params: byId,
    handle: (ctx, { params }) => finalizeProgram(ctx, params.id),
  });

  route('GET', '/api/disputes', {
    permission: 'commissions.read',
    handle: (ctx) => listDisputes(ctx, null),
  });
  route('GET', '/api/disputes/:id', {
    permission: 'commissions.read',
    params: byId,
    handle: (ctx, { params }) => getDispute(ctx, params.id),
  });
  route('POST', '/api/disputes/:id/resolve', {
    permission: 'disputes.work',
    params: byId,
    body: z.object({ reply: z.string().trim().min(3).max(2000), amount: amount.nullable() }),
    handle: (ctx, { params, body }) => resolveDispute(ctx, params.id, body),
  });
  route('GET', '/api/insights', { permission: 'commissions.read', handle: insights });
};
