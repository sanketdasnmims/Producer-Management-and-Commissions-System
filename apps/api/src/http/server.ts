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
import { configurationRoutes } from './routes/configuration.js';
import { meRoutes } from './routes/me.js';
import { producerRoutes } from './routes/producers.js';
import { SESSION_COOKIE, sessionRoutes } from './routes/session.js';

const WEB_FILES = fileURLToPath(new URL('../../../web/dist', import.meta.url));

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
      config.NODE_ENV === 'test'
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
  await app.register(rateLimit, { max: 600, timeWindow: '1 minute' });
  await app.register(cookie, { secret: config.COOKIE_SECRET ?? randomBytes(32).toString('hex') });

  app.decorateRequest('signedIn', null);
  app.addHook('onRequest', async (request) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      const { origin, host } = request.headers;
      const own = origin && URL.canParse(origin) && new URL(origin).host === host;
      if (origin && !own && origin !== config.WEB_ORIGIN) {
        throw new AppError(403, 'WRONG_ORIGIN', 'This request came from another site.');
      }
    }
    const signed = request.cookies[SESSION_COOKIE];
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
  sessionRoutes(app, services, config);
  applicationRoutes(app, services);
  meRoutes(app, services);
  producerRoutes(app, services);
  commissionRoutes(app, services);
  configurationRoutes(app, services);

  if (existsSync(WEB_FILES)) {
    await app.register(serveStatic, { root: WEB_FILES });
  }
  app.setNotFoundHandler((request, reply) => {
    // The web app handles its own paths, so a refresh on any page works.
    if (request.method === 'GET' && !request.url.startsWith('/api/') && existsSync(WEB_FILES)) {
      return reply.sendFile('index.html');
    }
    return reply.status(404).send({ code: 'NOT_FOUND', message: 'That address does not exist.' });
  });
  return app;
};
