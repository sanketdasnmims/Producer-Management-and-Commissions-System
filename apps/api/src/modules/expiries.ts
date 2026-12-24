import { addDays } from '@pmc/domain';
import type { Ctx } from './context.js';
import { loadParameters } from './parameters.js';

export interface Expiry {
  readonly kind: 'LICENSE' | 'APPOINTMENT' | 'INSURANCE' | 'DOCUMENT';
  readonly partyId: string;
  readonly partyName: string;
  readonly state: string | null;
  readonly detail: string;
  readonly expiresOn: string;
  readonly appointmentId: string | null;
}

/** LIC-10: everything that runs out soon. The window is the longest warning set in Limits. */
export const listExpiries = async (
  ctx: Ctx,
  options: { readonly partyId?: string; readonly days?: number } = {},
): Promise<Expiry[]> => {
  const days = options.days ?? Math.max(...(await loadParameters(ctx)).license_warning_days);
  return ctx.tx.query<Expiry>(
    `SELECT x.kind, x.party_id AS "partyId", p.name AS "partyName", x.state, x.detail,
            x.expires_on AS "expiresOn", x.appointment_id AS "appointmentId"
     FROM (
       SELECT 'LICENSE' AS kind, party_id, state, line_of_authority AS detail, expires_on, NULL::uuid AS appointment_id
         FROM license WHERE status = 'ACTIVE'
       UNION ALL SELECT 'APPOINTMENT', party_id, state, line_of_authority, renews_on, id
         FROM appointment WHERE status = 'ACTIVE' AND renews_on IS NOT NULL
       UNION ALL SELECT 'INSURANCE', party_id, NULL, detail, expires_on, NULL
         FROM credential_check WHERE kind = 'INSURANCE' AND expires_on IS NOT NULL
       UNION ALL SELECT 'DOCUMENT', party_id, NULL, name, expires_on, NULL
         FROM document WHERE status = 'ACCEPTED' AND kind <> 'INSURANCE' AND expires_on IS NOT NULL
     ) x JOIN party p ON p.id = x.party_id
     WHERE x.expires_on <= $1 AND p.status <> 'TERMINATED' AND ($2::uuid IS NULL OR x.party_id = $2)
     ORDER BY x.expires_on, p.name`,
    [addDays(ctx.today, days), options.partyId ?? null],
  );
};
