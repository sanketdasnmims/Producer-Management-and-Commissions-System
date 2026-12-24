import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  discardPortalDraft,
  livePortal,
  portalSchema,
  portalState,
  publishPortal,
  restorePortal,
  savePortalDraft,
} from '../../modules/portal.js';
import { type Services, routesFor } from '../route.js';

export const portalRoutes = (app: FastifyInstance, services: Services): void => {
  const route = routesFor(app, services);

  route('GET', '/api/me/portal', { for: 'PRODUCER', handle: livePortal });
  route('GET', '/api/portal', { for: 'OPERATIONS', handle: portalState });
  route('PUT', '/api/portal/draft', {
    for: 'OPERATIONS',
    body: portalSchema,
    handle: (ctx, { body }) => savePortalDraft(ctx, body),
  });
  route('DELETE', '/api/portal/draft', { for: 'OPERATIONS', handle: discardPortalDraft });
  route('POST', '/api/portal/publish', { for: 'OPERATIONS', handle: publishPortal });
  route('POST', '/api/portal/versions/:number/restore', {
    for: 'OPERATIONS',
    params: z.object({ number: z.coerce.number().int().min(1) }),
    handle: (ctx, { params }) => restorePortal(ctx, params.number),
  });
};
