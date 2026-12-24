import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { readInsurance } from '../../ai/documents.js';
import type { Ctx } from '../../modules/context.js';
import {
  abandonCase,
  answerStep,
  approvedApplicant,
  attachCertificate,
  keepReading,
  lookUpBusiness,
  readInvitation,
  resumeApplication,
  startOnboarding,
  viewByToken,
} from '../../modules/onboarding.js';
import { addProducerSignIn } from '../../modules/identity.js';
import { loadParameters } from '../../modules/parameters.js';
import { livePortal } from '../../modules/portal.js';
import { notFound } from '../errors.js';
import type { Services } from '../route.js';
import { bank, contact, date, newPassword, productLine, state, upload } from '../schemas.js';

const application = z
  .object({
    npn: z.string().regex(/^\d{5,10}$/, 'An NPN has 5 to 10 digits.'),
    name: z.string().trim().min(2).max(120).optional(),
    email: z.email('Enter a full email address.'),
    kind: z.enum(['PERSON', 'BUSINESS']).default('PERSON'),
    principal: z
      .object({
        name: z.string().trim().min(2, "Enter the principal's name.").max(120),
        npn: z.string().regex(/^\d{5,10}$/, 'An NPN has 5 to 10 digits.'),
      })
      .optional(),
    // Both can be chosen after the lookup, when the licenses are known.
    states: z.array(state).max(50).default([]),
    lines: z.array(productLine).default([]),
    invitation: z.string().min(20).max(100).optional(),
  })
  .refine(
    (input) => input.kind === 'PERSON' || input.principal,
    'Name the principal of the agency.',
  );

const answer = z.discriminatedUnion('step', [
  z.object({ step: z.literal('consent'), agreed: z.literal(true) }),
  z.object({
    step: z.literal('request'),
    states: z.array(state).min(1, 'Choose at least one state.').max(50),
    lines: z.array(productLine).min(1, 'Choose at least one product line.'),
  }),
  contact.extend({
    step: z.literal('details'),
    name: z.string().trim().min(2, 'Enter your full name.').max(120),
    phone: contact.shape.phone.unwrap().min(7, 'Enter a phone number.'),
    addressLine: z.string().trim().min(3, 'Enter your address.').max(120),
    city: z.string().trim().min(2, 'Enter your city.').max(60),
    homeState: state,
    postalCode: z.string().trim().min(5, 'Enter your ZIP code.').max(12),
    taxId: z.string().trim().max(20).optional(),
  }),
  z.object({
    step: z.literal('background'),
    answers: z
      .array(
        z.object({
          key: z.string().max(60),
          yes: z.boolean(),
          explanation: z.string().max(2000).default(''),
          details: z
            .object({
              on: z.union([z.literal(''), date]),
              state: z.union([z.literal(''), state]),
              outcome: z.string().trim().max(200),
            })
            .optional(),
        }),
      )
      .max(20),
  }),
  bank.extend({ step: z.literal('payment') }),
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
  z.object({ step: z.literal('name'), mine: z.literal(true) }),
  z.object({
    step: z.literal('signature'),
    signedName: z.string().trim().min(3).max(120),
    initials: z.string().trim().max(6).optional(),
    picture: z
      .object({
        kind: z.enum(['DRAWN', 'IMAGE']),
        mediaType: z.enum(['image/png', 'image/jpeg']),
        base64: z.string().min(50).max(4_000_000),
      })
      .optional(),
  }),
]);

const nothing = { value: null, confidence: 0, quote: '' };
/** The file is kept and a person checks it. The applicant types what it says. */
const UNREAD = {
  read: false,
  result: { carrier: nothing, limit: nothing, expiresOn: nothing },
  confirm: ['carrier', 'limit', 'expiresOn'],
  warnings: [],
} as const;

/** For applicants, who have no account yet. A secret in a header stands in for signing in. */
export const applicationRoutes = (
  app: FastifyInstance,
  services: Services,
  publicLimit = 60,
): void => {
  const limited = { config: { rateLimit: { max: publicLimit, timeWindow: '1 minute' } } };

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
        disclosures: onboarding.disclosures,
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
  app.post('/api/public/:slug/resume', limited, (request) => {
    const input = z
      .object({
        npn: z.string().regex(/^\d{5,10}$/, 'An NPN has 5 to 10 digits.'),
        email: z.email('Enter a full email address.'),
      })
      .parse(request.body);
    return forCarrier(request, async (ctx) => ({
      ok: true,
      demoPath: (await resumeApplication(ctx, services.ports, input)).path,
    }));
  });
  app.post('/api/public/:slug/application/wrong-number', limited, (request) =>
    forCarrier(request, async (ctx) => {
      await abandonCase(ctx, tokenOf(request));
      return { ok: true };
    }),
  );
  app.post('/api/public/:slug/application/tax-id', limited, (request) => {
    const { taxId } = z
      .object({
        taxId: z
          .string()
          .transform((value) => value.replace(/\D/g, ''))
          .refine((value) => value.length === 9, 'A federal tax ID has 9 digits.'),
      })
      .parse(request.body);
    return forCarrier(request, (ctx) =>
      lookUpBusiness(ctx, services.ports, tokenOf(request), taxId),
    );
  });
  app.post('/api/public/:slug/application/sign-in', limited, async (request) => {
    const { password } = z.object({ password: newPassword }).parse(request.body);
    const { tenantId, person } = await forCarrier(request, async (ctx) => ({
      tenantId: (await ctx.tx.query<{ id: string }>('SELECT id FROM tenant'))[0]?.id ?? '',
      person: await approvedApplicant(ctx, tokenOf(request)),
    }));
    await addProducerSignIn(services.db, tenantId, person, password);
    return { ok: true, email: person.email };
  });
  app.post('/api/public/:slug/application/documents', limited, (request) => {
    const { kind, ...file } = upload
      .extend({ kind: z.enum(['W9', 'VOIDED_CHECK', 'TRAINING', 'BACKGROUND', 'OTHER']) })
      .parse(request.body);
    return forCarrier(request, async (ctx) => {
      await attachCertificate(ctx, services.ports, tokenOf(request), file, kind);
      return viewByToken(ctx, tokenOf(request));
    });
  });
  /** Reads a certificate and offers the values. The applicant confirms them before they count. */
  app.post('/api/public/:slug/application/read-certificate', limited, async (request) => {
    const file = upload.parse(request.body);
    const { id, minimumConfidence } = await forCarrier(request, async (ctx) => ({
      id: await attachCertificate(ctx, services.ports, tokenOf(request), file),
      minimumConfidence: (await loadParameters(ctx)).ai_confidence_min,
    }));
    const { mediaType } = file;
    if (mediaType === 'image/png' || mediaType === 'image/jpeg') return { ...UNREAD };
    if (mediaType === 'application/pdf' && !services.model) return { ...UNREAD };
    const reading = await readInsurance(
      { ...file, mediaType },
      { model: services.model, today: services.today(), minimumConfidence },
    );
    await forCarrier(request, (ctx) => keepReading(ctx, id, reading));
    return { ...reading, read: true };
  });
};
