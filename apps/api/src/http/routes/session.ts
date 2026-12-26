import { type ProviderKey, providerOf } from '../../ai/providers.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Config } from '../../config.js';
import {
  type NewSession,
  addColleague,
  createSession,
  finishReset,
  signIn,
  signOut,
  startReset,
} from '../../modules/identity.js';
import { audit } from '../../modules/context.js';
import { levelNames } from '../../modules/levels.js';
import { ROLES, type Role } from '../../modules/permissions.js';
import { livePortal } from '../../modules/portal.js';
import { DEMO_USERS } from '../../seed/demo.js';
import { forbidden, notFound } from '../errors.js';
import { type Services, requireSignIn, withCtx } from '../route.js';
import { newPassword } from '../schemas.js';

export type FinishSignIn = (
  reply: FastifyReply,
  asked: 'portal' | 'operations',
  signedIn: { readonly session: NewSession; readonly role: Role },
) => { readonly next: 'DONE'; readonly app: 'portal' | 'operations'; readonly wrongApp: boolean };

/** Each app has its own sign-in, so one browser can hold both without mixing them up. */
export const cookieFor = (request: FastifyRequest): string =>
  request.headers['x-app'] === 'portal' ? 'pmc_portal' : 'pmc_operations';

export const sessionRoutes = (
  app: FastifyInstance,
  services: Services,
  config: Config,
): FinishSignIn => {
  const cookie = {
    path: '/',
    httpOnly: true,
    sameSite: 'strict',
    secure: config.NODE_ENV === 'production',
    signed: true,
  } as const;
  const limited = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };

  /** Operations people work in both apps, so signing in to one signs them in to the other. */
  const finish: FinishSignIn = (reply, asked, { session, role }) => {
    const names = role === 'OPERATIONS' ? ['pmc_operations', 'pmc_portal'] : ['pmc_portal'];
    for (const name of names)
      reply.setCookie(name, session.token, { ...cookie, maxAge: session.maxAge });
    // The list on the page only says where to land. The account decides what is allowed.
    return {
      next: 'DONE',
      app: role === 'PRODUCER' ? 'portal' : asked,
      wrongApp: role === 'PRODUCER' && asked === 'operations',
    };
  };

  const askedFor = (request: FastifyRequest) =>
    request.headers['x-app'] === 'portal' ? 'portal' : 'operations';

  app.get('/api/session/options', async (request) => {
    const { carrier } = z.object({ carrier: z.string().max(60).optional() }).parse(request.query);
    const tenants = await services.db.system((tx) =>
      tx.query<{ id: string; slug: string; name: string }>('SELECT id, slug, name FROM tenant'),
    );
    const own =
      tenants.find((tenant) => tenant.slug === carrier) ??
      (tenants.length === 1 ? tenants[0] : undefined) ??
      // The demo has two carriers. It opens on the first, so the page looks as it does for one.
      (config.DEMO_MODE ? tenants.find((tenant) => tenant.slug === 'northfield') : undefined);
    const portal =
      own &&
      (await services.db.tenant(own.id, (tx) =>
        livePortal({
          tx,
          today: services.today(),
          via: 'SYSTEM',
          actor: { id: '', name: '', partyId: null, role: 'PRODUCER' },
        }),
      ));
    const [sso] = own
      ? await services.db.system((tx) =>
          tx.query<{ label: string }>(
            'SELECT label FROM single_sign_on WHERE tenant_id = $1 AND is_on',
            [own.id],
          ),
        )
      : [];
    return {
      sso: sso ?? null,
      carrier:
        own && portal
          ? {
              slug: own.slug,
              name: portal.brand.displayName,
              color: portal.brand.color,
              logo: portal.brand.logo,
            }
          : null,
      demo: config.DEMO_MODE
        ? DEMO_USERS.map(({ email, name, tenant, role }) => ({
            email,
            name,
            tenant,
            role,
            roleLabel: ROLES[role],
          }))
        : [],
    };
  });

  app.post('/api/session', limited, async (request, reply) => {
    const input = z
      .object({
        email: z.string().max(200),
        password: z.string().max(200),
        code: z.string().trim().max(10).optional(),
      })
      .parse(request.body);
    const result = await signIn(services.db, services.ports.files, input);
    return result.next === 'DONE' ? finish(reply, askedFor(request), result) : result;
  });
  app.post('/api/session/forgot', limited, async (request) => {
    const { email } = z
      .object({ email: z.email('Enter a full email address.') })
      .parse(request.body);
    const path = await startReset(
      services.db,
      services.ports.mail,
      email,
      `${request.protocol}://${request.host}`,
    );
    // A demo sends no email, so the link is shown. Never outside a demo, where it would hand over accounts.
    return { ok: true, demoPath: config.DEMO_MODE && services.ports.mail.simulated ? path : null };
  });
  app.post('/api/session/reset', limited, async (request) => {
    const { token, password } = z
      .object({ token: z.string().min(20).max(100), password: newPassword })
      .parse(request.body);
    await finishReset(services.db, token, password);
    return { ok: true };
  });

  if (config.DEMO_MODE) {
    app.post('/api/session/demo', async (request, reply) => {
      const { email } = z.object({ email: z.string() }).parse(request.body);
      if (!DEMO_USERS.some((user) => user.email === email)) throw notFound('That demo person');
      return finish(reply, askedFor(request), await createSession(services.db, email));
    });
  }

  app.post('/api/colleagues', async (request) => {
    const { actor, tenant } = requireSignIn(request);
    if (!actor.seesSensitive || actor.role !== 'OPERATIONS' || request.headers['x-acted-by']) {
      throw forbidden('Only someone with access to sensitive records can add people.');
    }
    const person = z
      .object({
        name: z.string().trim().min(2, 'Enter their name.').max(120),
        email: z.email('Enter a full email address.'),
      })
      .parse(request.body);
    const id = await addColleague(services.db, tenant.id, person);
    await withCtx(services, request, (ctx) =>
      audit(ctx, {
        action: 'PERSON_ADDED',
        subject: ['user', id],
        summary: `${person.name} can work in Operations`,
      }),
    );
    const path = await startReset(
      services.db,
      services.ports.mail,
      person.email,
      `${request.protocol}://${request.host}`,
    );
    return { ok: true, demoPath: config.DEMO_MODE && services.ports.mail.simulated ? path : null };
  });

  app.get('/api/session', async (request) => {
    const { actor, tenant, email } = requireSignIn(request);
    const { levels, party, logo, ownAi } = await services.db.tenant(tenant.id, async (tx) => ({
      ownAi: (await tx.query<{ provider: ProviderKey }>('SELECT provider FROM ai_connection'))[0]
        ?.provider,
      levels: await levelNames({ tx, actor, today: services.today(), via: 'PERSON' }),
      logo: (await livePortal({ tx, actor, today: services.today(), via: 'PERSON' })).brand.logo,
      party: actor.partyId
        ? (
            await tx.query<{ status: string; kind: string }>(
              'SELECT status, kind FROM party WHERE id = $1',
              [actor.partyId],
            )
          )[0]
        : undefined,
    }));
    return {
      id: actor.id,
      levels,
      partyStatus: party?.status ?? null,
      partyKind: party?.kind ?? null,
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
        logo,
        usesSampleData: tenant.usesSampleData,
      },
      today: services.today(),
      aiModel: ownAi !== undefined || services.model !== null,
      // Who writes the answers, so the screens can say so.
      aiName: providerOf(ownAi ?? 'CLAUDE').name,
    };
  });

  app.delete('/api/session', async (request, reply) => {
    const token = request.cookies[cookieFor(request)];
    const unsigned = token ? request.unsignCookie(token) : null;
    if (unsigned?.valid) await signOut(services.db, unsigned.value);
    for (const name of ['pmc_operations', 'pmc_portal']) reply.clearCookie(name, cookie);
    return { ok: true };
  });
  return finish;
};
