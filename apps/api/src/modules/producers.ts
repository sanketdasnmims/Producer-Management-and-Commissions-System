import { type HierarchyLink, type IsoDate, addDays, isActiveOn } from '@pmc/domain';
import { invalid, notFound } from '../http/errors.js';
import { type ClearanceCell, clearanceMap } from './clearance.js';
import { type Ctx, audit } from './context.js';
import { loadLinks } from './hierarchy.js';

export interface ProducerSummary {
  readonly id: string;
  readonly name: string;
  readonly kind: 'PERSON' | 'BUSINESS';
  readonly npn: string | null;
  readonly channel: string;
  readonly status: string;
  readonly level: string | null;
  readonly upline: string | null;
  readonly policies: number;
  readonly premium: string;
}

export const listProducers = (ctx: Ctx, search: string): Promise<ProducerSummary[]> =>
  ctx.tx.query<ProducerSummary>(
    `SELECT p.id, p.name, p.kind, p.npn, p.channel, p.status,
            (SELECT c.level FROM contract c WHERE c.party_id = p.id AND c.effective_from <= $2
               AND (c.effective_to IS NULL OR c.effective_to >= $2) LIMIT 1) AS level,
            (SELECT u.name FROM hierarchy_link h JOIN party u ON u.id = h.upper_id
             WHERE h.lower_id = p.id AND h.kind = 'COMPENSATION' AND h.effective_from <= $2
               AND (h.effective_to IS NULL OR h.effective_to >= $2)
             ORDER BY h.product_line NULLS FIRST LIMIT 1) AS upline,
            (SELECT count(*)::int FROM policy_seller s WHERE s.party_id = p.id) AS policies,
            (SELECT coalesce(sum(y.annual_premium * s.premium_pct / 100), 0)::numeric(14,2)
             FROM policy_seller s JOIN policy y ON y.id = s.policy_id
             WHERE s.party_id = p.id AND y.status = 'IN_FORCE') AS premium
     FROM party p
     WHERE $1 = '' OR p.name ILIKE '%' || $1 || '%' OR p.npn LIKE $1 || '%'
     ORDER BY p.name LIMIT 200`,
    [search, ctx.today],
  );

export interface ProducerDetail {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly npn: string | null;
  readonly email: string | null;
  readonly channel: string;
  readonly status: string;
  readonly payFrequency: string;
  readonly bankLast4: string | null;
  readonly clearance: ClearanceCell[];
  readonly licenses: object[];
  readonly appointments: object[];
  readonly training: object[];
  readonly checks: object[];
  readonly contracts: object[];
  readonly uplines: { kind: string; productLine: string | null; name: string; from: IsoDate }[];
  readonly timeline: object[];
}

export const getProducer = async (ctx: Ctx, id: string): Promise<ProducerDetail> => {
  const { tx } = ctx;
  const [party] = await tx.query<{
    id: string;
    name: string;
    kind: string;
    npn: string | null;
    email: string | null;
    channel: string;
    status: string;
    payFrequency: string;
    bankLast4: string | null;
  }>(
    `SELECT id, name, kind, npn, email, channel, status, pay_frequency AS "payFrequency",
            bank_last4 AS "bankLast4" FROM party WHERE id = $1`,
    [id],
  );
  if (!party) throw notFound('That producer');
  const names = new Map(
    (await tx.query<{ id: string; name: string }>('SELECT id, name FROM party')).map((row) => [
      row.id,
      row.name,
    ]),
  );
  const links = (await loadLinks(ctx)).filter(
    (link) => link.lowerId === id && isActiveOn(link, ctx.today),
  );
  return {
    ...party,
    clearance: await clearanceMap(ctx, id),
    licenses: await tx.query(
      `SELECT id, state, number, line_of_authority AS "lineOfAuthority", status,
              expires_on AS "expiresOn" FROM license WHERE party_id = $1 ORDER BY state`,
      [id],
    ),
    appointments: await tx.query(
      `SELECT id, state, line_of_authority AS "lineOfAuthority", status,
              effective_from AS "effectiveFrom", reference, note
       FROM appointment WHERE party_id = $1 ORDER BY state`,
      [id],
    ),
    training: await tx.query(
      `SELECT id, course, provider, completed_on AS "completedOn", verified
       FROM training_record WHERE party_id = $1 ORDER BY completed_on DESC`,
      [id],
    ),
    checks: await tx.query(
      `SELECT kind, result,
              CASE WHEN $2 OR kind = 'INSURANCE' THEN detail ELSE '' END AS detail,
              limit_amount AS "limit", expires_on AS "expiresOn"
       FROM credential_check WHERE party_id = $1 ORDER BY kind`,
      // INB-2 and NFR-6: findings are visible to compliance only.
      [id, ctx.actor.permissions.has('compliance.decide')],
    ),
    contracts: await tx.query(
      `SELECT id, level, advance_months AS "advanceMonths", recovery_pct AS "recoveryPct",
              effective_from AS "effectiveFrom", effective_to AS "effectiveTo"
       FROM contract WHERE party_id = $1 ORDER BY effective_from DESC`,
      [id],
    ),
    uplines: links.map((link: HierarchyLink) => ({
      kind: link.kind,
      productLine: link.productLine,
      name: names.get(link.upperId) ?? '',
      from: link.effectiveFrom,
    })),
    timeline: await tx.query(
      `SELECT at, actor, via, action, summary FROM audit_event
       WHERE subject_type = 'party' AND subject_id = $1 AND ($2 OR action <> 'CHECK_DECIDED')
       ORDER BY id DESC LIMIT 30`,
      [id, ctx.actor.permissions.has('compliance.decide')],
    ),
  };
};

/** CON-3: a new level or term starts a new version; the old one ends the day before. */
export const setContract = async (
  ctx: Ctx,
  partyId: string,
  terms: {
    readonly level: string;
    readonly advanceMonths: number;
    readonly recoveryPct: number;
    readonly effectiveFrom: IsoDate;
  },
): Promise<void> => {
  const [current] = await ctx.tx.query<{ id: string; effective_from: IsoDate; level: string }>(
    'SELECT id, effective_from, level FROM contract WHERE party_id = $1 AND effective_to IS NULL',
    [partyId],
  );
  if (current) {
    if (current.effective_from >= terms.effectiveFrom) {
      throw invalid(
        `The current contract starts on ${current.effective_from}. Choose a later date.`,
      );
    }
    await ctx.tx.query('UPDATE contract SET effective_to = $2 WHERE id = $1', [
      current.id,
      addDays(terms.effectiveFrom, -1),
    ]);
  }
  await ctx.tx.query(
    `INSERT INTO contract (party_id, level, advance_months, recovery_pct, effective_from)
     VALUES ($1, $2, $3, $4, $5)`,
    [partyId, terms.level, terms.advanceMonths, terms.recoveryPct, terms.effectiveFrom],
  );
  await audit(ctx, {
    action: 'CONTRACT_SET',
    subject: ['party', partyId],
    summary: `${terms.level} from ${terms.effectiveFrom}`,
    before: current ?? null,
    after: terms,
  });
};
