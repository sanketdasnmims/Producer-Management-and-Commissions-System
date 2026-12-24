import type { ProductLine, RequirementCode } from '@pmc/domain';
import { clearanceMaps } from './clearance.js';
import type { Ctx } from './context.js';
import { teamOf } from './hierarchy.js';

export interface ReadyRow {
  readonly id: string;
  readonly name: string;
  readonly npn: string | null;
  readonly state: string;
  readonly line: ProductLine;
  readonly ready: boolean;
  readonly missing: string[];
}

/** Results of these checks are between the carrier and the person, so a partner sees no detail. */
const PRIVATE: ReadonlySet<RequirementCode> = new Set(['BACKGROUND', 'SANCTIONS']);
const CHECKING = 'We are still checking something with them.';

/**
 * FIX-31: an agency, wholesaler or network sees who in its team can sell, by state and line. Only
 * states and lines somebody asked for are listed, so nothing looks like work that is not.
 */
export const teamReadiness = async (ctx: Ctx, partyId: string): Promise<ReadyRow[]> => {
  const people = await ctx.tx.query<{ id: string; name: string; npn: string | null }>(
    `SELECT id, name, npn FROM party WHERE id = ANY($1) AND status = 'ACTIVE' ORDER BY name`,
    [await teamOf(ctx, partyId)],
  );
  const maps = await clearanceMaps(
    ctx,
    people.map((person) => person.id),
  );
  return people.flatMap((person) =>
    (maps.get(person.id) ?? [])
      .filter((cell) => cell.authority !== null || cell.cleared)
      .map((cell) => ({
        ...person,
        state: cell.state,
        line: cell.productLine,
        ready: cell.cleared,
        missing: [
          ...new Set(
            cell.requirements
              .filter((rule) => !rule.met)
              .map((rule) => (PRIVATE.has(rule.code) ? CHECKING : rule.reason)),
          ),
        ],
      })),
  );
};
