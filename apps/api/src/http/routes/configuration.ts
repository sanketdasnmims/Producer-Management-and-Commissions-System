import { aiInput, aiServices } from '../../ai/providers.js';
import { orByRules } from '../../ai/language-model.js';
import { checkKey, keyFor, readAi, removeKey, saveKey } from '../../modules/ai-connection.js';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { draftPlan, finishPlan, loadAgentSetup } from '../../ai/agent.js';
import { investigate } from '../../ai/investigate.js';
import { findWork, plainWork, thinkAbout } from '../../ai/work.js';
import { SORTS, WEIGHTS, listPriorities } from '../../modules/priorities.js';
import { partsOf, respond, together, understand } from '../../ai/assistant.js';
import { readRateSchedule } from '../../ai/documents.js';
import { changeSchema } from '../../modules/changes.js';
import {
  addChange,
  addChanges,
  effectOf,
  createChangeSet,
  discardChangeSet,
  getChangeSet,
  listChangeSets,
  releaseChangeSet,
  removeChange,
  testChangeSet,
  undoChangeSet,
} from '../../modules/configuration.js';
import { type Ctx, seesSensitive } from '../../modules/context.js';
import { listProfitPrograms } from '../../modules/profit.js';
import { listPrograms } from '../../modules/incentives.js';
import { PARAMETERS, loadParameters } from '../../modules/parameters.js';
import { CONDITIONS, TEMPLATES, TRIGGERS, workflowSchema } from '../../modules/workflow-rules.js';
import {
  createWorkflow,
  deleteWorkflow,
  finishStep,
  listRunsOf,
  listWorkflows,
  publishWorkflow,
  saveWorkflowDraft,
  switchWorkflow,
  testWorkflow,
} from '../../modules/workflows.js';
import { tryPlan } from '../../modules/what-if.js';
import { loadPlans, loadRates } from '../../modules/terms.js';
import { forbidden, invalid } from '../errors.js';
import {
  type Services,
  byId,
  requireSignIn,
  routesFor,
  withCtx,
  type Run,
  fileModelOf,
  modelOf,
} from '../route.js';
import { percent, positiveAmount, state, upload } from '../schemas.js';

const readConfiguration = async (ctx: Ctx) => {
  const values = await loadParameters(ctx);
  const caps = await ctx.tx.query<{ code: string; cap: string | null }>(
    'SELECT code, advance_cap::text AS cap FROM commission_plan',
  );
  return {
    plans: (await loadPlans(ctx)).map((plan) => ({
      ...plan,
      advanceCap: caps.find((row) => row.code === plan.code)?.cap ?? null,
    })),
    rates: await loadRates(ctx),
    products: await ctx.tx.query(
      `SELECT code, name, product_line AS "productLine", advance_months AS "advanceMonths",
              (SELECT code FROM legal_entity WHERE id = product.entity_id) AS "entityCode"
       FROM product ORDER BY product_line, name`,
    ),
    entities: await ctx.tx.query('SELECT id, code, name, naic FROM legal_entity ORDER BY name'),
    programs: await listPrograms(ctx),
    profitPrograms: await listProfitPrograms(ctx),
    holdRules: await ctx.tx.query(
      `SELECT code, kind, value::float AS value, states, levels, reason, is_on AS "isOn" FROM hold_rule ORDER BY code`,
    ),
    stateRules: await ctx.tx.query(
      `SELECT state, appointment_rule AS "appointmentRule", filing_days AS "filingDays",
              appointment_fee::text AS "appointmentFee", renewal_fee::text AS "renewalFee",
              education_hours AS "educationHours", education_months AS "educationMonths",
              education_kinds AS "educationKinds"
       FROM state_rule ORDER BY state`,
    ),
    trainingRules: await ctx.tx.query(
      `SELECT id, product_line AS "productLine", state, course FROM training_rule
       ORDER BY product_line, course`,
    ),
    assignments: await ctx.tx.query(
      `SELECT a.id, a.party_id AS "partyId", p.name AS "partyName", a.product_line AS "productLine",
              a.plan_code AS "planCode", a.effective_from AS "effectiveFrom", a.effective_to AS "effectiveTo"
       FROM plan_assignment a JOIN party p ON p.id = a.party_id ORDER BY p.name, a.effective_from`,
    ),
    policiesByPlan: await ctx.tx.query(
      'SELECT plan_code AS "planCode", count(*)::int AS policies FROM policy_seller GROUP BY plan_code',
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

  route('GET', '/api/configuration', { for: 'OPERATIONS', handle: readConfiguration });
  route('GET', '/api/change-sets', { for: 'OPERATIONS', handle: listChangeSets });
  route('GET', '/api/change-sets/:id', {
    for: 'OPERATIONS',
    params: byId,
    handle: (ctx, { params }) => getChangeSet(ctx, params.id),
  });
  route('POST', '/api/change-sets', {
    for: 'OPERATIONS',
    body: z.object({
      title: z.string().trim().min(2).max(120),
      prompt: z.string().max(4000).optional(),
    }),
    handle: async (ctx, { body }) => ({ id: await createChangeSet(ctx, body) }),
  });
  route('POST', '/api/change-sets/:id/changes', {
    for: 'OPERATIONS',
    params: byId,
    body: changeSchema,
    handle: (ctx, { params, body }) => addChange(ctx, params.id, body),
  });
  route('POST', '/api/changes/effect', {
    for: 'OPERATIONS',
    // One change from a form, or every step of the agent's plan together.
    body: z.union([
      changeSchema.transform((change) => [change]),
      z.array(changeSchema).min(1).max(200),
    ]),
    handle: (ctx, { body }) => effectOf(ctx, body),
  });
  route('POST', '/api/change-sets/:id/changes/many', {
    for: 'OPERATIONS',
    params: byId,
    body: z.object({ changes: z.array(changeSchema).min(1).max(1000) }),
    handle: (ctx, { params, body }) => addChanges(ctx, params.id, body.changes),
  });
  route('DELETE', '/api/change-sets/:id/changes/:index', {
    for: 'OPERATIONS',
    params: byId.extend({ index: z.coerce.number().int().min(0) }),
    handle: (ctx, { params }) => removeChange(ctx, params.id, params.index),
  });
  route('POST', '/api/change-sets/:id/test', {
    for: 'OPERATIONS',
    params: byId,
    handle: (ctx, { params }) => testChangeSet(ctx, params.id),
  });
  route('POST', '/api/change-sets/:id/release', {
    for: 'OPERATIONS',
    params: byId,
    handle: (ctx, { params }) => releaseChangeSet(ctx, services.ports, params.id),
  });
  route('POST', '/api/change-sets/:id/undo', {
    for: 'OPERATIONS',
    params: byId,
    handle: (ctx, { params }) => undoChangeSet(ctx, params.id),
  });
  route('DELETE', '/api/change-sets/:id', {
    for: 'OPERATIONS',
    params: byId,
    handle: (ctx, { params }) => discardChangeSet(ctx, params.id),
  });
  route('POST', '/api/what-if', {
    for: 'OPERATIONS',
    body: z.object({
      productCode: z.string().min(1),
      state,
      premium: positiveAmount,
      policyYear: z.number().int().min(1).max(30).default(1),
      employees: positiveAmount.default('0'),
      insuredAge: z.number().int().min(0).max(120).nullable().optional(),
      faceAmount: z.union([z.literal(''), positiveAmount]).optional(),
      changeSetId: z.uuid().nullable().default(null),
      sellers: z
        .array(z.object({ partyId: z.uuid(), planCode: z.string().min(1), pct: percent }))
        .min(1)
        .max(5),
    }),
    handle: (ctx, { body }) => tryPlan(ctx, body, body.changeSetId),
  });
  route('POST', '/api/configuration/read-schedule', {
    for: 'OPERATIONS',
    body: upload,
    handle: async (ctx) => (await loadParameters(ctx)).ai_confidence_min,
    after: async (minimumConfidence, body, run) =>
      orByRules(await fileModelOf(services, run), (model) =>
        readRateSchedule(body, services.today(), { model, minimumConfidence }),
      ),
  });
  route('GET', '/api/workflows', {
    for: 'OPERATIONS',
    handle: async (ctx) => ({
      workflows: await listWorkflows(ctx),
      templates: TEMPLATES,
      triggers: TRIGGERS,
      conditions: CONDITIONS,
      people: await ctx.tx.query(
        "SELECT id, name FROM app_user WHERE role = 'OPERATIONS' ORDER BY name",
      ),
    }),
  });
  route('POST', '/api/workflows', {
    for: 'OPERATIONS',
    body: z.object({ template: z.number().int().min(0).nullable().default(null) }),
    handle: async (ctx, { body }) => ({ id: await createWorkflow(ctx, body.template) }),
  });
  route('PUT', '/api/workflows/:id', {
    for: 'OPERATIONS',
    params: byId,
    body: workflowSchema,
    handle: (ctx, { params, body }) => saveWorkflowDraft(ctx, params.id, body),
  });
  route('POST', '/api/workflows/:id/test', {
    for: 'OPERATIONS',
    params: byId,
    body: z.object({ partyId: z.uuid() }),
    handle: (ctx, { params, body }) => testWorkflow(ctx, params.id, body.partyId),
  });
  route('POST', '/api/workflows/:id/live', {
    for: 'OPERATIONS',
    params: byId,
    handle: (ctx, { params }) => publishWorkflow(ctx, params.id),
  });
  route('POST', '/api/workflows/:id/switch', {
    for: 'OPERATIONS',
    params: byId,
    body: z.object({ on: z.boolean() }),
    handle: (ctx, { params, body }) => switchWorkflow(ctx, params.id, body.on),
  });
  route('DELETE', '/api/workflows/:id', {
    for: 'OPERATIONS',
    params: byId,
    handle: (ctx, { params }) => deleteWorkflow(ctx, params.id),
  });
  route('POST', '/api/workflow-steps/:id/finish', {
    for: 'OPERATIONS',
    params: byId,
    body: z.object({ note: z.string().trim().max(500).default('') }),
    handle: (ctx, { params, body }) => finishStep(ctx, services.ports, params.id, body.note),
  });
  route('GET', '/api/producers/:id/workflows', {
    for: 'OPERATIONS',
    params: byId,
    handle: (ctx, { params }) => listRunsOf(ctx, params.id),
  });
  route('GET', '/api/audit', {
    for: 'OPERATIONS',
    query: z.object({ search: z.string().max(80).default('') }),
    handle: (ctx, { query }) =>
      ctx.tx.query(
        `SELECT id::int, at::text, actor, via, action, summary, before, after FROM audit_event
         WHERE ($1 = '' OR summary ILIKE '%' || $1 || '%' OR actor ILIKE '%' || $1 || '%')
           AND ($2 OR action NOT IN ('CHECK_DECIDED', 'REGULATORY_ACTION'))
         ORDER BY id DESC LIMIT 200`,
        [query.search, seesSensitive(ctx)],
      ),
  });

  route('GET', '/api/ai-connection', {
    for: 'OPERATIONS',
    handle: (ctx) => readAi(ctx, services.model !== null),
  });
  // Tried first and saved after, so a key that does not work never replaces one that does.
  app.put(
    '/api/ai-connection',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request) => {
      if (requireSignIn(request).actor.role !== 'OPERATIONS') throw forbidden();
      const { key: typed, ...choice } = aiInput.parse(request.body);
      const run: Run = (work) => withCtx(services, request, work);
      const key = await run((ctx) => keyFor(ctx, services.ports.files, typed, choice));
      await checkKey(services.connectModel, key, choice);
      await run((ctx) => saveKey(ctx, services.ports.files, key, choice));
      return { ok: true };
    },
  );
  route('GET', '/api/ai-services', {
    for: 'OPERATIONS',
    handle: () => Promise.resolve(aiServices()),
  });
  route('DELETE', '/api/ai-connection', { for: 'OPERATIONS', handle: removeKey });
  const aiLimit = { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };

  /** Plans only. The browser then carries out each step through the routes above (ADR-005). */
  app.post('/api/agent/plan', aiLimit, async (request) => {
    if (requireSignIn(request).actor.role !== 'OPERATIONS') throw forbidden();
    const ask = z
      .object({
        prompt: z.string().trim().min(1).max(4000),
        earlier: z
          .object({
            request: z.string().max(4000),
            answers: z.array(z.string().max(4000)).max(20),
          })
          .nullable()
          .default(null),
      })
      .parse(request.body);
    const setup = await withCtx(services, request, loadAgentSetup);
    const model = await modelOf(services, (work) => withCtx(services, request, work));
    // The rules step in when the model cannot be reached. A plan it got wrong is refused, not replaced.
    return orByRules(model, async (chosen) => {
      const drafted = await draftPlan(ask, setup, chosen).catch((failure: unknown) => {
        if (failure instanceof z.ZodError)
          throw invalid('No safe plan could be made from that. Say it another way.');
        throw failure;
      });
      return finishPlan(setup, drafted);
    });
  });

  app.post('/api/assistant', aiLimit, async (request) => {
    const { question, earlier } = z
      .object({
        question: z.string().trim().min(2).max(1000),
        /** What was said before in this talk, so "and last year?" makes sense. */
        earlier: z
          .array(z.object({ question: z.string().max(1000), answer: z.string().max(6000) }))
          .max(6)
          .default([]),
      })
      .parse(request.body);
    const run: Run = (work) => withCtx(services, request, work);
    // Signed-out callers are refused before any text reaches a model.
    const model = await modelOf(services, run);
    return orByRules(model?.research ? model : null, async (chosen) => {
      if (chosen) return investigate(chosen, run, question, earlier);
      // A model that failed a moment ago is not asked again. One that only sorts questions is.
      const sorter = model?.research ? null : model;
      const parts = await Promise.all(partsOf(question).map((part) => understand(part, sorter)));
      return run(async (ctx) => {
        const answers = [];
        for (const part of parts) answers.push(await respond(ctx, part));
        return together(answers);
      });
    });
  });

  route('GET', '/api/priorities', {
    for: 'OPERATIONS',
    query: z.object({ sort: z.enum(SORTS).default('IMPORTANCE') }),
    handle: async (ctx, { query }) => ({
      weights: WEIGHTS,
      items: await listPriorities(ctx, query.sort),
    }),
  });

  /** ADR-009: finds the cause and prepares the next step. It changes nothing. */
  // Twice as many, because each step taken is followed by another look.
  const workLimit = { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };
  app.post('/api/agent/work', workLimit, async (request) => {
    if (requireSignIn(request).actor.role !== 'OPERATIONS') throw forbidden();
    const { key, tried } = z
      .object({
        key: z.string().min(3).max(120),
        /** Steps already taken in this sitting, so the same one is not offered again. */
        tried: z.array(z.string().max(200)).max(30).default([]),
      })
      .parse(request.body);
    const run: Run = (work) => withCtx(services, request, work);
    const work = await run((ctx) => findWork(ctx, key, tried));
    return orByRules(await modelOf(services, run), (chosen) =>
      chosen ? thinkAbout(chosen, run, work) : Promise.resolve(plainWork(work)),
    );
  });
};
