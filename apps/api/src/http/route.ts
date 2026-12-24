import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { LanguageModel } from '../ai/language-model.js';
import type { Database } from '../db/database.js';
import type { Ctx } from '../modules/context.js';
import type { SignedIn } from '../modules/identity.js';
import type { Permission } from '../modules/permissions.js';
import type { Ports } from '../ports/registry.js';
import { AppError, forbidden, invalid } from './errors.js';

export interface Services {
  readonly db: Database;
  readonly ports: Ports;
  readonly model: LanguageModel | null;
  readonly today: () => string;
}

declare module 'fastify' {
  interface FastifyRequest {
    signedIn: SignedIn | null;
  }
}

export const requireSignIn = (request: FastifyRequest): SignedIn => {
  if (!request.signedIn) throw new AppError(401, 'SIGNED_OUT', 'Sign in to continue.');
  return request.signedIn;
};

/** Opens one transaction for one carrier. Everything in it commits together or not at all. */
export const withCtx = <T>(
  services: Services,
  request: FastifyRequest,
  work: (ctx: Ctx) => Promise<T>,
): Promise<T> => {
  const { actor, tenant } = requireSignIn(request);
  return services.db.tenant(tenant.id, (tx) =>
    work({
      tx,
      actor,
      today: services.today(),
      // The agent acts through the browser with the person's own session. This only marks history.
      via: request.headers['x-acted-by'] === 'agent' ? 'AGENT' : 'PERSON',
    }),
  );
};

const parse = <S extends z.ZodType>(schema: S, value: unknown): z.output<S> => {
  const result = schema.safeParse(value ?? {});
  if (result.success) return result.data;
  const [issue] = result.error.issues;
  const where = issue?.path.join('.');
  throw invalid(
    `${where ? `${where}: ` : ''}${issue?.message ?? 'Check the values.'}`,
    result.error.issues.map(({ path, message }) => ({ path, message })),
  );
};

const anything = z.unknown();

interface RouteOptions<P extends z.ZodType, Q extends z.ZodType, B extends z.ZodType, R> {
  /** Every route names the right it needs, so a missing check is visible in review. */
  readonly permission: Permission;
  readonly params?: P;
  readonly query?: Q;
  readonly body?: B;
  readonly handle: (
    ctx: Ctx,
    input: {
      readonly params: z.output<P>;
      readonly query: z.output<Q>;
      readonly body: z.output<B>;
    },
    reply: FastifyReply,
  ) => Promise<R>;
}

export type DefineRoute = <
  R,
  P extends z.ZodType = typeof anything,
  Q extends z.ZodType = typeof anything,
  B extends z.ZodType = typeof anything,
>(
  method: 'GET' | 'POST' | 'DELETE',
  url: string,
  options: RouteOptions<P, Q, B, R>,
) => void;

/** Checks sign-in, then the right, then the input, then runs one use case in one transaction. */
export const routesFor =
  (app: FastifyInstance, services: Services): DefineRoute =>
  (method, url, options) => {
    app.route({
      method,
      url,
      handler: async (request, reply) => {
        if (!requireSignIn(request).actor.permissions.has(options.permission)) throw forbidden();
        const input = {
          params: parse(options.params ?? (anything as never), request.params),
          query: parse(options.query ?? (anything as never), request.query),
          body: parse(options.body ?? (anything as never), request.body),
        };
        const value = await withCtx(services, request, (ctx) => options.handle(ctx, input, reply));
        return value ?? { ok: true };
      },
    });
  };

export const byId = z.object({ id: z.uuid() });
