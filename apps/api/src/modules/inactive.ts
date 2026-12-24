import { type IsoDate, addMonths } from '@pmc/domain';
import type { Ctx } from './context.js';

export interface InactiveRow {
  readonly partyId: string;
  readonly name: string;
  readonly npn: string | null;
  readonly level: string | null;
  readonly since: IsoDate | null;
  readonly lastSale: IsoDate | null;
  /** Policies still in force in their name, which someone should look after. */
  readonly policies: number;
  readonly team: number;
  readonly appointments: { readonly id: string; readonly state: string }[];
  /** What the states charge to renew them, where the carrier has entered a fee. */
  readonly renewalFees: string;
  readonly nextRenewal: IsoDate | null;
}

/** FIX-29: active producers with appointments and no sale in the last months. New ones are left out. */
export const inactiveProducers = (ctx: Ctx, months: number): Promise<InactiveRow[]> =>
  ctx.tx.query<InactiveRow>(
    `WITH kept AS MATERIALIZED (
       SELECT h.party_id, count(*)::int AS policies FROM policy_holder h JOIN policy y ON y.id = h.policy_id
       WHERE y.status = 'IN_FORCE' GROUP BY 1)
     SELECT p.id AS "partyId", p.name, p.npn,
       (SELECT level FROM contract c WHERE c.party_id = p.id AND c.effective_to IS NULL LIMIT 1) AS level,
       first.since, sold.last AS "lastSale",
       coalesce((SELECT kept.policies FROM kept WHERE kept.party_id = p.id), 0) AS policies,
       (SELECT count(DISTINCT h.lower_id)::int FROM hierarchy_link h WHERE h.upper_id = p.id AND (h.effective_to IS NULL OR h.effective_to >= $2)) AS team,
       held.list AS appointments, held.fees::text AS "renewalFees", held.next AS "nextRenewal"
     FROM party p
     JOIN LATERAL (SELECT jsonb_agg(jsonb_build_object('id', a.id, 'state', a.state) ORDER BY a.state) AS list,
                     coalesce(sum(r.renewal_fee), 0)::numeric(12, 2) AS fees, min(a.renews_on) AS next
                   FROM appointment a LEFT JOIN state_rule r ON r.state = a.state
                   WHERE a.party_id = p.id AND a.status = 'ACTIVE') held ON held.list IS NOT NULL
     LEFT JOIN LATERAL (SELECT max(y.sale_date) AS last FROM policy_seller s JOIN policy y ON y.id = s.policy_id WHERE s.party_id = p.id) sold ON true
     LEFT JOIN LATERAL (SELECT min(effective_from) AS since FROM contract WHERE party_id = p.id) first ON true
     WHERE p.status = 'ACTIVE' AND (sold.last IS NULL OR sold.last < $1) AND (first.since IS NULL OR first.since < $1)
     ORDER BY held.fees DESC, sold.last NULLS FIRST, p.name LIMIT 1000`,
    [addMonths(ctx.today, -months), ctx.today],
  );
