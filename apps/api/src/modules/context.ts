import type { IsoDate } from '@pmc/domain';
import type { Tx } from '../db/database.js';
import { forbidden } from '../http/errors.js';
import type { Permission } from './permissions.js';

export interface Actor {
  readonly id: string;
  readonly name: string;
  readonly permissions: ReadonlySet<Permission>;
  readonly partyId: string | null;
}

/** Everything one use case needs: an open transaction for one carrier, who is asking, and the date. */
export interface Ctx {
  readonly tx: Tx;
  readonly actor: Actor;
  readonly today: IsoDate;
  readonly via: 'PERSON' | 'AGENT' | 'SYSTEM';
}

export const can = (ctx: Ctx, permission: Permission): boolean =>
  ctx.actor.permissions.has(permission);

export const demand = (ctx: Ctx, permission: Permission, message?: string): void => {
  if (!can(ctx, permission)) throw forbidden(message);
};

/** Writes history in the same transaction as the change, so neither exists without the other. */
export const audit = async (
  ctx: Ctx,
  entry: {
    readonly action: string;
    readonly subject: readonly [type: string, id: string];
    readonly summary: string;
    readonly before?: unknown;
    readonly after?: unknown;
  },
): Promise<void> => {
  await ctx.tx.query(
    `INSERT INTO audit_event (actor, via, action, subject_type, subject_id, summary, before, after)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      ctx.actor.name,
      ctx.via,
      entry.action,
      entry.subject[0],
      entry.subject[1],
      entry.summary,
      entry.before === undefined ? null : JSON.stringify(entry.before),
      entry.after === undefined ? null : JSON.stringify(entry.after),
    ],
  );
};
