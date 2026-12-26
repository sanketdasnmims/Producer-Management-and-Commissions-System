import { orByRules } from '../../ai/language-model.js';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { readSale } from '../../ai/read-sale.js';
import {
  askRecovery,
  decideRecovery,
  listAdvances,
  listLines,
  postAdjustment,
  replayLine,
  retryHeld,
} from '../../modules/commissions.js';
import { audit } from '../../modules/context.js';
import { getDispute, listDisputes, resolveDispute } from '../../modules/disputes.js';
import {
  askException,
  decideException,
  finalizeProgram,
  listPrograms,
  programStandings,
} from '../../modules/incentives.js';
import {
  approveRun,
  discardRun,
  getRun,
  listRuns,
  payRun,
  ledgerFile,
  paymentFile,
  prepareRun,
} from '../../modules/runs.js';
import { approveProfit, profitResults, saveProfitResult } from '../../modules/profit.js';
import {
  PAID_BY,
  PREMIUM_MODES,
  changePolicyDetails,
  listPolicies,
  recordEvent,
  recordPolicy,
} from '../../modules/sales.js';
import { loadPlans } from '../../modules/terms.js';
import { previewTransfer, transferBook } from '../../modules/transfers.js';
import { sendFile } from '../files.js';
import { type Services, byId, routesFor, fileModelOf } from '../route.js';
import {
  amount,
  date,
  frequency,
  percent,
  positiveAmount,
  productLine,
  reason,
  state,
  upload,
} from '../schemas.js';

const eventBase = {
  sourceEventId: z.string().min(1).max(120),
  policyNumber: z.string().min(1).max(60),
  date,
};
export const eventSchema = z.discriminatedUnion('kind', [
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

export const policySchema = z.object({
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
  insuredAge: z.coerce.number().int().min(0).max(120).optional(),
  faceAmount: positiveAmount.optional(),
  premiumMode: z.enum(PREMIUM_MODES).optional(),
  paidBy: z.enum(PAID_BY).optional(),
  servicingId: z.uuid().optional(),
  sellers: z
    .array(
      z.object({
        partyId: z.uuid(),
        planCode: z.string().min(1).optional(),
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
  z.object({ action: z.literal('SPREAD'), perRun: positiveAmount, reason }),
  z.object({ action: z.literal('WRITE_OFF'), amount: positiveAmount, reason }),
]);

export const commissionRoutes = (app: FastifyInstance, services: Services): void => {
  const route = routesFor(app, services);

  route('GET', '/api/policies', {
    for: 'OPERATIONS',
    query: z.object({
      search: z.string().max(80).default(''),
      partyId: z.uuid().optional(),
      line: productLine.optional(),
    }),
    handle: (ctx, { query }) =>
      listPolicies(ctx, {
        search: query.search,
        line: query.line,
        ...(query.partyId ? { partyIds: [query.partyId] } : {}),
      }),
  });
  /** FIX-32: offers who sold it and in what shares. Nothing is saved until a person records it. */
  route('POST', '/api/policies/read-contract', {
    for: 'OPERATIONS',
    body: upload,
    handle: async (ctx) => ({
      parties: await ctx.tx.query<{ id: string; name: string; npn: string | null }>(
        `SELECT id, name, npn FROM party WHERE status <> 'PROSPECT'`,
      ),
      plans: await loadPlans(ctx),
      products: await ctx.tx.query<{ code: string; name: string }>(
        'SELECT code, name FROM product',
      ),
    }),
    after: async (known, body, run) =>
      orByRules(await fileModelOf(services, run), (model) =>
        readSale(body, { ...known, today: services.today() }, model),
      ),
  });
  route('POST', '/api/policies', {
    for: 'OPERATIONS',
    body: policySchema.extend({ contract: z.string().trim().max(200).optional() }),
    handle: async (ctx, { body: { contract, ...policy } }) => {
      const id = await recordPolicy(ctx, services.ports, policy);
      if (contract)
        await audit(ctx, {
          action: 'SHARES_CONFIRMED',
          subject: ['policy', id],
          summary: `Sellers and shares of ${policy.number} read from ${contract} and confirmed`,
          after: { sellers: policy.sellers },
        });
      return { id };
    },
  });
  route('POST', '/api/events', {
    for: 'OPERATIONS',
    body: eventSchema,
    handle: async (ctx, { body }) => ({ outcome: await recordEvent(ctx, body) }),
  });
  route('PUT', '/api/policies/:id/details', {
    for: 'OPERATIONS',
    params: byId,
    body: z.object({
      servicingId: z.uuid().nullable(),
      premiumMode: z.enum(PREMIUM_MODES).nullable(),
      paidBy: z.enum(PAID_BY).nullable(),
    }),
    handle: (ctx, { params, body }) => changePolicyDetails(ctx, params.id, body),
  });
  route('POST', '/api/policies/:id/retry', {
    for: 'OPERATIONS',
    params: byId,
    handle: (ctx, { params }) => retryHeld(ctx, params.id),
  });

  route('GET', '/api/lines', {
    for: 'OPERATIONS',
    query: z.object({
      partyId: z.uuid().optional(),
      policyId: z.uuid().optional(),
      runId: z.uuid().optional(),
    }),
    handle: (ctx, { query }) => listLines(ctx, query),
  });
  route('GET', '/api/lines/:id/replay', {
    for: 'OPERATIONS',
    params: byId,
    handle: (ctx, { params }) => replayLine(ctx, params.id),
  });
  route('POST', '/api/adjustments', {
    for: 'OPERATIONS',
    body: z.object({ partyId: z.uuid(), amount, reason, correctsId: z.uuid().nullish() }),
    handle: async (ctx, { body }) => ({
      id: await postAdjustment(ctx, { ...body, correctsId: body.correctsId ?? null }),
    }),
  });
  route('GET', '/api/advances', {
    for: 'OPERATIONS',
    query: z.object({ partyId: z.uuid().optional() }),
    handle: (ctx, { query }) => listAdvances(ctx, query.partyId ?? null),
  });
  route('POST', '/api/advances/:id', {
    for: 'OPERATIONS',
    params: byId,
    body: recovery,
    handle: (ctx, { params, body }) => askRecovery(ctx, params.id, body),
  });
  route('POST', '/api/recovery/:id', {
    for: 'OPERATIONS',
    params: byId,
    body: z.object({ approve: z.boolean() }),
    handle: (ctx, { params, body }) => decideRecovery(ctx, params.id, body.approve),
  });
  const transfer = z.object({
    fromId: z.uuid(),
    toId: z.uuid(),
    policyIds: z.array(z.uuid()).min(1).max(5000).nullable().default(null),
    effectiveFrom: date,
    reason: reason.default('Preview'),
  });
  route('POST', '/api/transfers/preview', {
    for: 'OPERATIONS',
    body: transfer,
    handle: (ctx, { body }) => previewTransfer(ctx, body),
  });
  route('POST', '/api/transfers', {
    for: 'OPERATIONS',
    body: transfer.extend({ reason }),
    handle: async (ctx, { body }) => ({ moved: await transferBook(ctx, body) }),
  });

  route('GET', '/api/runs', { for: 'OPERATIONS', handle: listRuns });
  route('GET', '/api/runs/:id', {
    for: 'OPERATIONS',
    params: byId,
    handle: (ctx, { params }) => getRun(ctx, params.id),
  });
  route('POST', '/api/runs', {
    for: 'OPERATIONS',
    body: z.object({ frequency, periodEnd: date }),
    handle: async (ctx, { body }) => ({ id: await prepareRun(ctx, body) }),
  });
  route('POST', '/api/runs/:id/approve', {
    for: 'OPERATIONS',
    params: byId,
    handle: (ctx, { params }) => approveRun(ctx, params.id),
  });
  route('POST', '/api/runs/:id/pay', {
    for: 'OPERATIONS',
    params: byId,
    handle: (ctx, { params }) => payRun(ctx, params.id),
  });
  route('DELETE', '/api/runs/:id', {
    for: 'OPERATIONS',
    params: byId,
    handle: (ctx, { params }) => discardRun(ctx, params.id),
  });
  route('GET', '/api/runs/:id/files/:file', {
    for: 'OPERATIONS',
    params: byId.extend({ file: z.enum(['payments', 'ledger']) }),
    handle: async (ctx, { params }, reply) => {
      const make = params.file === 'payments' ? paymentFile : ledgerFile;
      return sendFile(reply, await make(ctx, services.ports, params.id));
    },
  });

  route('GET', '/api/profit-programs/:id', {
    for: 'OPERATIONS',
    params: byId,
    handle: (ctx, { params }) => profitResults(ctx, params.id),
  });
  route('POST', '/api/profit-programs/:id', {
    for: 'OPERATIONS',
    params: byId,
    body: z.object({
      partyId: z.uuid(),
      earnedPremium: positiveAmount,
      priorPremium: positiveAmount.default('0'),
      incurredLosses: positiveAmount,
    }),
    handle: (ctx, { params, body }) => saveProfitResult(ctx, params.id, body),
  });
  route('POST', '/api/profit-results/:id/approve', {
    for: 'OPERATIONS',
    params: byId,
    handle: (ctx, { params }) => approveProfit(ctx, params.id),
  });
  route('GET', '/api/programs', { for: 'OPERATIONS', handle: listPrograms });
  route('GET', '/api/programs/:id', {
    for: 'OPERATIONS',
    params: byId,
    handle: (ctx, { params }) => programStandings(ctx, params.id),
  });
  route('POST', '/api/programs/:id/exceptions', {
    for: 'OPERATIONS',
    params: byId,
    body: z.object({
      partyId: z.uuid(),
      kind: z.enum(['LEAVE_OUT', 'LEVEL', 'AMOUNT']),
      value: z.string().trim().max(40).default(''),
      reason,
    }),
    handle: (ctx, { params, body }) => askException(ctx, params.id, body),
  });
  route('POST', '/api/program-exceptions/:id/decide', {
    for: 'OPERATIONS',
    params: byId,
    body: z.object({ approve: z.boolean() }),
    handle: (ctx, { params, body }) => decideException(ctx, params.id, body.approve),
  });
  route('POST', '/api/programs/:id/finalize', {
    for: 'OPERATIONS',
    params: byId,
    handle: (ctx, { params }) => finalizeProgram(ctx, params.id),
  });

  route('GET', '/api/disputes', {
    for: 'OPERATIONS',
    handle: (ctx) => listDisputes(ctx, null),
  });
  route('GET', '/api/disputes/:id', {
    for: 'OPERATIONS',
    params: byId,
    handle: (ctx, { params }) => getDispute(ctx, params.id),
  });
  route('POST', '/api/disputes/:id/resolve', {
    for: 'OPERATIONS',
    params: byId,
    body: z.object({ reply: z.string().trim().min(3).max(2000), amount: amount.nullable() }),
    handle: (ctx, { params, body }) => resolveDispute(ctx, params.id, body),
  });
};
