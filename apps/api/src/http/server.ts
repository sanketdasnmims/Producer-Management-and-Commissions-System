import { stopReading } from '../ai/text-in-file.js';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import serveStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import type { Config } from '../config.js';
import { findSession } from '../modules/identity.js';
import { AppError } from './errors.js';
import type { Services } from './route.js';
import { applicationRoutes } from './routes/applications.js';
import { commissionRoutes } from './routes/commissions.js';
import { dataRoutes } from './routes/data.js';
import { recordRoutes } from './routes/records.js';
import { configurationRoutes } from './routes/configuration.js';
import { portalRoutes } from './routes/portal.js';
import { meRoutes } from './routes/me.js';
import { producerRoutes } from './routes/producers.js';
import { cookieFor, sessionRoutes } from './routes/session.js';
import { singleSignOnRoutes } from './routes/single-sign-on.js';

/** Two separate applications, each built on its own and served from its own address. */
const APPS = (['portal', 'operations'] as const).map((name) => ({
  prefix: `/${name}/`,
  files: fileURLToPath(new URL(`../../../${name}/dist`, import.meta.url)),
}));

const toResponse = (error: unknown): { status: number; body: object } | null => {
  if (error instanceof AppError) {
    const { status, code, message, details } = error;
    return { status, body: { code, message, details } };
  }
  if (error instanceof ZodError) {
    const [issue] = error.issues;
    return {
      status: 422,
      body: { code: 'INVALID', message: issue?.message ?? 'Check the values.' },
    };
  }
  const status = (error as { statusCode?: number }).statusCode;
  if ((error as { code?: string }).code === '23503') {
    return {
      status: 409,
      body: { code: 'IN_USE', message: 'Something still uses this, so it cannot be removed.' },
    };
  }
  if (status && status < 500) {
    return {
      status,
      body: {
        code: status === 429 ? 'TOO_MANY' : 'BAD_REQUEST',
        message: status === 429 ? 'Too many tries. Wait a minute.' : (error as Error).message,
      },
    };
  }
  return null;
};

export const createServer = async (
  services: Services,
  config: Config,
): Promise<FastifyInstance> => {
  const app = Fastify({
    logger:
      config.NODE_ENV === 'test' || !config.LOG
        ? false
        : { redact: ['req.headers.cookie', 'req.headers["x-application-token"]'] },
    bodyLimit: 8_000_000,
  });
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        // React sets a few inline style attributes, such as a carrier's color.
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        upgradeInsecureRequests: config.NODE_ENV === 'production' ? [] : null,
      },
    },
  });
  // Everyone in one office shares an address. Sign-in, public forms and AI have their own, lower limits.
  await app.register(rateLimit, { max: 3000, timeWindow: '1 minute' });
  await app.register(cookie, { secret: config.COOKIE_SECRET ?? randomBytes(32).toString('hex') });

  app.decorateRequest('signedIn', null);
  app.addHook('onClose', stopReading);
  app.addHook('onRequest', async (request) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      const { origin, host } = request.headers;
      const own = origin && URL.canParse(origin) && new URL(origin).host === host;
      if (origin && !own && !config.WEB_ORIGIN.split(',').includes(origin)) {
        throw new AppError(403, 'WRONG_ORIGIN', 'This request came from another site.');
      }
    }
    const signed = request.cookies[cookieFor(request)];
    const { valid, value } = signed ? request.unsignCookie(signed) : { valid: false, value: null };
    if (valid && value) request.signedIn = await findSession(services.db, value);
  });
  app.setErrorHandler((error, request, reply) => {
    const known = toResponse(error);
    if (known) return reply.status(known.status).send(known.body);
    request.log.error(error);
    return reply
      .status(500)
      .send({ code: 'FAILED', message: 'Something went wrong here. Nothing was saved.' });
  });

  app.get('/api/health', async () => {
    await services.db.system((tx) => tx.query('SELECT 1'));
    return { ok: true };
  });
  singleSignOnRoutes(app, services, config, sessionRoutes(app, services, config));
  applicationRoutes(app, services, config.NODE_ENV === 'test' ? 100_000 : 60);
  meRoutes(app, services);
  portalRoutes(app, services);
  producerRoutes(app, services);
  commissionRoutes(app, services);
  configurationRoutes(app, services);
  recordRoutes(app, services);
  dataRoutes(app, services);

  const built = APPS.filter((item) => existsSync(item.files));
  for (const [index, item] of built.entries()) {
    await app.register(serveStatic, {
      root: item.files,
      prefix: item.prefix,
      decorateReply: index === 0,
    });
  }
  // One sign-in page for both apps. It lives in the portal and sends people where they choose.
  app.get('/', async (request, reply) =>
    reply.redirect(`/portal/${new URL(request.url, 'http://app').search}`),
  );
  app.setNotFoundHandler((request, reply) => {
    // Each app handles its own paths, so a refresh on any page works.
    const owner = built.find((item) => `${request.url}/`.startsWith(item.prefix));
    if (request.method === 'GET' && owner) return reply.sendFile('index.html', owner.files);
    return reply.status(404).send({ code: 'NOT_FOUND', message: 'That address does not exist.' });
  });
  return app;
};
