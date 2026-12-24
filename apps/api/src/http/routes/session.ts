import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Config } from '../../config.js';
import { createSession, signIn, signOut } from '../../modules/identity.js';
import { ROLES } from '../../modules/permissions.js';
import { DEMO_USERS } from '../../seed/demo.js';
import { notFound } from '../errors.js';
import { type Services, requireSignIn } from '../route.js';

/** Each app has its own sign-in, so one browser can hold both without mixing them up. */
export const cookieFor = (request: FastifyRequest): string =>
  request.headers['x-app'] === 'portal' ? 'pmc_portal' : 'pmc_operations';

export const sessionRoutes = (app: FastifyInstance, services: Services, config: Config): void => {
  const cookie = {
    path: '/',
    httpOnly: true,
    sameSite: 'strict',
    secure: config.NODE_ENV === 'production',
    signed: true,
  } as const;
  const limited = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };

  app.get('/api/session/options', async () => ({
    demo: config.DEMO_MODE
      ? DEMO_USERS.map(({ email, name, tenant, role }) => ({
          email,
          name,
          tenant,
          role,
          roleLabel: ROLES[role],
        }))
      : [],
  }));

  app.post('/api/session', limited, async (request, reply) => {
    const { email, password } = z
      .object({ email: z.string().max(200), password: z.string().max(200) })
      .parse(request.body);
    const { token, maxAge } = await signIn(services.db, email, password);
    reply.setCookie(cookieFor(request), token, { ...cookie, maxAge });
    return { ok: true };
  });

  if (config.DEMO_MODE) {
    app.post('/api/session/demo', async (request, reply) => {
      const { email } = z.object({ email: z.string() }).parse(request.body);
      if (!DEMO_USERS.some((user) => user.email === email)) throw notFound('That demo person');
      const { token, maxAge } = await createSession(services.db, email);
      reply.setCookie(cookieFor(request), token, { ...cookie, maxAge });
      return { ok: true };
    });
  }

  app.get('/api/session', async (request) => {
    const { actor, tenant, email } = requireSignIn(request);
    return {
      name: actor.name,
      email,
      partyId: actor.partyId,
      role: actor.role,
      roleLabel: ROLES[actor.role],
      seesSensitive: actor.seesSensitive === true,
      tenant: {
        name: tenant.name,
        slug: tenant.slug,
        brandColor: tenant.brandColor,
        usesSampleData: tenant.usesSampleData,
      },
      today: services.today(),
      aiModel: services.model !== null,
    };
  });

  app.delete('/api/session', async (request, reply) => {
    const token = request.cookies[cookieFor(request)];
    const unsigned = token ? request.unsignCookie(token) : null;
    if (unsigned?.valid) await signOut(services.db, unsigned.value);
    reply.clearCookie(cookieFor(request), cookie);
    return { ok: true };
  });
};
