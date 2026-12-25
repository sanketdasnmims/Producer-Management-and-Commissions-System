import type { HierarchyKind } from '@pmc/domain';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { terminateAppointment, requestAppointment } from '../../modules/appointments.js';
import { addAuthority, decideAuthority } from '../../modules/authority.js';
import { startWorkflows } from '../../modules/workflows.js';
import { setTaxTreatment } from '../../modules/people.js';
import {
  askAgreement,
  decideAgreement,
  endAgreement,
  listAgreements,
} from '../../modules/agreements.js';
import { cancelEnding, endContract, previewEnding } from '../../modules/ending.js';
import { contractEffect } from '../../modules/configuration.js';
import { saleExample } from '../../modules/what-if.js';
import { evidenceFor } from '../../modules/evidence.js';
import { hierarchyOn, previewMove, scheduledMoves } from '../../modules/hierarchy.js';
import { decideCover } from '../../modules/insurance.js';
import { renameLevel } from '../../modules/levels.js';
import {
  addTraining,
  lookUpTraining,
  sendFirstNotice,
  approveCase,
  decideSignature,
  preAppoint,
  decideCheck,
  listCases,
  onboardingFunnel,
  verifyTraining,
} from '../../modules/onboarding.js';
import { getProducer, listProducers, revealTaxId, setContract } from '../../modules/producers.js';
import { assignWorkItem, finishWorkItem, listWorkItems } from '../../modules/work-items.js';
import { type Services, byId, routesFor } from '../route.js';
import { date, positiveAmount, productLine, reason, state } from '../schemas.js';

const KINDS = [
  'COMPENSATION',
  'REPORTING',
  'CONTRACTING',
  'OWNERSHIP',
  'SERVICING',
  'CREDIT',
] as const satisfies readonly HierarchyKind[];

const move = z.object({
  partyId: z.uuid(),
  uplineId: z.uuid(),
  kind: z.enum(KINDS).default('COMPENSATION'),
  productLine: productLine.nullable().default(null),
  effectiveFrom: date,
  reason: z.string().max(500).default(''),
});

export const producerRoutes = (app: FastifyInstance, services: Services): void => {
  const route = routesFor(app, services);

  route('GET', '/api/producers', {
    for: 'OPERATIONS',
    query: z.object({ search: z.string().max(80).default('') }),
    handle: (ctx, { query }) => listProducers(ctx, query.search),
  });
  route('GET', '/api/producers/:id', {
    for: 'OPERATIONS',
    params: byId,
    handle: (ctx, { params }) => getProducer(ctx, params.id),
  });
  const contractTerms = z.object({
    level: z.string().min(1).max(30),
    advanceMonths: z.number().int().min(0).max(12),
    recoveryPct: z.number().min(0).max(100),
    advanceCap: positiveAmount.nullable().optional(),
    advanceCapMonths: z.number().int().min(1).max(60).optional(),
    vesting: z
      .array(z.object({ years: z.number().int().min(0).max(50), pct: z.number().min(0).max(100) }))
      .max(10)
      .nullable()
      .optional(),
    vestingLostForCause: z.boolean().optional(),
    effectiveFrom: date,
  });
  route('POST', '/api/producers/:id/contract', {
    for: 'OPERATIONS',
    params: byId,
    body: contractTerms,
    handle: async (ctx, { params, body }) => {
      await setContract(ctx, params.id, body);
      await startWorkflows(ctx, services.ports, 'CONTRACT_CHANGED', params.id);
    },
  });
  route('PUT', '/api/producers/:id/tax', {
    for: 'OPERATIONS',
    params: byId,
    body: z.object({ treatment: z.enum(['REPORTED', 'NOT_REPORTED', 'WITHHELD']), reason }),
    handle: (ctx, { params, body }) => setTaxTreatment(ctx, params.id, body),
  });
  route('GET', '/api/producers/:id/agreements', {
    for: 'OPERATIONS',
    params: byId,
    handle: (ctx, { params }) => listAgreements(ctx, params.id),
  });
  route('POST', '/api/producers/:id/agreements', {
    for: 'OPERATIONS',
    params: byId,
    body: z.object({
      kind: z.enum(['LOAN', 'DRAW']),
      amount: positiveAmount.nullable().default(null),
      perRun: positiveAmount,
      recoverable: z.boolean().default(true),
      mostOwed: positiveAmount.nullable().default(null),
      startsOn: date,
      endsOn: date.nullable().default(null),
      reason,
    }),
    handle: async (ctx, { params, body }) => ({ id: await askAgreement(ctx, params.id, body) }),
  });
  route('POST', '/api/agreements/:id/decide', {
    for: 'OPERATIONS',
    params: byId,
    body: z.object({ approve: z.boolean() }),
    handle: (ctx, { params, body }) => decideAgreement(ctx, params.id, body.approve),
  });
  route('POST', '/api/agreements/:id/end', {
    for: 'OPERATIONS',
    params: byId,
    body: z.object({ endsOn: date }),
    handle: (ctx, { params, body }) => endAgreement(ctx, params.id, body.endsOn),
  });
  const place = z.object({ state, productLine });
  route('POST', '/api/producers/:id/authority', {
    for: 'OPERATIONS',
    params: byId,
    body: place,
    handle: (ctx, { params, body }) => addAuthority(ctx, services.ports, params.id, body),
  });
  route('POST', '/api/authority/:id', {
    for: 'OPERATIONS',
    params: byId,
    body: z.object({ approve: z.boolean(), reason: reason.optional() }),
    handle: (ctx, { params, body }) => decideAuthority(ctx, services.ports, params.id, body),
  });
  route('POST', '/api/producers/:id/insurance', {
    for: 'OPERATIONS',
    params: byId,
    body: z.object({
      accept: z.boolean(),
      reason: reason.optional(),
      limit: z.number().positive().optional(),
      expiresOn: date.optional(),
    }),
    handle: (ctx, { params, body }) => decideCover(ctx, services.ports, params.id, body),
  });
  route('POST', '/api/producers/:id/first-notice', {
    for: 'OPERATIONS',
    params: byId,
    body: z.object({ kind: z.enum(['BACKGROUND', 'SANCTIONS']) }),
    handle: (ctx, { params, body }) => sendFirstNotice(ctx, services.ports, params.id, body.kind),
  });
  route('POST', '/api/producers/:id/training', {
    for: 'OPERATIONS',
    params: byId,
    body: z.object({
      course: z.string().trim().min(2).max(120),
      provider: z.string().trim().min(2).max(120),
      completedOn: date,
    }),
    handle: (ctx, { params, body }) => addTraining(ctx, services.ports, params.id, body),
  });
  route('GET', '/api/producers/:id/ending', {
    for: 'OPERATIONS',
    params: byId,
    handle: (ctx, { params }) => previewEnding(ctx, params.id),
  });
  route('POST', '/api/producers/:id/ending', {
    for: 'OPERATIONS',
    params: byId,
    body: z.object({
      endsOn: date,
      reason,
      forCause: z.boolean().default(false),
      renewals: z.enum(['KEEP', 'STOP']),
    }),
    handle: async (ctx, { params, body }) => {
      await endContract(ctx, services.ports, params.id, body);
      await startWorkflows(ctx, services.ports, 'LEAVING', params.id);
    },
  });
  route('DELETE', '/api/producers/:id/ending', {
    for: 'OPERATIONS',
    params: byId,
    handle: (ctx, { params }) => cancelEnding(ctx, params.id),
  });
  route('PUT', '/api/levels/:code', {
    for: 'OPERATIONS',
    params: z.object({ code: z.string().min(1).max(30) }),
    body: z.object({ name: z.string().trim().min(2, 'Give it a name.').max(40) }),
    handle: (ctx, { params, body }) => renameLevel(ctx, params.code, body.name),
  });
  route('POST', '/api/producers/:id/checks', {
    for: 'OPERATIONS',
    params: byId,
    body: z.object({ kind: z.enum(['BACKGROUND', 'SANCTIONS']), clear: z.boolean(), reason }),
    handle: (ctx, { params, body }) => decideCheck(ctx, services.ports, params.id, body),
  });
  route('POST', '/api/producers/:id/tax-id', {
    for: 'OPERATIONS',
    params: byId,
    handle: (ctx, { params }) => revealTaxId(ctx, services.ports.files, params.id),
  });
  route('POST', '/api/producers/:id/training/look-up', {
    for: 'OPERATIONS',
    params: byId,
    handle: async (ctx, { params }) => ({
      added: await lookUpTraining(ctx, services.ports, params.id),
    }),
  });
  route('POST', '/api/producers/:id/training/verify', {
    for: 'OPERATIONS',
    params: byId,
    handle: (ctx, { params }) => verifyTraining(ctx, services.ports, params.id),
  });
  route('POST', '/api/producers/:id/appointments', {
    for: 'OPERATIONS',
    params: byId,
    body: z.object({
      state,
      lineOfAuthority: z.enum(['LIFE', 'HEALTH', 'PROPERTY_CASUALTY']),
    }),
    handle: (ctx, { params, body }) =>
      requestAppointment(ctx, services.ports, {
        partyId: params.id,
        ...body,
        firstBusiness: false,
      }),
  });
  route('POST', '/api/appointments/:id/end', {
    for: 'OPERATIONS',
    params: byId,
    body: z.object({ forCause: z.boolean(), reason }),
    handle: (ctx, { params, body }) => terminateAppointment(ctx, services.ports, params.id, body),
  });

  route('GET', '/api/onboarding/funnel', { for: 'OPERATIONS', handle: onboardingFunnel });
  route('GET', '/api/onboarding', { for: 'OPERATIONS', handle: (ctx) => listCases(ctx) });
  route('POST', '/api/onboarding/:id/approve', {
    for: 'OPERATIONS',
    params: byId,
    body: z.object({
      conditions: z
        .array(z.object({ step: z.string().max(41), dueOn: date }))
        .max(10)
        .default([]),
      reason: z.string().trim().max(400).default(''),
    }),
    handle: (ctx, { params, body }) => approveCase(ctx, services.ports, params.id, body),
  });
  route('POST', '/api/onboarding/:id/signature', {
    for: 'OPERATIONS',
    params: byId,
    body: z.object({
      accept: z.boolean(),
      reason: z.string().trim().min(5, 'Say why in a few words.').max(400),
    }),
    handle: (ctx, { params, body }) => decideSignature(ctx, services.ports, params.id, body),
  });
  route('POST', '/api/onboarding/:id/pre-appoint', {
    for: 'OPERATIONS',
    params: byId,
    handle: (ctx, { params }) => preAppoint(ctx, services.ports, params.id),
  });

  route('GET', '/api/hierarchy', {
    for: 'OPERATIONS',
    query: z.object({
      date: date.optional(),
      kind: z.enum(KINDS).default('COMPENSATION'),
      line: productLine.optional(),
    }),
    handle: (ctx, { query }) =>
      hierarchyOn(ctx, query.date ?? ctx.today, query.kind, query.line ?? null),
  });
  route('POST', '/api/hierarchy/preview', {
    for: 'OPERATIONS',
    body: move,
    handle: (ctx, { body }) => previewMove(ctx, body),
  });
  route('GET', '/api/producers/:id/sale-example', {
    for: 'OPERATIONS',
    params: byId,
    query: z.object({ line: productLine.optional() }),
    handle: (ctx, { params, query }) => saleExample(ctx, params.id, query.line ?? null),
  });
  route('POST', '/api/producers/:id/contract/preview', {
    for: 'OPERATIONS',
    params: byId,
    body: contractTerms,
    handle: (ctx, { params, body }) => contractEffect(ctx, params.id, body),
  });
  route('GET', '/api/hierarchy/scheduled', { for: 'OPERATIONS', handle: scheduledMoves });

  route('GET', '/api/work-items', { for: 'OPERATIONS', handle: listWorkItems });
  route('GET', '/api/work-items/:id/evidence', {
    for: 'OPERATIONS',
    params: byId,
    handle: (ctx, { params }) => evidenceFor(ctx, params.id),
  });
  route('POST', '/api/work-items/:id/assign', {
    for: 'OPERATIONS',
    params: byId,
    body: z.object({ userId: z.uuid() }),
    handle: (ctx, { params, body }) => assignWorkItem(ctx, params.id, body.userId),
  });
  route('POST', '/api/work-items/:id/done', {
    for: 'OPERATIONS',
    params: byId,
    body: z.object({ reason }),
    handle: (ctx, { params, body }) => finishWorkItem(ctx, params.id, body.reason),
  });
};
