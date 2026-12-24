import type { IsoDate, ProductLine } from '@pmc/domain';
import { addMonths, dec, formatDate, formatMoney, money, sum } from '@pmc/domain';
import { conflict, invalid, notFound } from '../http/errors.js';
import { eligibilityFor } from './clearance.js';
import { type Ctx, audit } from './context.js';

export interface TransferRequest {
  readonly fromId: string;
  readonly toId: string;
  /** Null moves every policy in force. */
  readonly policyIds: readonly string[] | null;
  readonly effectiveFrom: IsoDate;
  readonly reason: string;
}

interface Row {
  id: string;
  number: string;
  customer: string;
  product: string;
  state: string;
  line: ProductLine;
  authority: string;
  premium: string;
  seller_id: string;
  owed: string;
  /** What the producer earned on it in the last 12 months, before advances. */
  earned: string;
}
export interface TransferPreview {
  readonly policies: (Omit<Row, 'seller_id' | 'authority'> & { readonly problems: string[] })[];
  readonly premium: string;
  readonly earnedLastYear: string;
  readonly owed: string;
  readonly notes: string[];
}

const plan = async (ctx: Ctx, request: TransferRequest) => {
  if (request.fromId === request.toId) throw invalid('Choose a different producer.');
  const names = await ctx.tx.query<{ id: string; name: string; status: string }>(
    'SELECT id, name, status FROM party WHERE id = ANY($1)',
    [[request.fromId, request.toId]],
  );
  const from = names.find((row) => row.id === request.fromId);
  const to = names.find((row) => row.id === request.toId);
  if (!from || !to) throw notFound('That producer');
  if (to.status !== 'ACTIVE') throw conflict(`${to.name} is not active.`);
  const rows = await ctx.tx.query<Row>(
    `SELECT y.id, y.number, y.customer, d.name AS product, y.state, d.product_line AS line, d.line_of_authority AS authority,
            (y.annual_premium * h.premium_pct / 100)::numeric(14, 2)::text AS premium, h.seller_id,
            coalesce((SELECT advanced - repaid - recovered - written_off FROM advance_account a
              WHERE a.policy_id = y.id AND a.party_id = h.party_id), 0)::text AS owed,
            coalesce((SELECT sum(amount) FROM commission_line l WHERE l.policy_id = y.id AND l.party_id = h.party_id AND l.status = 'READY'
              AND l.kind NOT IN ('ADVANCE', 'RECOVERY', 'LOAN', 'LOAN_REPAID', 'DRAW', 'DRAW_REPAID') AND l.earned_on > $3), 0)::text AS earned
     FROM policy_holder h JOIN policy y ON y.id = h.policy_id JOIN product d ON d.id = y.product_id
     WHERE h.party_id = $1 AND y.status = 'IN_FORCE' AND ($2::uuid[] IS NULL OR y.id = ANY($2)) ORDER BY y.number`,
    [request.fromId, request.policyIds, addMonths(ctx.today, -12)],
  );
  const reasons = new Map<string, string[]>();
  for (const row of rows) {
    const key = `${row.line}:${row.state}:${row.authority}`;
    if (reasons.has(key)) continue;
    const { requirements } = await eligibilityFor(ctx, request.toId, {
      productLine: row.line,
      lineOfAuthority: row.authority,
      state: row.state,
      date: request.effectiveFrom,
    });
    reasons.set(
      key,
      requirements.filter((rule) => !rule.met).map((rule) => rule.reason),
    );
  }
  return {
    from,
    to,
    rows: rows.map((row) => ({
      ...row,
      problems: reasons.get(`${row.line}:${row.state}:${row.authority}`) ?? [],
    })),
  };
};

/** FIX-24: which policies move, what they earn, and what stays behind. */
export const previewTransfer = async (
  ctx: Ctx,
  request: TransferRequest,
): Promise<TransferPreview> => {
  const { from, to, rows } = await plan(ctx, request);
  const owed = money(sum(rows.map((row) => row.owed)));
  const blocked = rows.filter((row) => row.problems.length > 0).length;
  return {
    policies: rows.map(({ seller_id: _seller, authority: _authority, ...row }) => row),
    premium: money(sum(rows.map((row) => row.premium))),
    earnedLastYear: money(sum(rows.map((row) => row.earned))),
    owed,
    notes: [
      `Commission on premium from ${formatDate(request.effectiveFrom)} goes to ${to.name}, at their own level and under their own uplines.`,
      `Everything before that day stays with ${from.name}, including any chargeback on it.`,
      ...(dec(owed).isZero()
        ? []
        : [
            `${from.name} still owes ${formatMoney(owed)} on these. It will come out of their other pay.`,
          ]),
      ...(blocked > 0
        ? [
            `${to.name} is not cleared for ${blocked} of these, so commission on them would be held.`,
          ]
        : []),
    ],
  };
};

export const transferBook = async (ctx: Ctx, request: TransferRequest): Promise<number> => {
  const { from, to, rows } = await plan(ctx, request);
  if (rows.length === 0) throw conflict('There is no policy in force to move.');
  const [paid] = await ctx.tx.query<{ day: IsoDate }>(
    `SELECT max(event_date) AS day FROM premium_event WHERE policy_id = ANY($1) AND status = 'POSTED' AND event_date >= $2`,
    [rows.map((row) => row.id), request.effectiveFrom],
  );
  if (paid?.day)
    throw conflict(
      `Premium up to ${formatDate(paid.day)} has already been worked out. Choose a later day.`,
    );
  for (const row of rows) {
    await ctx.tx.query(
      `INSERT INTO policy_transfer (policy_id, seller_id, from_id, to_id, effective_from, ineligible_because, reason, moved_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        row.id,
        row.seller_id,
        from.id,
        to.id,
        request.effectiveFrom,
        row.problems,
        request.reason,
        ctx.actor.name,
      ],
    );
    await audit(ctx, {
      action: 'POLICY_MOVED',
      subject: ['policy', row.id],
      summary: `Moved from ${from.name} to ${to.name} from ${formatDate(request.effectiveFrom)}: ${request.reason}`,
    });
  }
  for (const [party, summary] of [
    [from, `${rows.length} policies moved to ${to.name}`],
    [to, `${rows.length} policies moved from ${from.name}`],
  ] as const) {
    await audit(ctx, {
      action: 'BOOK_MOVED',
      subject: ['party', party.id],
      summary: `${summary} from ${formatDate(request.effectiveFrom)}: ${request.reason}`,
    });
  }
  return rows.length;
};
