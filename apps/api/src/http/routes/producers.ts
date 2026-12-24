import type { HierarchyKind } from '@pmc/domain';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { terminateAppointment, requestAppointment } from '../../modules/appointments.js';
import { hierarchyOn, moveProducer, previewMove } from '../../modules/hierarchy.js';
import { approveCase, decideCheck, listCases, verifyTraining } from '../../modules/onboarding.js';
import { getProducer, listProducers, setContract } from '../../modules/producers.js';
import { claimWorkItem, listWorkItems } from '../../modules/work-items.js';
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
    permission: 'producers.read',
    query: z.object({ search: z.string().max(80).default('') }),
    handle: (ctx, { query }) => listProducers(ctx, query.search),
  });
  route('GET', '/api/producers/:id', {
    permission: 'producers.read',
    params: byId,
    handle: (ctx, { params }) => getProducer(ctx, params.id),
  });
  route('POST', '/api/producers/:id/contract', {
    permission: 'producers.write',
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
    permission: 'compliance.decide',
    params: byId,
    body: z.object({ kind: z.enum(['BACKGROUND', 'SANCTIONS']), clear: z.boolean(), reason }),
    handle: (ctx, { params, body }) => decideCheck(ctx, services.ports, params.id, body),
  });
  route('POST', '/api/producers/:id/training/verify', {
    permission: 'producers.write',
    params: byId,
    handle: (ctx, { params }) => verifyTraining(ctx, services.ports, params.id),
  });
  route('POST', '/api/producers/:id/appointments', {
    permission: 'producers.write',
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
    permission: 'producers.read',
    params: byId,
    body: z.object({ forCause: z.boolean(), reason }),
    handle: (ctx, { params, body }) => terminateAppointment(ctx, params.id, body),
  });

  route('GET', '/api/onboarding', { permission: 'producers.read', handle: listCases });
  route('POST', '/api/onboarding/:id/approve', {
    permission: 'producers.write',
    params: byId,
    handle: (ctx, { params }) => approveCase(ctx, services.ports, params.id),
  });

  route('GET', '/api/hierarchy', {
    permission: 'producers.read',
    query: z.object({
      date: date.optional(),
      kind: z.enum(KINDS).default('COMPENSATION'),
      line: productLine.optional(),
    }),
    handle: (ctx, { query }) =>
      hierarchyOn(ctx, query.date ?? ctx.today, query.kind, query.line ?? null),
  });
  route('POST', '/api/hierarchy/preview', {
    permission: 'hierarchy.write',
    body: move,
    handle: (ctx, { body }) => previewMove(ctx, body),
  });
  route('POST', '/api/hierarchy/move', {
    permission: 'hierarchy.write',
    body: move.extend({ reason }),
    handle: (ctx, { body }) => moveProducer(ctx, body),
  });

  route('GET', '/api/work-items', { permission: 'producers.read', handle: listWorkItems });
  route('POST', '/api/work-items/:id/claim', {
    permission: 'producers.read',
    params: byId,
    handle: (ctx, { params }) => claimWorkItem(ctx, params.id),
  });
};
