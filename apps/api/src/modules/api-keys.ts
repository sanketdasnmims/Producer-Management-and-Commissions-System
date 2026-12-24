import { createHash, randomBytes } from 'node:crypto';
import type { Database } from '../db/database.js';
import { AppError, forbidden, notFound } from '../http/errors.js';
import { type Actor, type Ctx, audit } from './context.js';

const hash = (key: string): string => createHash('sha256').update(key).digest('hex');

export interface ApiKey {
  readonly id: string;
  readonly name: string;
  readonly ending: string;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
  readonly revokedAt: string | null;
}

export const listApiKeys = (ctx: Ctx): Promise<ApiKey[]> =>
  ctx.tx.query<ApiKey>(
    `SELECT id, name, ending, created_by AS "createdBy", created_at::text AS "createdAt",
            last_used_at::text AS "lastUsedAt", revoked_at::text AS "revokedAt"
     FROM api_key ORDER BY (revoked_at IS NOT NULL), created_at DESC`,
  );

/** The key is shown once. Only its hash is kept, so nobody can read it back. */
export const createApiKey = async (ctx: Ctx, name: string): Promise<{ readonly key: string }> => {
  if (ctx.via === 'AGENT') throw forbidden('The agent never creates access.');
  const key = `pmc_${randomBytes(24).toString('base64url')}`;
  const [row] = await ctx.tx.query<{ id: string }>(
    'INSERT INTO api_key (name, key_hash, ending, created_by) VALUES ($1, $2, $3, $4) RETURNING id',
    [name, hash(key), key.slice(-4), ctx.actor.name],
  );
  await audit(ctx, {
    action: 'KEY_CREATED',
    subject: ['api_key', row?.id ?? ''],
    summary: `API key for ${name}`,
  });
  return { key };
};

export const revokeApiKey = async (ctx: Ctx, id: string): Promise<void> => {
  const [row] = await ctx.tx.query<{ name: string }>(
    'UPDATE api_key SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING name',
    [id],
  );
  if (!row) throw notFound('That key');
  await audit(ctx, {
    action: 'KEY_ENDED',
    subject: ['api_key', id],
    summary: `API key for ${row.name} ended`,
  });
};

/** Who a key belongs to. The carrier comes from the key, never from the request. */
export const systemFor = async (
  db: Database,
  header: string | undefined,
): Promise<{ readonly tenantId: string; readonly actor: Actor }> => {
  const key = /^Bearer (pmc_[\w-]{20,60})$/.exec(header ?? '')?.[1];
  const [row] = key
    ? await db.system((tx) =>
        tx.query<{ id: string; tenant_id: string; name: string }>(
          `UPDATE api_key SET last_used_at = now() WHERE key_hash = $1 AND revoked_at IS NULL
           RETURNING id, tenant_id, name`,
          [hash(key)],
        ),
      )
    : [];
  if (!row) throw new AppError(401, 'BAD_KEY', 'Send a valid API key as a bearer token.');
  return {
    tenantId: row.tenant_id,
    actor: { id: row.id, name: `${row.name} (API)`, role: 'OPERATIONS', partyId: null },
  };
};
