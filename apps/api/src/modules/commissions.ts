import {
  type CalculatedLine,
  type EndReason,
  type IsoDate,
  type PremiumEventKind,
  type SellerFact,
  type TraceStep,
  ZERO,
  applyEarned,
  calculateEvent,
  chargebackShare,
  dec,
  formatDate,
  formatMoney,
  isActiveOn,
  money,
  percentOf,
  recoverFromOther,
  toCents,
} from '@pmc/domain';
import { conflict, forbidden, invalid, notFound } from '../http/errors.js';
import { eligibilityFor } from './clearance.js';
import { type Ctx, audit } from './context.js';
import { type Terms, loadTerms } from './terms.js';
import { closeWorkItem, openWorkItem } from './work-items.js';

export interface EventRow {
  readonly id: string;
  readonly seq: string;
  readonly policy_id: string;
  readonly kind: PremiumEventKind;
  readonly amount: string;
  readonly event_date: IsoDate;
}

interface PolicyRow {
  id: string;
  number: string;
  product_id: string;
  state: string;
  customer: string;
  sale_date: IsoDate;
  effective_on: IsoDate;
  term_ends_on: IsoDate;
  monthly_premium: string;
  target_premium: string | null;
  insured_age: number | null;
  face_amount: string | null;
}

/** The producer a policy belongs to on the day of an event, after any move of the book. */
const HOLDER = `LEFT JOIN LATERAL (SELECT to_id, effective_from, ineligible_because FROM policy_transfer t
    WHERE t.policy_id = s.policy_id AND t.seller_id = s.party_id AND t.effective_from <= $5::date
    ORDER BY t.effective_from DESC LIMIT 1) t ON true`;

/** Calculates an event with the given terms. Nothing is saved, so previews and replays are safe. */
export const calculate = async (
  ctx: Ctx,
  event: EventRow,
  terms: Terms,
): Promise<CalculatedLine[]> => {
  const [policy] = await ctx.tx.query<PolicyRow>('SELECT * FROM policy WHERE id = $1', [
    event.policy_id,
  ]);
  const product = policy && terms.products.get(policy.product_id);
  if (!policy || !product) throw notFound('The policy for this event');
  // Premium credited to the same seller and plan earlier this year. Group scales count per case.
  const sellers = await ctx.tx.query<{
    partyId: string;
    planCode: string;
    premiumPct: string;
    ineligibleBecause: string[];
    yearToDatePremium: string;
    sellerSince: IsoDate | null;
  }>(
    `SELECT coalesce(t.to_id, s.party_id) AS "partyId", t.effective_from AS "sellerSince", s.plan_code AS "planCode", s.premium_pct::text AS "premiumPct",
            CASE WHEN t.to_id IS NULL THEN s.ineligible_because ELSE t.ineligible_because END AS "ineligibleBecause",
            (SELECT coalesce(sum(e.amount * o.premium_pct / 100), 0)::numeric(14,2)::text
             FROM premium_event e
             JOIN policy_seller o ON o.policy_id = e.policy_id AND o.party_id = s.party_id
             JOIN policy y ON y.id = e.policy_id
             WHERE o.plan_code = s.plan_code AND e.kind = $2 AND e.seq < $3
               AND CASE WHEN $4 THEN e.policy_id = $1
                          AND e.event_date >= y.effective_on
                            + (extract(year FROM age($5::date, y.effective_on)) || ' years')::interval
                        ELSE date_trunc('year', e.event_date) = date_trunc('year', $5::date) END
            ) AS "yearToDatePremium"
     FROM policy_seller s ${HOLDER} WHERE s.policy_id = $1 ORDER BY s.premium_pct DESC, s.party_id`,
    [policy.id, event.kind, event.seq, product.productLine === 'GROUP', event.event_date],
  );
  const lines = calculateEvent({
    event: { kind: event.kind, amount: event.amount, date: event.event_date },
    policy: {
      productCode: product.code,
      productLine: product.productLine,
      state: policy.state,
      saleDate: policy.sale_date,
      effectiveOn: policy.effective_on,
      monthlyPremium: policy.monthly_premium,
      targetPremium: policy.target_premium,
      insuredAge: policy.insured_age,
      faceAmount: policy.face_amount,
      advanceMonths: product.advanceMonths,
    },
    sellers: await withAdvanceRoom(ctx, event, sellers, terms),
    plans: terms.plans,
    rates: terms.rates,
    contracts: terms.contracts,
    links: terms.links,
    limitPct: terms.limits.get(`${product.productLine}:${policy.state}`) ?? null,
  });
  // Someone whose renewals stopped when their contract ended earns nothing on later premium.
  return lines
    .filter((line) => {
      const stopped = terms.renewalsEnd.get(line.partyId);
      return stopped === undefined || event.event_date <= stopped;
    })
    .flatMap((line) => {
      // FIX-28: after an ending, someone keeps only the share they had earned the right to.
      const vested = terms.vested.get(line.partyId);
      if (!vested || event.event_date <= vested.endedOn) return [line];
      if (vested.pct === 0) return [];
      const amount = money(dec(line.amount).times(vested.pct).dividedBy(100));
      return [
        {
          ...line,
          amount,
          trace: [
            ...line.trace,
            {
              label: 'Vested share',
              detail: `Kept after the contract ended on ${formatDate(vested.endedOn)}`,
              value: `${vested.pct}% is ${formatMoney(amount)}`,
            },
          ],
        },
      ];
    });
};

/** FIX-11: how much may still be paid early, from the producer's own limit and the plan's. */
const withAdvanceRoom = async <T extends { partyId: string; planCode: string }>(
  ctx: Ctx,
  event: EventRow,
  sellers: readonly T[],
  terms: Terms,
): Promise<(T & Pick<SellerFact, 'advanceRoom'>)[]> => {
  if (event.kind !== 'ISSUED') return [...sellers];
  const result = [];
  for (const seller of sellers) {
    const contract = terms.contracts.find(
      (item) => item.partyId === seller.partyId && isActiveOn(item, event.event_date),
    );
    const planCap = terms.advanceCaps.get(seller.planCode) ?? null;
    const own = contract?.advanceCap ?? null;
    if (own === null && planCap === null) {
      result.push(seller);
      continue;
    }
    const [paid] = await ctx.tx.query<{ own: string; plan: string }>(
      `SELECT coalesce(sum(l.amount) FILTER (WHERE l.earned_on > $3::date - make_interval(months => $4)), 0)::text AS own,
              coalesce(sum(l.amount) FILTER (WHERE l.plan_code = $5 AND l.earned_on > $3::date - interval '12 months'), 0)::text AS plan
       FROM commission_line l JOIN premium_event e ON e.id = l.event_id
       WHERE l.party_id = $1 AND l.kind = 'ADVANCE' AND l.status = 'READY' AND e.seq < $2`,
      [
        seller.partyId,
        event.seq,
        event.event_date,
        contract?.advanceCapMonths ?? 12,
        seller.planCode,
      ],
    );
    const rooms = [
      ...(own === null
        ? []
        : [
            {
              amount: dec(own).minus(paid?.own ?? 0),
              reason: `Your contract allows ${formatMoney(own)} early in ${contract?.advanceCapMonths ?? 12} months`,
            },
          ]),
      ...(planCap === null
        ? []
        : [
            {
              amount: dec(planCap).minus(paid?.plan ?? 0),
              reason: `This plan allows ${formatMoney(planCap)} early in 12 months`,
            },
          ]),
    ].sort((a, b) => a.amount.comparedTo(b.amount));
    const [least] = rooms;
    result.push({
      ...seller,
      advanceRoom: least
        ? { amount: money(least.amount.lessThan(0) ? 0 : least.amount), reason: least.reason }
        : null,
    });
  }
  return result;
};

interface NewLine {
  readonly partyId: string;
  readonly policyId: string | null;
  readonly eventId?: string | null;
  readonly sellerId?: string | null;
  readonly kind: string;
  readonly amount: string;
  readonly basisAmount?: string;
  readonly rate?: string;
  readonly planCode?: string | null;
  readonly holdReason?: string | null;
  readonly trace: readonly TraceStep[];
  readonly correctsId?: string | null;
  readonly runId?: string | null;
  readonly earnedOn: IsoDate;
  /** The loan or draw this line belongs to. */
  readonly agreementId?: string | null;
}

export const insertLine = async (ctx: Ctx, line: NewLine): Promise<string> => {
  const [row] = await ctx.tx.query<{ id: string }>(
    `INSERT INTO commission_line (party_id, policy_id, event_id, seller_id, kind, status, amount,
       basis_amount, rate, plan_code, hold_reason, trace, corrects_id, run_id, earned_on, agreement_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING id`,
    [
      line.partyId,
      line.policyId,
      line.eventId ?? null,
      line.sellerId ?? null,
      line.kind,
      line.holdReason ? 'HELD' : 'READY',
      line.amount,
      line.basisAmount ?? '0',
      line.rate ?? '0',
      line.planCode ?? null,
      line.holdReason ?? null,
      JSON.stringify(line.trace),
      line.correctsId ?? null,
      line.runId ?? null,
      line.earnedOn,
      line.agreementId ?? null,
    ],
  );
  if (!row) throw new Error('The line was not saved');
  return row.id;
};

/** ADV-2 and ADV-3: opens the account for an advance, or repays it from what was just earned. */
const settleAdvance = async (
  ctx: Ctx,
  line: { partyId: string; kind: string; amount: string },
  event: EventRow,
): Promise<void> => {
  if (line.kind === 'ADVANCE') {
    await ctx.tx.query(
      `INSERT INTO advance_account (policy_id, party_id, advanced, opened_on) VALUES ($1, $2, $3, $4)
       ON CONFLICT (policy_id, party_id) DO UPDATE SET advanced = advance_account.advanced + EXCLUDED.advanced`,
      [event.policy_id, line.partyId, line.amount, event.event_date],
    );
    return;
  }
  if (line.kind !== 'COMMISSION') return;
  const [account] = await ctx.tx.query<{ id: string; balance: string }>(
    `SELECT id, (advanced - repaid - recovered - written_off)::text AS balance FROM advance_account
     WHERE policy_id = $1 AND party_id = $2 FOR UPDATE`,
    [event.policy_id, line.partyId],
  );
  if (!account) return;
  const { repaid, balance } = applyEarned(account.balance, line.amount);
  if (repaid.lessThanOrEqualTo(0)) return;
  await ctx.tx.query('UPDATE advance_account SET repaid = repaid + $2 WHERE id = $1', [
    account.id,
    money(repaid),
  ]);
  await insertLine(ctx, {
    partyId: line.partyId,
    policyId: event.policy_id,
    eventId: event.id,
    kind: 'RECOVERY',
    amount: money(repaid.negated()),
    trace: [
      { label: 'Advance owed', detail: 'Before this payment', value: formatMoney(account.balance) },
      { label: 'Repaid', detail: 'From commission on the same policy', value: formatMoney(repaid) },
      { label: 'Still owed', detail: 'Repaid as premium comes in', value: formatMoney(balance) },
    ],
    earnedOn: event.event_date,
  });
};

const saveCalculated = async (
  ctx: Ctx,
  event: EventRow,
  lines: readonly CalculatedLine[],
): Promise<void> => {
  for (const line of lines) {
    await insertLine(ctx, {
      ...line,
      policyId: event.policy_id,
      eventId: event.id,
      earnedOn: event.event_date,
    });
    if (!line.holdReason) await settleAdvance(ctx, line, event);
  }
  const held = lines.filter((line) => line.holdReason);
  if (held.length === 0) return;
  const [policy] = await ctx.tx.query<{ number: string }>(
    'SELECT number FROM policy WHERE id = $1',
    [event.policy_id],
  );
  await openWorkItem(ctx, {
    type: 'HELD_COMMISSION',
    title: `Commission held on ${policy?.number ?? 'a policy'}`,
    detail: [...new Set(held.map((line) => line.holdReason))].join(' '),
    subject: ['policy', event.policy_id],
    amount: money(held.reduce((total, line) => total.plus(line.amount), ZERO)),
  });
};

export const postEvent = async (ctx: Ctx, event: EventRow, terms?: Terms): Promise<void> =>
  saveCalculated(ctx, event, await calculate(ctx, event, terms ?? (await loadTerms(ctx))));

/** Tries held lines again after a credential, rate or limit is fixed (TXN-8). */
export const retryHeld = async (ctx: Ctx, policyId: string): Promise<{ released: number }> => {
  const { tx } = ctx;
  const [policy] = await tx.query<PolicyRow>('SELECT * FROM policy WHERE id = $1', [policyId]);
  if (!policy) throw notFound('That policy');
  const terms = await loadTerms(ctx);
  const product = terms.products.get(policy.product_id);
  if (!product) throw notFound('That product');
  const sellers = await tx.query<{ party_id: string }>(
    'SELECT party_id FROM policy_seller WHERE policy_id = $1',
    [policyId],
  );
  for (const seller of sellers) {
    const eligibility = await eligibilityFor(ctx, seller.party_id, {
      productLine: product.productLine,
      lineOfAuthority: product.lineOfAuthority,
      state: policy.state,
      date: policy.sale_date,
    });
    await tx.query(
      'UPDATE policy_seller SET ineligible_because = $3 WHERE policy_id = $1 AND party_id = $2',
      [
        policyId,
        seller.party_id,
        eligibility.requirements.filter((rule) => !rule.met).map((rule) => rule.reason),
      ],
    );
  }
  const moves = await tx.query<{ id: string; to_id: string; effective_from: IsoDate }>(
    'SELECT id, to_id, effective_from FROM policy_transfer WHERE policy_id = $1',
    [policyId],
  );
  for (const move of moves) {
    const eligibility = await eligibilityFor(ctx, move.to_id, {
      productLine: product.productLine,
      lineOfAuthority: product.lineOfAuthority,
      state: policy.state,
      date: move.effective_from,
    });
    await tx.query('UPDATE policy_transfer SET ineligible_because = $2 WHERE id = $1', [
      move.id,
      eligibility.requirements.filter((rule) => !rule.met).map((rule) => rule.reason),
    ]);
  }
  const events = await tx.query<EventRow>(
    `SELECT * FROM premium_event e WHERE policy_id = $1 AND status = 'POSTED' AND EXISTS
       (SELECT 1 FROM commission_line l WHERE l.event_id = e.id AND l.status = 'HELD')
     ORDER BY seq`,
    [policyId],
  );
  let released = 0;
  for (const event of events) {
    const lines = await calculate(ctx, event, terms);
    const heldBefore = await tx.query<{ party_id: string; kind: string; seller_id: string }>(
      `UPDATE commission_line SET status = 'CANCELLED' WHERE event_id = $1 AND status = 'HELD'
       RETURNING party_id, kind, seller_id`,
      [event.id],
    );
    const sellersHeld = new Set(heldBefore.map((line) => line.seller_id));
    const again = lines.filter((line) => sellersHeld.has(line.sellerId));
    released += again.filter((line) => !line.holdReason).length;
    await saveCalculated(ctx, event, again);
  }
  const [stillHeld] = await tx.query(
    "SELECT 1 FROM commission_line WHERE policy_id = $1 AND status = 'HELD'",
    [policyId],
  );
  if (!stillHeld) await closeWorkItem(ctx, 'HELD_COMMISSION', policyId, 'Released');
  await audit(ctx, {
    action: 'HELD_RETRIED',
    subject: ['policy', policyId],
    summary: `${released} line${released === 1 ? '' : 's'} released`,
  });
  return { released };
};

/** Fixing what blocked one producer releases everything that waited for it, with no one pressing retry. */
export const retryHeldFor = async (ctx: Ctx, partyId: string): Promise<void> => {
  const policies = await ctx.tx.query<{ id: string }>(
    `SELECT DISTINCT policy_id AS id FROM commission_line
     WHERE status = 'HELD' AND policy_id IS NOT NULL AND (seller_id = $1 OR party_id = $1)`,
    [partyId],
  );
  for (const { id } of policies) await retryHeld(ctx, id);
};

/** What each party has earned on an event so far, corrections included. */
const postedByParty = async (ctx: Ctx, eventId: string): Promise<Map<string, string>> => {
  const rows = await ctx.tx.query<{ party_id: string; total: string }>(
    `SELECT party_id, sum(amount)::text AS total FROM commission_line
     WHERE event_id = $1 AND status = 'READY' AND kind IN ('COMMISSION', 'OVERRIDE', 'ADJUSTMENT')
     GROUP BY party_id`,
    [eventId],
  );
  return new Map(rows.map((row) => [row.party_id, row.total]));
};

/** An advance is a loan against later earnings, so only earned lines are ever corrected. */
const isEarned = (line: CalculatedLine): boolean => !line.holdReason && line.kind !== 'ADVANCE';

export interface Difference {
  readonly partyId: string;
  readonly expected: string;
  readonly before: string;
  readonly difference: string;
  readonly trace: readonly TraceStep[];
}

/**
 * What one event is worth under new terms, less what it was worth under the old ones. Comparing
 * terms with terms, not with what was posted, keeps unrelated mistakes out of the result.
 */
const differencesFor = async (
  ctx: Ctx,
  event: EventRow,
  before: Terms,
  after: Terms,
): Promise<Difference[]> => {
  // Held lines are worked out afresh when they are released, so they must not be corrected too.
  const held = new Set(
    (
      await ctx.tx.query<{ seller_id: string }>(
        "SELECT DISTINCT seller_id FROM commission_line WHERE event_id = $1 AND status = 'HELD'",
        [event.id],
      )
    ).map((line) => line.seller_id),
  );
  const earned = async (terms: Terms): Promise<CalculatedLine[]> =>
    (await calculate(ctx, event, terms)).filter(
      (line) => isEarned(line) && !held.has(line.sellerId),
    );
  const [old, now] = [await earned(before), await earned(after)];
  const totalFor = (lines: readonly CalculatedLine[], partyId: string) =>
    lines
      .filter((line) => line.partyId === partyId)
      .reduce((total, line) => total.plus(line.amount), ZERO);
  return [...new Set([...old, ...now].map((line) => line.partyId))].flatMap((partyId) => {
    const expected = totalFor(now, partyId);
    const difference = expected.minus(totalFor(old, partyId));
    if (difference.isZero()) return [];
    return [
      {
        partyId,
        expected: money(expected),
        before: money(totalFor(old, partyId)),
        difference: money(difference),
        trace: now.find((line) => line.partyId === partyId)?.trace ?? [],
      },
    ];
  });
};

const eventsSince = (ctx: Ctx, from: IsoDate): Promise<EventRow[]> =>
  ctx.tx.query<EventRow>(
    `SELECT e.* FROM premium_event e JOIN policy p ON p.id = e.policy_id
     WHERE e.status = 'POSTED' AND e.event_date >= $1 AND p.end_reason IS DISTINCT FROM 'FREE_LOOK'
       AND e.kind IN ('ISSUED', 'COLLECTED', 'ENROLLMENT', 'ACCOUNT_VALUE') ORDER BY e.seq`,
    [from],
  );

/** RAT-7, AGT-9: what past business would have paid under other terms. Saves nothing. */
export const previewTerms = async (
  ctx: Ctx,
  from: IsoDate,
  terms: { readonly before: Terms; readonly after: Terms },
): Promise<{ readonly events: number; readonly differences: Difference[] }> => {
  const events = await eventsSince(ctx, from);
  const totals = new Map<string, Difference>();
  for (const event of events) {
    for (const change of await differencesFor(ctx, event, terms.before, terms.after)) {
      const sofar = totals.get(change.partyId);
      const add = (a: string | undefined, b: string): string => money(dec(a ?? 0).plus(b));
      totals.set(change.partyId, {
        partyId: change.partyId,
        expected: add(sofar?.expected, change.expected),
        before: add(sofar?.before, change.before),
        difference: add(sofar?.difference, change.difference),
        trace: [],
      });
    }
  }
  return { events: events.length, differences: [...totals.values()] };
};

/** CAL-6: posts the difference in the open period. The original lines stay as they were. */
export const recalculate = async (
  ctx: Ctx,
  from: IsoDate,
  before: Terms,
  reason: string,
): Promise<{ readonly corrections: number }> => {
  const after = await loadTerms(ctx);
  let corrections = 0;
  for (const event of await eventsSince(ctx, from)) {
    for (const change of await differencesFor(ctx, event, before, after)) {
      const [original] = await ctx.tx.query<{ id: string }>(
        `SELECT id FROM commission_line WHERE event_id = $1 AND party_id = $2 AND status = 'READY'
         ORDER BY seq LIMIT 1`,
        [event.id, change.partyId],
      );
      await insertLine(ctx, {
        partyId: change.partyId,
        policyId: event.policy_id,
        eventId: event.id,
        kind: 'ADJUSTMENT',
        amount: change.difference,
        trace: [
          ...change.trace,
          {
            label: 'Before the change',
            detail: event.event_date,
            value: formatMoney(change.before),
          },
          { label: 'Correction', detail: reason, value: formatMoney(change.difference) },
        ],
        correctsId: original?.id ?? null,
        earnedOn: ctx.today,
      });
      corrections += 1;
    }
  }
  return { corrections };
};

/** Replays the event behind one line and compares it with what was posted (CAL-5, DSP-2). */
export const replayLine = async (
  ctx: Ctx,
  lineId: string,
): Promise<{
  readonly line: LineDetail;
  readonly expected: string;
  readonly posted: string;
  readonly holdReason: string | null;
}> => {
  const line = await getLine(ctx, lineId);
  if (!line.eventId || !['COMMISSION', 'OVERRIDE', 'ADJUSTMENT'].includes(line.kind)) {
    return { line, expected: line.amount, posted: line.amount, holdReason: line.holdReason };
  }
  const [event] = await ctx.tx.query<EventRow>('SELECT * FROM premium_event WHERE id = $1', [
    line.eventId,
  ]);
  if (!event) throw notFound('The premium event');
  const own = (await calculate(ctx, event, await loadTerms(ctx))).filter(
    (item) => item.partyId === line.partyId && item.kind !== 'ADVANCE',
  );
  const posted = (await postedByParty(ctx, event.id)).get(line.partyId);
  return {
    line,
    expected: money(own.reduce((total, item) => total.plus(item.amount), ZERO)),
    posted: money(posted ?? 0),
    holdReason: own.find((item) => item.holdReason)?.holdReason ?? null,
  };
};

export interface LineDetail {
  readonly id: string;
  readonly partyId: string;
  readonly partyName: string;
  readonly eventId: string | null;
  readonly policyId: string | null;
  readonly policyNumber: string | null;
  readonly product: string | null;
  readonly sellerName: string | null;
  readonly kind: string;
  readonly status: string;
  readonly amount: string;
  readonly rate: string;
  readonly earnedOn: IsoDate;
  readonly holdReason: string | null;
  readonly runId: string | null;
  readonly trace: readonly TraceStep[];
}

const LINE = `SELECT l.id, l.party_id AS "partyId", p.name AS "partyName", l.event_id AS "eventId",
    l.policy_id AS "policyId", y.number AS "policyNumber", d.name AS product, s.name AS "sellerName",
    l.kind, l.status, l.amount::text AS amount, l.rate::text AS rate, l.earned_on AS "earnedOn",
    l.hold_reason AS "holdReason", l.run_id AS "runId", l.trace
  FROM commission_line l JOIN party p ON p.id = l.party_id
  LEFT JOIN policy y ON y.id = l.policy_id LEFT JOIN product d ON d.id = y.product_id
  LEFT JOIN party s ON s.id = l.seller_id`;

export const getLine = async (ctx: Ctx, id: string): Promise<LineDetail> => {
  const [line] = await ctx.tx.query<LineDetail>(`${LINE} WHERE l.id = $1`, [id]);
  if (!line) throw notFound('That commission line');
  return line;
};

export const listLines = (
  ctx: Ctx,
  filter: {
    readonly partyId?: string | undefined;
    readonly policyId?: string | undefined;
    readonly runId?: string | undefined;
    /** Lines not yet in any run. */
    readonly open?: boolean | undefined;
    readonly held?: boolean | undefined;
    readonly limit?: number;
    readonly oldestFirst?: boolean;
  },
): Promise<LineDetail[]> =>
  ctx.tx.query<LineDetail>(
    `${LINE} WHERE l.status <> 'CANCELLED'
       AND ($1::uuid IS NULL OR l.party_id = $1) AND ($2::uuid IS NULL OR l.policy_id = $2)
       AND ($3::uuid IS NULL OR l.run_id = $3) AND (NOT $4 OR l.run_id IS NULL)
       AND (NOT $5 OR l.status = 'HELD')
     ORDER BY l.seq ${filter.oldestFirst ? 'ASC' : 'DESC'} LIMIT $6`,
    [
      filter.partyId ?? null,
      filter.policyId ?? null,
      filter.runId ?? null,
      filter.open ?? false,
      filter.held ?? false,
      filter.limit ?? 500,
    ],
  );

/** CHB-1 to CHB-3: takes back the unearned share from everyone paid on the policy. */
export const chargeBack = async (
  ctx: Ctx,
  event: { readonly id: string; readonly policyId: string; readonly date: IsoDate },
  reason: EndReason,
  terms: Terms,
): Promise<void> => {
  const [policy] = await ctx.tx.query<PolicyRow>('SELECT * FROM policy WHERE id = $1', [
    event.policyId,
  ]);
  const product = policy && terms.products.get(policy.product_id);
  if (!policy || !product) throw notFound('That policy');
  const decision = chargebackShare({
    reason,
    rule: product.chargebackRule,
    effectiveOn: policy.effective_on,
    termEndsOn: policy.term_ends_on,
    endedOn: event.date,
  });
  await ctx.tx.query(
    `UPDATE commission_line SET status = 'CANCELLED' WHERE policy_id = $1 AND status = 'HELD'`,
    [policy.id],
  );
  if (decision.pct.isZero()) return;
  // Advances are left to their account, which already tracks what was never earned.
  const paid = await ctx.tx.query<{ party_id: string; total: string; first: string }>(
    `SELECT party_id, sum(amount)::text AS total, (array_agg(id ORDER BY seq))[1] AS first
     FROM commission_line WHERE policy_id = $1 AND status = 'READY'
       AND kind IN ('COMMISSION', 'OVERRIDE', 'ADJUSTMENT', 'CHARGEBACK')
     GROUP BY party_id HAVING sum(amount) > 0 ORDER BY party_id`,
    [policy.id],
  );
  for (const row of paid) {
    const amount = toCents(percentOf(row.total, decision.pct));
    if (amount.isZero()) continue;
    await insertLine(ctx, {
      partyId: row.party_id,
      policyId: policy.id,
      eventId: event.id,
      kind: 'CHARGEBACK',
      amount: money(amount.negated()),
      rate: decision.pct.toDecimalPlaces(4).toString(),
      trace: [
        { label: 'Paid on this policy', detail: policy.number, value: formatMoney(row.total) },
        {
          label: 'Share to return',
          detail: decision.reason,
          value: `${decision.pct.toDecimalPlaces(2).toString()}%`,
        },
        {
          label: 'Taken back',
          detail: 'Rounded to the cent',
          value: formatMoney(amount.negated()),
        },
      ],
      correctsId: row.first,
      earnedOn: event.date,
    });
  }
};

export interface AdvanceAccount {
  readonly id: string;
  readonly partyId: string;
  readonly partyName: string;
  readonly policyNumber: string;
  readonly policyStatus: string;
  readonly advanced: string;
  readonly repaid: string;
  readonly recovered: string;
  readonly balance: string;
  readonly recoveryPct: string;
  readonly pausedUntil: IsoDate | null;
  readonly openedOn: IsoDate;
  /** The most taken from one payment run, when someone set it. */
  readonly perRun: string | null;
  /** True when the policy cannot repay it any more, because it ended or moved to someone else. */
  readonly fromOtherPay: boolean;
  readonly waiting: {
    readonly id: string;
    readonly asked: string;
    readonly askedBy: string;
  } | null;
}

export const listAdvances = (ctx: Ctx, partyId: string | null): Promise<AdvanceAccount[]> =>
  ctx.tx.query<AdvanceAccount>(
    `SELECT a.id, a.party_id AS "partyId", p.name AS "partyName", y.number AS "policyNumber",
            y.status AS "policyStatus", a.advanced::text, a.repaid::text, a.recovered::text,
            (a.advanced - a.repaid - a.recovered - a.written_off)::text AS balance,
            coalesce(a.recovery_pct, (SELECT c.recovery_pct FROM contract c WHERE c.party_id = a.party_id
               ORDER BY c.effective_from DESC LIMIT 1), 0)::text AS "recoveryPct",
            a.paused_until AS "pausedUntil", a.opened_on AS "openedOn", a.per_run::text AS "perRun",
            (y.status = 'ENDED' OR EXISTS (SELECT 1 FROM policy_transfer t WHERE t.policy_id = y.id AND t.from_id = a.party_id
               AND t.effective_from <= current_date)) AS "fromOtherPay",
            (SELECT jsonb_build_object('id', q.id, 'asked', q.change->>'action', 'askedBy', u.name)
             FROM recovery_request q JOIN app_user u ON u.id = q.asked_by WHERE q.account_id = a.id AND q.status = 'WAITING') AS waiting
     FROM advance_account a JOIN party p ON p.id = a.party_id JOIN policy y ON y.id = a.policy_id
     WHERE ($1::uuid IS NULL OR a.party_id = $1)
       AND a.advanced - a.repaid - a.recovered - a.written_off > 0
     ORDER BY y.status, a.opened_on`,
    [partyId],
  );

export type RecoveryChange =
  /** At most this much from each payment run, which spreads the debt out. */
  | { readonly action: 'SPREAD'; readonly perRun: string; readonly reason: string }
  | { readonly action: 'PAUSE'; readonly until: IsoDate; readonly reason: string }
  | { readonly action: 'SET_PERCENT'; readonly percent: number; readonly reason: string }
  | { readonly action: 'WRITE_OFF'; readonly amount: string; readonly reason: string };

const openAccount = async (ctx: Ctx, accountId: string): Promise<AdvanceAccount> => {
  const account = (await listAdvances(ctx, null)).find((item) => item.id === accountId);
  if (!account) throw notFound('An open advance account');
  return account;
};

const checkRecovery = (ctx: Ctx, account: AdvanceAccount, change: RecoveryChange): void => {
  if (change.action === 'PAUSE' && change.until <= ctx.today)
    throw invalid('Choose a date in the future.');
  if (
    change.action === 'WRITE_OFF' &&
    (dec(change.amount).lessThanOrEqualTo(0) || dec(change.amount).greaterThan(account.balance))
  ) {
    throw invalid(`Enter an amount up to ${formatMoney(account.balance)}.`);
  }
};

const inWords = (change: RecoveryChange): string => {
  switch (change.action) {
    case 'PAUSE':
      return `pause recovery until ${formatDate(change.until)}`;
    case 'SET_PERCENT':
      return `take ${change.percent}% of other pay`;
    case 'SPREAD':
      return `take at most ${formatMoney(change.perRun)} from each run`;
    case 'WRITE_OFF':
      return `write off ${formatMoney(change.amount)}`;
  }
};

/** FIX-34: one person asks, with a reason, and a second one approves. */
export const askRecovery = async (
  ctx: Ctx,
  accountId: string,
  change: RecoveryChange,
): Promise<void> => {
  if (ctx.via === 'AGENT') throw forbidden('The agent never changes what someone owes.');
  const account = await openAccount(ctx, accountId);
  if (account.waiting) throw conflict('Another change to this advance is waiting for approval.');
  checkRecovery(ctx, account, change);
  const [row] = await ctx.tx.query<{ id: string }>(
    'INSERT INTO recovery_request (account_id, change, reason, asked_by) VALUES ($1, $2, $3, $4) RETURNING id',
    [accountId, JSON.stringify(change), change.reason, ctx.actor.id],
  );
  await openWorkItem(ctx, {
    type: 'RECOVERY_APPROVAL',
    title: `Approve for ${account.partyName}: ${inWords(change)}`,
    detail: `${account.policyNumber}, ${formatMoney(account.balance)} owed. ${change.reason}`,
    subject: ['recovery_request', row?.id ?? ''],
    amount: account.balance,
    notFor: ctx.actor.id,
  });
  await audit(ctx, {
    action: 'RECOVERY_ASKED',
    subject: ['party', account.partyId],
    summary: `${account.policyNumber}: asked to ${inWords(change)}. ${change.reason}`,
  });
};

export const decideRecovery = async (ctx: Ctx, id: string, approve: boolean): Promise<void> => {
  const [request] = await ctx.tx.query<{
    account_id: string;
    change: RecoveryChange;
    asked_by: string;
    status: string;
  }>('SELECT * FROM recovery_request WHERE id = $1 FOR UPDATE', [id]);
  if (!request) throw notFound('That request');
  if (request.status !== 'WAITING') throw conflict('This has already been decided.');
  if (approve && request.asked_by === ctx.actor.id)
    throw forbidden('You asked for this, so someone else must approve it.');
  await ctx.tx.query(
    'UPDATE recovery_request SET status = $2, decided_by = $3, decided_at = now() WHERE id = $1',
    [id, approve ? 'APPROVED' : 'DECLINED', ctx.actor.id],
  );
  await closeWorkItem(ctx, 'RECOVERY_APPROVAL', id, approve ? 'Approved' : 'Declined');
  if (approve) await changeRecovery(ctx, request.account_id, request.change);
  else {
    const account = await openAccount(ctx, request.account_id);
    await audit(ctx, {
      action: 'RECOVERY_DECLINED',
      subject: ['party', account.partyId],
      summary: `${account.policyNumber}: did not agree to ${inWords(request.change)}`,
    });
  }
};

/** ADV-5: puts an approved change in place. The reason goes into history. */
const changeRecovery = async (
  ctx: Ctx,
  accountId: string,
  change: RecoveryChange,
): Promise<void> => {
  const account = await openAccount(ctx, accountId);
  checkRecovery(ctx, account, change);
  switch (change.action) {
    case 'SPREAD':
      await ctx.tx.query('UPDATE advance_account SET per_run = $2 WHERE id = $1', [
        accountId,
        change.perRun,
      ]);
      break;
    case 'PAUSE':
      await ctx.tx.query('UPDATE advance_account SET paused_until = $2 WHERE id = $1', [
        accountId,
        change.until,
      ]);
      break;
    case 'SET_PERCENT':
      await ctx.tx.query('UPDATE advance_account SET recovery_pct = $2 WHERE id = $1', [
        accountId,
        change.percent,
      ]);
      break;
    case 'WRITE_OFF':
      await ctx.tx.query(
        'UPDATE advance_account SET written_off = written_off + $2 WHERE id = $1',
        [accountId, change.amount],
      );
      // The loan will not come back, so it leaves the receivable and becomes a cost (PAY-15).
      await ctx.tx.query(
        `INSERT INTO journal_entry (account, debit, credit, posted_on, memo) VALUES
           ('Advances written off', $1, 0, $2, $3), ('Agent advances receivable', 0, $1, $2, $3)`,
        [change.amount, ctx.today, `Write-off, ${account.policyNumber}, ${account.partyName}`],
      );
      break;
  }
  await audit(ctx, {
    action: 'RECOVERY_CHANGED',
    subject: ['party', account.partyId],
    summary: `${account.policyNumber}: ${inWords(change)}. ${change.reason}`,
    before: account,
    after: change,
  });
};

/** Posts a correction by hand. It is paid only after a second person approves the run. */
export const postAdjustment = async (
  ctx: Ctx,
  input: {
    readonly partyId: string;
    readonly amount: string;
    readonly reason: string;
    readonly correctsId?: string | null;
  },
): Promise<string> => {
  if (dec(input.amount).isZero()) throw invalid('Enter an amount other than zero.');
  const original = input.correctsId ? await getLine(ctx, input.correctsId) : null;
  const id = await insertLine(ctx, {
    partyId: input.partyId,
    policyId: original?.policyId ?? null,
    eventId: original?.eventId ?? null,
    kind: 'ADJUSTMENT',
    amount: money(input.amount),
    trace: [{ label: 'Adjustment', detail: input.reason, value: formatMoney(input.amount) }],
    correctsId: input.correctsId ?? null,
    earnedOn: ctx.today,
  });
  await audit(ctx, {
    action: 'ADJUSTED',
    subject: ['party', input.partyId],
    summary: `${formatMoney(input.amount)}: ${input.reason}`,
  });
  return id;
};

export interface PlannedRecovery {
  readonly policyNumber: string;
  readonly owed: string;
  readonly taken: string;
  readonly limit: string;
}

/** ADV-4: what the next run would take from other pay, oldest advance first. Nothing is saved. */
export const planRecovery = async (
  ctx: Ctx,
  partyId: string,
  activity: string,
): Promise<(PlannedRecovery & { readonly account: AdvanceAccount })[]> => {
  let available = dec(activity);
  const planned = [];
  for (const account of await listAdvances(ctx, partyId)) {
    if (!account.fromOtherPay || (account.pausedUntil && account.pausedUntil >= ctx.today))
      continue;
    const taken = recoverFromOther(account.balance, available, account.recoveryPct, account.perRun);
    if (taken.lessThanOrEqualTo(0)) continue;
    available = available.minus(taken);
    planned.push({
      account,
      policyNumber: account.policyNumber,
      owed: account.balance,
      taken: money(taken),
      limit: account.perRun
        ? `At most ${formatMoney(account.perRun)} from each run`
        : `At most ${dec(account.recoveryPct).toString()}% of other pay`,
    });
  }
  return planned;
};
