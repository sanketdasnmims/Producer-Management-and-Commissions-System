import type { HierarchyKind } from '@pmc/domain';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { terminateAppointment, requestAppointment } from '../../modules/appointments.js';
import { hierarchyOn, moveProducer, previewMove } from '../../modules/hierarchy.js';
import {
  approveCase,
  decideCheck,
  listCases,
  onboardingFunnel,
  verifyTraining,
} from '../../modules/onboarding.js';
import { getProducer, listProducers, setContract } from '../../modules/producers.js';
import { claimWorkItem, finishWorkItem, listWorkItems } from '../../modules/work-items.js';
import { type Services, byId, routesFor } from '../route.js';
import { date, productLine, reason, state } from '../schemas.js';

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
  route('POST', '/api/producers/:id/contract', {
    for: 'OPERATIONS',
    params: byId,
    body: z.object({
      level: z.string().min(1).max(30),
      advanceMonths: z.number().int().min(0).max(12),
      recoveryPct: z.number().min(0).max(100),
      effectiveFrom: date,
    }),
    handle: (ctx, { params, body }) => setContract(ctx, params.id, body),
  });
  route('POST', '/api/producers/:id/checks', {
    for: 'OPERATIONS',
    params: byId,
    body: z.object({ kind: z.enum(['BACKGROUND', 'SANCTIONS']), clear: z.boolean(), reason }),
    handle: (ctx, { params, body }) => decideCheck(ctx, services.ports, params.id, body),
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
    handle: (ctx, { params }) => approveCase(ctx, services.ports, params.id),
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
  route('POST', '/api/hierarchy/move', {
    for: 'OPERATIONS',
    body: move.extend({ reason }),
    handle: (ctx, { body }) => moveProducer(ctx, body),
  });

  route('GET', '/api/work-items', { for: 'OPERATIONS', handle: listWorkItems });
  route('POST', '/api/work-items/:id/claim', {
    for: 'OPERATIONS',
    params: byId,
    handle: (ctx, { params }) => claimWorkItem(ctx, params.id),
  });
  route('POST', '/api/work-items/:id/done', {
    for: 'OPERATIONS',
    params: byId,
    body: z.object({ reason }),
    handle: (ctx, { params, body }) => finishWorkItem(ctx, params.id, body.reason),
  });
};
