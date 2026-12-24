import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { readInsurance } from '../../ai/documents.js';
import type { Ctx } from '../../modules/context.js';
import {
  answerStep,
  attachCertificate,
  readInvitation,
  startOnboarding,
  viewByToken,
} from '../../modules/onboarding.js';
import { loadParameters } from '../../modules/parameters.js';
import { livePortal } from '../../modules/portal.js';
import { notFound } from '../errors.js';
import type { Services } from '../route.js';
import { date, document, productLine, state } from '../schemas.js';

const application = z.object({
  npn: z.string().regex(/^\d{5,10}$/, 'An NPN has 5 to 10 digits.'),
  name: z.string().trim().min(2).max(120),
  email: z.email('Enter a full email address.'),
  states: z.array(state).min(1, 'Choose at least one state.').max(50),
  lines: z.array(productLine).min(1, 'Choose at least one product line.'),
  invitation: z.string().min(20).max(100).optional(),
});

const answer = z.discriminatedUnion('step', [
  z.object({ step: z.literal('consent'), agreed: z.literal(true) }),
  z.object({
    step: z.literal('insurance'),
    carrier: z.string().trim().min(2).max(120),
    limit: z.number().positive(),
    expiresOn: date,
  }),
  z.object({
    step: z.literal('training'),
    course: z.string().trim().min(2).max(120),
    provider: z.string().trim().min(2).max(120),
    completedOn: date,
  }),
  z.object({
    step: z.literal('question'),
    key: z.string().max(60),
    answer: z.string().trim().min(1, 'Please answer this.').max(500),
  }),
  z.object({ step: z.literal('signature'), signedName: z.string().trim().min(3).max(120) }),
]);

/** For applicants, who have no account yet. A secret in a header stands in for signing in. */
export const applicationRoutes = (app: FastifyInstance, services: Services): void => {
  const limited = { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };

  const forCarrier = async <T>(
    request: FastifyRequest,
    work: (ctx: Ctx) => Promise<T>,
  ): Promise<T> => {
    const { slug } = z.object({ slug: z.string().max(60) }).parse(request.params);
    const [tenant] = await services.db.system((tx) =>
      tx.query<{ id: string }>('SELECT id FROM tenant WHERE slug = $1', [slug]),
    );
    if (!tenant) throw notFound('That carrier');
    return services.db.tenant(tenant.id, (tx) =>
      work({
        tx,
        today: services.today(),
        via: 'SYSTEM',
        actor: { id: '', name: 'Applicant', partyId: null, role: 'PRODUCER' },
      }),
    );
  };
  const tokenOf = (request: FastifyRequest): string =>
    z.string().min(20).max(100).parse(request.headers['x-application-token']);

  app.get('/api/public/:slug', limited, (request) =>
    forCarrier(request, async (ctx) => {
      const [tenant] = await ctx.tx.query(
        'SELECT name, uses_sample_data AS "usesSampleData" FROM tenant',
      );
      const { brand, onboarding, support } = await livePortal(ctx);
      return {
        tenant,
        brand,
        intro: onboarding.intro,
        support,
        lines: (
          await ctx.tx.query<{ line: string }>(
            'SELECT DISTINCT product_line AS line FROM product ORDER BY 1',
          )
        ).map((row) => row.line),
      };
    }),
  );
  app.get('/api/public/:slug/invitation', limited, (request) =>
    forCarrier(request, (ctx) =>
      readInvitation(ctx, z.string().min(20).max(100).parse(request.headers['x-invitation'])),
    ),
  );
  app.post('/api/public/:slug/applications', limited, (request) => {
    const input = application.parse(request.body);
    return forCarrier(request, (ctx) => startOnboarding(ctx, services.ports, input));
  });
  app.get('/api/public/:slug/application', limited, (request) =>
    forCarrier(request, (ctx) => viewByToken(ctx, tokenOf(request))),
  );
  app.post('/api/public/:slug/application', limited, (request) => {
    const input = answer.parse(request.body);
    return forCarrier(request, (ctx) => answerStep(ctx, services.ports, tokenOf(request), input));
  });
  /** Reads a certificate and offers the values. The applicant confirms them before they count. */
  app.post(
    '/api/public/:slug/application/read-certificate',
    { ...limited, bodyLimit: 8_000_000 },
    async (request) => {
      const upload = document.parse(request.body);
      const minimumConfidence = await forCarrier(request, async (ctx) => {
        await attachCertificate(ctx, services.ports, tokenOf(request), upload);
        return (await loadParameters(ctx)).ai_confidence_min;
      });
      return readInsurance(upload, {
        model: services.model,
        today: services.today(),
        minimumConfidence,
      });
    },
  );
};
