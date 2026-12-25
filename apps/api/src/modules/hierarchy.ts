import {
  type HierarchyKind,
  type HierarchyLink,
  type IsoDate,
  type ProductLine,
  addDays,
  downline,
  findLinkProblems,
  isActiveOn,
  formatDate,
} from '@pmc/domain';
import { conflict, notFound } from '../http/errors.js';
import { type Ctx, audit } from './context.js';

export const loadLinks = (ctx: Ctx): Promise<HierarchyLink[]> =>
  ctx.tx.query<HierarchyLink>(
    `SELECT id, lower_id AS "lowerId", upper_id AS "upperId", kind, product_line AS "productLine",
            effective_from AS "effectiveFrom", effective_to AS "effectiveTo" FROM hierarchy_link`,
  );

/** Everyone below them today, at any depth. */
export const teamOf = async (ctx: Ctx, partyId: string): Promise<string[]> => [
  ...downline(await loadLinks(ctx), partyId, 'COMPENSATION', ctx.today),
];

export interface HierarchyNode {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly status: string;
  readonly level: string | null;
  readonly upperId: string | null;
  readonly premium: string;
}

/** The tree as it stood on a date (HIE-2). */
export const hierarchyOn = async (
  ctx: Ctx,
  date: IsoDate,
  kind: HierarchyKind,
  line: ProductLine | null,
): Promise<HierarchyNode[]> => {
  const links = (await loadLinks(ctx)).filter(
    (link) =>
      link.kind === kind &&
      isActiveOn(link, date) &&
      (link.productLine === null || link.productLine === line),
  );
  const uppers = new Map<string, string>();
  for (const link of links) {
    if (link.productLine !== null || !uppers.has(link.lowerId))
      uppers.set(link.lowerId, link.upperId);
  }
  const parties = await ctx.tx.query<Omit<HierarchyNode, 'upperId'>>(
    `WITH held AS (
       SELECT s.party_id, sum(y.annual_premium * s.premium_pct / 100) AS premium
       FROM policy_holder s JOIN policy y ON y.id = s.policy_id WHERE y.status = 'IN_FORCE' GROUP BY 1),
     terms AS (
       SELECT DISTINCT ON (party_id) party_id, level FROM contract
       WHERE effective_from <= $1 AND (effective_to IS NULL OR effective_to >= $1) ORDER BY party_id, effective_from DESC)
     SELECT p.id, p.name, p.kind, p.status, terms.level, coalesce(held.premium, 0)::numeric(14,2) AS premium
     FROM party p LEFT JOIN held ON held.party_id = p.id LEFT JOIN terms ON terms.party_id = p.id
     WHERE p.status <> 'PROSPECT' ORDER BY p.name`,
    [date],
  );
  return parties.map((party) => ({ ...party, upperId: uppers.get(party.id) ?? null }));
};

/** Moves that are live but have not started, each with the change that can still be undone. */
export const scheduledMoves = (ctx: Ctx) =>
  ctx.tx.query(
    `SELECT h.id, p.name, u.name AS upline, h.product_line AS "productLine", h.effective_from AS "startsOn",
            (SELECT c.id FROM change_set c WHERE c.status = 'LIVE' AND c.undo::text LIKE '%' || h.id || '%' LIMIT 1) AS "changeSetId"
     FROM hierarchy_link h JOIN party p ON p.id = h.lower_id JOIN party u ON u.id = h.upper_id
     WHERE h.kind = 'COMPENSATION' AND h.effective_from > $1 ORDER BY h.effective_from, p.name`,
    [ctx.today],
  );

export interface MoveRequest {
  readonly partyId: string;
  readonly uplineId: string;
  readonly kind: HierarchyKind;
  readonly productLine: ProductLine | null;
  readonly effectiveFrom: IsoDate;
  readonly reason: string;
}

export interface MovePreview {
  readonly problems: readonly string[];
  readonly from: string | null;
  readonly to: string;
  readonly peopleMoved: number;
  readonly premiumMoved: string;
  /** Policies in force of everyone who moves, and how many pay the new uplines on renewal. */
  readonly policies: number;
  readonly renewalsMove: number;
  readonly examples: {
    readonly id: string;
    readonly number: string;
    readonly customer: string;
    readonly seller: string;
    readonly renewalsMove: boolean;
  }[];
}

const planMove = async (ctx: Ctx, request: MoveRequest) => {
  const links = await loadLinks(ctx);
  const current = links.find(
    (link) =>
      link.lowerId === request.partyId &&
      link.kind === request.kind &&
      link.productLine === request.productLine &&
      isActiveOn(link, request.effectiveFrom),
  );
  // The current link will end the day before, so check the new one as if it already had.
  const after = links
    .filter((link) => !(link.id === current?.id && link.effectiveFrom >= request.effectiveFrom))
    .map((link) =>
      link.id === current?.id ? { ...link, effectiveTo: addDays(request.effectiveFrom, -1) } : link,
    );
  const problems = findLinkProblems(after, {
    id: 'proposed',
    lowerId: request.partyId,
    upperId: request.uplineId,
    kind: request.kind,
    productLine: request.productLine,
    effectiveFrom: request.effectiveFrom,
    effectiveTo: null,
  });
  const [upline] = await ctx.tx.query<{ name: string; kind: string; status: string }>(
    'SELECT name, kind, status FROM party WHERE id = $1',
    [request.uplineId],
  );
  const own = !upline
    ? []
    : upline.status !== 'ACTIVE'
      ? [{ message: `${upline.name} is not active.` }]
      : upline.kind !== 'BUSINESS'
        ? [{ message: `${upline.name} is a person. Only an agency can be an upline.` }]
        : [];
  return { links, current, problems: [...problems, ...own] };
};

/** P4: shows who and what moves before anything is saved (HIE-12). */
export const previewMove = async (ctx: Ctx, request: MoveRequest): Promise<MovePreview> => {
  const { links, current, problems } = await planMove(ctx, request);
  const names = await ctx.tx.query<{ id: string; name: string }>(
    'SELECT id, name FROM party WHERE id = ANY($1)',
    [[request.uplineId, current?.upperId].filter(Boolean)],
  );
  const nameOf = (id: string | undefined): string | null =>
    names.find((row) => row.id === id)?.name ?? null;
  const to = nameOf(request.uplineId);
  if (!to) throw notFound('The new upline');
  const moved = [
    request.partyId,
    ...downline(links, request.partyId, request.kind, request.effectiveFrom),
  ];
  const [premium] = await ctx.tx.query<{ total: string }>(
    `SELECT coalesce(sum(y.annual_premium * s.premium_pct / 100), 0)::numeric(14,2) AS total
     FROM policy_holder s JOIN policy y ON y.id = s.policy_id
     WHERE s.party_id = ANY($1) AND y.status = 'IN_FORCE'`,
    [moved],
  );
  const affected = `FROM policy_holder h JOIN policy y ON y.id = h.policy_id JOIN product d ON d.id = y.product_id
     JOIN party p ON p.id = h.party_id JOIN policy_seller s ON s.policy_id = y.id AND s.party_id = h.party_id
     JOIN commission_plan c ON c.code = s.plan_code
     WHERE h.party_id = ANY($1) AND y.status = 'IN_FORCE' AND ($2::text IS NULL OR d.product_line = $2)`;
  const [count] = await ctx.tx.query<{ policies: number; moves: number }>(
    `SELECT count(*)::int AS policies, (count(*) FILTER (WHERE c.renewal_hierarchy = 'CURRENT'))::int AS moves ${affected}`,
    [moved, request.productLine],
  );
  const examples = await ctx.tx.query<MovePreview['examples'][number]>(
    `SELECT y.id, y.number, y.customer, p.name AS seller, c.renewal_hierarchy = 'CURRENT' AS "renewalsMove"
     ${affected} ORDER BY y.annual_premium DESC LIMIT 8`,
    [moved, request.productLine],
  );
  return {
    policies: count?.policies ?? 0,
    renewalsMove: count?.moves ?? 0,
    examples,
    problems: problems.map((problem) => problem.message),
    from: nameOf(current?.upperId),
    to,
    peopleMoved: moved.length,
    premiumMoved: premium?.total ?? '0.00',
  };
};

export interface MoveResult {
  readonly linkId: string;
  readonly endedLinkId: string | null;
}

/** Ends the old link and adds a new one. History is never overwritten. */
export const moveProducer = async (ctx: Ctx, request: MoveRequest): Promise<MoveResult> => {
  const { current, problems } = await planMove(ctx, request);
  if (problems.length > 0) {
    throw conflict(problems.map((problem) => problem.message).join(' '), problems);
  }
  if (current) {
    if (current.effectiveFrom >= request.effectiveFrom) {
      await ctx.tx.query('DELETE FROM hierarchy_link WHERE id = $1', [current.id]);
    } else {
      await ctx.tx.query('UPDATE hierarchy_link SET effective_to = $2 WHERE id = $1', [
        current.id,
        addDays(request.effectiveFrom, -1),
      ]);
    }
  }
  const [link] = await ctx.tx.query<{ id: string }>(
    `INSERT INTO hierarchy_link (lower_id, upper_id, kind, product_line, effective_from, reason)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [
      request.partyId,
      request.uplineId,
      request.kind,
      request.productLine,
      request.effectiveFrom,
      request.reason,
    ],
  );
  await audit(ctx, {
    action: 'MOVED',
    subject: ['party', request.partyId],
    summary: `New ${request.kind.toLowerCase()} upline from ${formatDate(request.effectiveFrom)}: ${request.reason}`,
    before: current ?? null,
    after: request,
  });
  return { linkId: link?.id ?? '', endedLinkId: current?.id ?? null };
};
