import { type ConnectModel, modelFor } from '../modules/ai-connection.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { LanguageModel } from '../ai/language-model.js';
import type { Database } from '../db/database.js';
import { systemFor } from '../modules/api-keys.js';
import type { Actor, Ctx } from '../modules/context.js';
import type { SignedIn } from '../modules/identity.js';
import type { Role } from '../modules/permissions.js';
import type { ServiceMonitor } from '../ports/guard.js';
import type { Ports } from '../ports/registry.js';
import { AppError, forbidden, invalid } from './errors.js';

export interface Services {
  readonly db: Database;
  readonly ports: Ports;
  readonly monitor: ServiceMonitor;
  /** From the server's settings. A carrier's own key comes first: use `modelOf`. */
  readonly model: LanguageModel | null;
  readonly connectModel: ConnectModel;
  readonly today: () => string;
  readonly demo: boolean;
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

/** Runs work as the person asking, with only their carrier's records in reach. */
export type Run = <T>(work: (ctx: Ctx) => Promise<T>) => Promise<T>;

/** The language model of the carrier that work belongs to, or null to use the rules. */
export const modelOf = async (services: Services, run: Run): Promise<LanguageModel | null> => {
  const [tenant] = await run((ctx) =>
    ctx.tx.query<{ id: string }>(`SELECT current_setting('app.tenant_id') AS id`),
  );
  return tenant
    ? modelFor(
        {
          db: services.db,
          files: services.ports.files,
          connect: services.connectModel,
          shared: services.model,
        },
        tenant.id,
      )
    : null;
};

/** The same, for reading a file. Null when the carrier's service must not be sent files. */
export const fileModelOf = async (services: Services, run: Run): Promise<LanguageModel | null> => {
  const model = await modelOf(services, run);
  return model?.filesStayHere ? null : model;
};

const VIEW_AS = 'x-view-as';

/**
 * Who a request acts for. Operations can look at the portal as one producer. That is a view only:
 * every change is refused, so nobody can act in a producer's name.
 */
const actorFor = (request: FastifyRequest): Actor => {
  const { actor } = requireSignIn(request);
  const producer = request.headers[VIEW_AS];
  if (typeof producer !== 'string' || actor.role !== 'OPERATIONS') return actor;
  return {
    ...actor,
    role: 'PRODUCER',
    partyId: z.uuid().parse(producer),
    seesSensitive: false,
    previewing: true,
  };
};
const isPreview = (request: FastifyRequest): boolean =>
  request.signedIn?.actor.role === 'OPERATIONS' && request.headers[VIEW_AS] !== undefined;

/** Opens one transaction for one carrier. Everything in it commits together or not at all. */
export const withCtx = <T>(
  services: Services,
  request: FastifyRequest,
  work: (ctx: Ctx) => Promise<T>,
): Promise<T> => {
  const { tenant } = requireSignIn(request);
  const actor = actorFor(request);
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

/** One transaction for another system, which signs in with an API key. */
export const asSystem = async <T>(
  services: Services,
  request: FastifyRequest,
  work: (ctx: Ctx) => Promise<T>,
): Promise<T> => {
  const { tenantId, actor } = await systemFor(services.db, request.headers.authorization);
  return services.db.tenant(tenantId, (tx) =>
    work({ tx, actor, today: services.today(), via: 'SYSTEM' }),
  );
};

export const parseWith = parse;

const anything = z.unknown();

interface RouteOptions<P extends z.ZodType, Q extends z.ZodType, B extends z.ZodType, R> {
  /** Every route names who may use it, so a missing check is visible in review. */
  readonly for: Role;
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
  /** Slow work, such as a language model, that must not hold the transaction open. */
  readonly after?: (value: R, body: z.output<B>, run: Run) => Promise<unknown>;
}

export type DefineRoute = <
  R,
  P extends z.ZodType = typeof anything,
  Q extends z.ZodType = typeof anything,
  B extends z.ZodType = typeof anything,
>(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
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
        if (actorFor(request).role !== options.for) throw forbidden();
        if (isPreview(request) && method !== 'GET') {
          throw forbidden('This is a preview. Sign in as the producer to do this.');
        }
        const input = {
          params: parse(options.params ?? (anything as never), request.params),
          query: parse(options.query ?? (anything as never), request.query),
          body: parse(options.body ?? (anything as never), request.body),
        };
        const value = await withCtx(services, request, (ctx) => options.handle(ctx, input, reply));
        const later = await options.after?.(value, input.body, (work) =>
          withCtx(services, request, work),
        );
        return later ?? value ?? { ok: true };
      },
    });
  };

export const byId = z.object({ id: z.uuid() });
