import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Config } from '../../config.js';
import { createSession, signIn, signOut } from '../../modules/identity.js';
import { ROLES } from '../../modules/permissions.js';
import { DEMO_USERS } from '../../seed/demo.js';
import { notFound } from '../errors.js';
import { type Services, requireSignIn } from '../route.js';

export const SESSION_COOKIE = 'pmc_session';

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
      ? DEMO_USERS.map(({ email, name, tenant, roles }) => ({
          email,
          name,
          tenant,
          role: roles.map((role) => ROLES[role].label).join(', '),
        }))
      : [],
  }));

  app.post('/api/session', limited, async (request, reply) => {
    const { email, password } = z
      .object({ email: z.string().max(200), password: z.string().max(200) })
      .parse(request.body);
    const { token, maxAge } = await signIn(services.db, email, password);
    reply.setCookie(SESSION_COOKIE, token, { ...cookie, maxAge });
    return { ok: true };
  });

  if (config.DEMO_MODE) {
    app.post('/api/session/demo', async (request, reply) => {
      const { email } = z.object({ email: z.string() }).parse(request.body);
      if (!DEMO_USERS.some((user) => user.email === email)) throw notFound('That demo person');
      const { token, maxAge } = await createSession(services.db, email);
      reply.setCookie(SESSION_COOKIE, token, { ...cookie, maxAge });
      return { ok: true };
    });
  }

  app.get('/api/session', async (request) => {
    const { actor, tenant, roles, email } = requireSignIn(request);
    return {
      name: actor.name,
      email,
      partyId: actor.partyId,
      roles: roles.map((role) => (role in ROLES ? ROLES[role as keyof typeof ROLES].label : role)),
      permissions: [...actor.permissions],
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
    const token = request.cookies[SESSION_COOKIE];
    const unsigned = token ? request.unsignCookie(token) : null;
    if (unsigned?.valid) await signOut(services.db, unsigned.value);
    reply.clearCookie(SESSION_COOKIE, cookie);
    return { ok: true };
  });
};
