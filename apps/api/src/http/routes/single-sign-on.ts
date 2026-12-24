import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Config } from '../../config.js';
import {
  type Pending,
  finishSso,
  pendingSchema,
  readSso,
  saveSso,
  ssoInput,
  startSso,
  switchSso,
} from '../../modules/single-sign-on.js';
import { DEMO_ISSUER, demoOf } from '../../ports/identity.js';
import { AppError, notFound } from '../errors.js';
import { type Services, routesFor } from '../route.js';
import type { FinishSignIn } from './session.js';

const PENDING = 'pmc_sso';
const HOME = '/api/session/sso';

const escape = (text: string): string =>
  text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** The few pages a browser sees between two sites. Plain HTML, because no app is loaded yet. */
const page = (title: string, body: string, head = ''): string => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${escape(title)}</title>${head}<style>
body{font:16px/1.5 system-ui,sans-serif;color:#1b2430;background:#fff;margin:0;display:grid;place-items:center;min-height:100vh}
main{width:min(26rem,calc(100vw - 3rem))}h1{font-size:1.5rem;line-height:1.25}
a,button{display:block;box-sizing:border-box;width:100%;padding:.65rem 1rem;margin:.5rem 0;border:1px solid #c6ced8;border-radius:8px;background:#fff;color:#1b2430;font:inherit;text-align:left;text-decoration:none;cursor:pointer}
a:hover,button:hover{border-color:#1d5fd0}:focus-visible{outline:2px solid #1d5fd0;outline-offset:2px}
</style></head><body><main><h1>${escape(title)}</h1>${body}</main></body></html>`;

const link = (to: string, label: string): string => `<a href="${escape(to)}">${escape(label)}</a>`;

export const singleSignOnRoutes = (
  app: FastifyInstance,
  services: Services,
  config: Config,
  finish: FinishSignIn,
): void => {
  const cookie = {
    path: HOME,
    httpOnly: true,
    // The identity provider sends the browser back from another site, so "strict" would drop it.
    sameSite: 'lax',
    secure: config.NODE_ENV === 'production',
    signed: true,
    maxAge: 600,
  } as const;
  const limited = { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };
  const callback = (request: FastifyRequest): string =>
    `${request.protocol}://${request.host}${HOME}/callback`;
  const go = async (ask: Omit<Pending, 'state' | 'nonce' | 'verifier'>) => {
    const { url, pending } = await startSso(services.db, services.ports, ask);
    // The demo's identity provider has no address of its own. Its page is served from here.
    const to =
      config.DEMO_MODE && url.startsWith(`${DEMO_ISSUER}/authorize`)
        ? url.replace(DEMO_ISSUER, '/api/demo-identity')
        : url;
    return { to, value: Buffer.from(JSON.stringify(pending)).toString('base64url') };
  };

  app.get(`${HOME}/start`, limited, async (request, reply) => {
    const { carrier, app: open } = z
      .object({ carrier: z.string().max(60), app: z.enum(['portal', 'operations']) })
      .parse(request.query);
    const [tenant] = await services.db.system((tx) =>
      tx.query<{ id: string }>('SELECT id FROM tenant WHERE slug = $1', [carrier]),
    );
    if (!tenant) throw notFound('That carrier');
    try {
      const { to, value } = await go({
        tenantId: tenant.id,
        app: open,
        testerId: null,
        back: callback(request),
      });
      return await reply.setCookie(PENDING, value, cookie).redirect(to);
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      const back = link(`/portal/?carrier=${encodeURIComponent(carrier)}`, 'Back to sign in');
      return reply
        .status(error.status)
        .type('text/html')
        .send(page('Sign-in did not start', `<p>${escape(error.message)}</p>${back}`));
    }
  });

  app.get(`${HOME}/callback`, limited, async (request, reply) => {
    const answer = z
      .object({ code: z.string().max(4000).optional(), state: z.string().max(200).optional() })
      .parse(request.query);
    const signed = request.unsignCookie(request.cookies[PENDING] ?? '');
    void reply.clearCookie(PENDING, cookie).type('text/html');
    const pending =
      signed.valid && signed.value
        ? pendingSchema.safeParse(
            JSON.parse(Buffer.from(signed.value, 'base64url').toString('utf8')),
          ).data
        : undefined;
    const back = pending?.testerId ? '/operations/configuration/sign-in' : '/portal/';
    try {
      if (!pending) throw new AppError(401, 'SSO_FAILED', 'That sign-in has ended. Start again.');
      const result = await finishSso(services.db, services.ports, pending, answer);
      if (result.next === 'TESTED') {
        return page('It works', `<p>You can switch it on now.</p>${link(back, 'Back to setup')}`);
      }
      const landed = finish(reply, pending.app, result);
      const to = `/${landed.app}/`;
      if (landed.wrongApp) {
        return page(
          'Your account is for the producer portal',
          `<p>You are signed in. Operations is only for the carrier’s staff.</p>${link(to, 'Open the producer portal')}`,
        );
      }
      // The browser came from another site. A page of our own lets the strict cookie be sent next.
      return page(
        'You are signed in',
        link(to, 'Continue'),
        `<meta http-equiv="refresh" content="0;url=${to}">`,
      );
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      return reply
        .status(error.status)
        .send(
          page('Sign-in did not finish', `<p>${escape(error.message)}</p>${link(back, 'Go back')}`),
        );
    }
  });

  const route = routesFor(app, services);
  route('GET', '/api/single-sign-on', { for: 'OPERATIONS', handle: readSso });
  route('PUT', '/api/single-sign-on', {
    for: 'OPERATIONS',
    body: ssoInput,
    handle: (ctx, { body }) => saveSso(ctx, services.ports.files, body),
  });
  route('PUT', '/api/single-sign-on/on', {
    for: 'OPERATIONS',
    body: z.object({ on: z.boolean() }),
    handle: (ctx, { body }) => switchSso(ctx, body.on),
  });
  app.get(`${HOME}/test`, limited, async (request, reply) => {
    const { signedIn } = request;
    if (signedIn?.actor.role !== 'OPERATIONS') throw new AppError(403, 'FORBIDDEN', 'Not allowed.');
    const { to, value } = await go({
      tenantId: signedIn.tenant.id,
      app: 'operations',
      testerId: signedIn.actor.id,
      back: callback(request),
    });
    return reply.setCookie(PENDING, value, cookie).redirect(to);
  });

  const demo = demoOf(services.ports.identity);
  if (!config.DEMO_MODE || !demo) return;
  const asked = z.object({
    client_id: z.string(),
    redirect_uri: z.string().startsWith('http').includes(`${HOME}/callback`),
    state: z.string(),
    nonce: z.string(),
    code_challenge: z.string(),
  });
  app.get('/api/demo-identity/authorize', async (request, reply) => {
    const query = asked.parse(request.query);
    const users = await services.db.system((tx) =>
      tx.query<{ email: string; name: string }>(
        `SELECT u.email, u.name FROM app_user u JOIN single_sign_on s USING (tenant_id)
         WHERE s.client_id = $1 ORDER BY u.role, u.name LIMIT 12`,
        [query.client_id],
      ),
    );
    const people = users.map(({ email, name }) =>
      link(
        `/api/demo-identity/choose?${new URLSearchParams({ ...query, email }).toString()}`,
        `${name}, ${email}`,
      ),
    );
    return reply
      .type('text/html')
      .send(
        page(
          'Demo identity provider',
          `<p>This stands in for the carrier’s own sign-in service, such as Microsoft Entra ID or Okta. Choose who you are.</p>${people.join('')}${link(`/api/demo-identity/choose?${new URLSearchParams({ ...query, email: 'someone.else@example.com' }).toString()}`, 'Someone with no account here')}`,
        ),
      );
  });
  app.get('/api/demo-identity/choose', async (request, reply) => {
    const query = asked.extend({ email: z.email() }).parse(request.query);
    const back = new URL(query.redirect_uri);
    // Only ever back to this server, even in a demo.
    if (back.host !== request.host) throw notFound('That address');
    back.searchParams.set('state', query.state);
    back.searchParams.set(
      'code',
      demo.approve({
        nonce: query.nonce,
        clientId: query.client_id,
        challenge: query.code_challenge,
        email: query.email,
      }),
    );
    return reply.redirect(back.href);
  });
};
