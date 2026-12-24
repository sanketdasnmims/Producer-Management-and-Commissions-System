import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { draftPlan, finishPlan, loadAgentSetup } from '../../ai/agent.js';
import { respond, understand } from '../../ai/assistant.js';
import { readRateSchedule } from '../../ai/documents.js';
import { changeSchema } from '../../modules/changes.js';
import {
  addChange,
  createChangeSet,
  discardChangeSet,
  getChangeSet,
  listChangeSets,
  releaseChangeSet,
  removeChange,
  testChangeSet,
  undoChangeSet,
} from '../../modules/configuration.js';
import type { Ctx } from '../../modules/context.js';
import { PARAMETERS, loadParameters } from '../../modules/parameters.js';
import { loadPlans, loadRates } from '../../modules/terms.js';
import { type Services, byId, routesFor, withCtx } from '../route.js';
import { document } from '../schemas.js';

const readConfiguration = async (ctx: Ctx) => {
  const values = await loadParameters(ctx);
  return {
    plans: await loadPlans(ctx),
    rates: await loadRates(ctx),
    products: await ctx.tx.query(
      `SELECT code, name, product_line AS "productLine" FROM product ORDER BY product_line, name`,
    ),
    stateRules: await ctx.tx.query(
      `SELECT state, appointment_rule AS "appointmentRule", filing_days AS "filingDays"
       FROM state_rule ORDER BY state`,
    ),
    trainingRules: await ctx.tx.query(
      `SELECT id, product_line AS "productLine", state, course FROM training_rule
       ORDER BY product_line, course`,
    ),
    parameters: Object.entries(PARAMETERS).map(([key, { label, unit }]) => ({
      key,
      label,
      unit,
      value: values[key as keyof typeof values],
    })),
  };
};

export const configurationRoutes = (app: FastifyInstance, services: Services): void => {
  const route = routesFor(app, services);

  route('GET', '/api/configuration', { permission: 'config.read', handle: readConfiguration });
  route('GET', '/api/change-sets', { permission: 'config.read', handle: listChangeSets });
  route('GET', '/api/change-sets/:id', {
    permission: 'config.read',
    params: byId,
    handle: (ctx, { params }) => getChangeSet(ctx, params.id),
  });
  route('POST', '/api/change-sets', {
    permission: 'config.edit',
    body: z.object({
      title: z.string().trim().min(2).max(120),
      prompt: z.string().max(4000).optional(),
    }),
    handle: async (ctx, { body }) => ({ id: await createChangeSet(ctx, body) }),
  });
  route('POST', '/api/change-sets/:id/changes', {
    permission: 'config.edit',
    params: byId,
    body: changeSchema,
    handle: (ctx, { params, body }) => addChange(ctx, params.id, body),
  });
  route('DELETE', '/api/change-sets/:id/changes/:index', {
    permission: 'config.edit',
    params: byId.extend({ index: z.coerce.number().int().min(0) }),
    handle: (ctx, { params }) => removeChange(ctx, params.id, params.index),
  });
  route('POST', '/api/change-sets/:id/test', {
    permission: 'config.edit',
    params: byId,
    handle: (ctx, { params }) => testChangeSet(ctx, params.id),
  });
  route('POST', '/api/change-sets/:id/release', {
    permission: 'config.release',
    params: byId,
    handle: (ctx, { params }) => releaseChangeSet(ctx, params.id),
  });
  route('POST', '/api/change-sets/:id/undo', {
    permission: 'config.release',
    params: byId,
    handle: (ctx, { params }) => undoChangeSet(ctx, params.id),
  });
  route('DELETE', '/api/change-sets/:id', {
    permission: 'config.edit',
    params: byId,
    handle: (ctx, { params }) => discardChangeSet(ctx, params.id),
  });
  route('POST', '/api/configuration/read-schedule', {
    permission: 'config.edit',
    body: document,
    handle: async (ctx, { body }) => readRateSchedule(body, ctx.today),
  });
  route('GET', '/api/audit', {
    permission: 'audit.read',
    query: z.object({ search: z.string().max(80).default('') }),
    handle: (ctx, { query }) =>
      ctx.tx.query(
        `SELECT id::int, at::text, actor, via, action, summary FROM audit_event
         WHERE ($2 OR action <> 'CHECK_DECIDED')
           AND ($1 = '' OR summary ILIKE '%' || $1 || '%' OR actor ILIKE '%' || $1 || '%')
         ORDER BY id DESC LIMIT 200`,
        [query.search, ctx.actor.permissions.has('compliance.decide')],
      ),
  });

  const aiLimit = { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };

  /** Plans only. The browser then carries out each step through the routes above (ADR-005). */
  app.post('/api/agent/plan', aiLimit, async (request) => {
    const { prompt } = z.object({ prompt: z.string().trim().min(3).max(4000) }).parse(request.body);
    const setup = await withCtx(services, request, loadAgentSetup);
    const drafted = await draftPlan(prompt, setup, services.model);
    return withCtx(services, request, async (ctx) => finishPlan(ctx, setup, drafted));
  });

  app.post('/api/assistant', aiLimit, async (request) => {
    const { question } = z
      .object({ question: z.string().trim().min(2).max(1000) })
      .parse(request.body);
    // Signed-out callers are refused before any text reaches a model.
    await withCtx(services, request, async () => undefined);
    const understood = await understand(question, services.model);
    return withCtx(services, request, (ctx) => respond(ctx, understood));
  });
};
