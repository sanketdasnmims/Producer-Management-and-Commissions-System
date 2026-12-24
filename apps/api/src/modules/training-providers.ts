import type { Ports } from '../ports/registry.js';
import { type Ctx, audit } from './context.js';

/** FIX-33: asks the training provider what this NPN has finished, so nobody types it. */
export const syncTraining = async (
  ctx: Ctx,
  ports: Ports,
  party: { readonly id: string; readonly npn: string },
): Promise<number> => {
  let found;
  try {
    found = await ports.training.completed(party.npn);
  } catch {
    // They can still add it by hand, and a person checks it.
    return 0;
  }
  let added = 0;
  for (const item of found) {
    const rows = await ctx.tx.query(
      `INSERT INTO training_record (party_id, course, provider, completed_on, verified, source)
       SELECT $1, $2, $3, $4, true, $5
       WHERE EXISTS (SELECT 1 FROM training_rule WHERE course = $2)
         AND NOT EXISTS (SELECT 1 FROM training_record WHERE party_id = $1 AND course = $2 AND verified)
       RETURNING id`,
      [party.id, item.course, item.provider, item.completedOn, ports.training.source],
    );
    added += rows.length;
    if (!item.hours || !item.state) continue;
    const credits = await ctx.tx.query(
      `INSERT INTO education_credit (party_id, state, course, provider, hours, completed_on, source, kind)
       SELECT $1, $2, $3, $4, $5, $6, $7, $8
       WHERE NOT EXISTS (SELECT 1 FROM education_credit WHERE party_id = $1 AND state = $2 AND course = $3 AND completed_on = $6)
       RETURNING id`,
      [
        party.id,
        item.state,
        item.course,
        item.provider,
        item.hours,
        item.completedOn,
        ports.training.source,
        item.kind ?? 'GENERAL',
      ],
    );
    added += credits.length;
  }
  if (added > 0)
    await audit(ctx, {
      action: 'TRAINING_FOUND',
      subject: ['party', party.id],
      summary: `${added} course${added === 1 ? '' : 's'} confirmed by ${ports.training.source}`,
    });
  return added;
};
