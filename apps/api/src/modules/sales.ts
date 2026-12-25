import {
  type EndReason,
  type IsoDate,
  type PremiumEventKind,
  type ProductLine,
  splitTotalsWhole,
  formatDate,
} from '@pmc/domain';
import { conflict, invalid, notFound } from '../http/errors.js';
import type { Ports } from '../ports/registry.js';
import { requestAppointment } from './appointments.js';
import { eligibilityFor } from './clearance.js';
import { type EventRow, chargeBack, postEvent } from './commissions.js';
import { type Ctx, audit } from './context.js';
import { type Terms, loadTerms } from './terms.js';
import { closeWorkItem, openWorkItem } from './work-items.js';

export const PREMIUM_MODES = ['MONTHLY', 'QUARTERLY', 'SEMIANNUAL', 'ANNUAL', 'SINGLE'] as const;
export const PAID_BY = ['BANK_DRAFT', 'CARD', 'CHECK', 'PAYROLL', 'DIRECT_BILL'] as const;
export type PremiumMode = (typeof PREMIUM_MODES)[number];
export type PaidBy = (typeof PAID_BY)[number];

export interface NewPolicy {
  readonly number: string;
  readonly productCode: string;
  readonly state: string;
  readonly customer: string;
  readonly saleDate: IsoDate;
  readonly effectiveOn: IsoDate;
  readonly termEndsOn: IsoDate;
  readonly annualPremium: string;
  readonly monthlyPremium: string;
  readonly targetPremium?: string | undefined;
  /** Needed only where rates depend on them. */
  readonly insuredAge?: number | undefined;
  readonly faceAmount?: string | undefined;
  readonly premiumMode?: PremiumMode | undefined;
  readonly paidBy?: PaidBy | undefined;
  /** Who looks after the customer, when it is not the first seller. */
  readonly servicingId?: string | undefined;
  readonly sellers: readonly {
    readonly partyId: string;
    /** Left out, the plan assigned to the producer for this product line is used. */
    readonly planCode?: string | undefined;
    readonly premiumPct: string;
    /** SPL-3: production credit can differ from the pay split. */
    readonly creditPct?: string | undefined;
  }[];
}

const assignedPlan = async (
  ctx: Ctx,
  partyId: string,
  productLine: string,
  date: IsoDate,
): Promise<string> => {
  const [row] = await ctx.tx.query<{ plan_code: string }>(
    `SELECT plan_code FROM plan_assignment WHERE party_id = $1 AND product_line = $2
       AND effective_from <= $3 AND (effective_to IS NULL OR effective_to >= $3)`,
    [partyId, productLine, date],
  );
  if (!row)
    throw invalid('This producer has no plan for that product line. Assign one, or name a plan.');
  return row.plan_code;
};

/** TXN-1, SPL-1, TXN-8: records a sale, checks each seller on the sale date, and appoints if due. */
export const recordPolicy = async (
  ctx: Ctx,
  ports: Ports,
  input: NewPolicy,
  terms?: Terms,
): Promise<string> => {
  if (!splitTotalsWhole(input.sellers.map((seller) => seller.premiumPct))) {
    throw invalid('The split must total exactly 100%.');
  }
  const { products, plans } = terms ?? (await loadTerms(ctx));
  const product = [...products.values()].find((item) => item.code === input.productCode);
  if (!product) throw notFound(`Product ${input.productCode}`);
  const sellers: {
    partyId: string;
    planCode: string;
    premiumPct: string;
    creditPct?: string | undefined;
  }[] = [];
  for (const seller of input.sellers) {
    const planCode =
      seller.planCode ??
      (await assignedPlan(ctx, seller.partyId, product.productLine, input.saleDate));
    if (!plans.some((plan) => plan.code === planCode)) throw notFound(`Plan ${planCode}`);
    sellers.push({ ...seller, planCode });
  }

  const [policy] = await ctx.tx.query<{ id: string }>(
    `INSERT INTO policy (number, product_id, state, customer, status, sale_date, effective_on,
                         term_ends_on, annual_premium, monthly_premium, target_premium,
                         insured_age, face_amount, premium_mode, paid_by, servicing_id)
     VALUES ($1, $2, $3, $4, 'IN_FORCE', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
     ON CONFLICT (tenant_id, number) DO NOTHING RETURNING id`,
    [
      input.number,
      product.id,
      input.state,
      input.customer,
      input.saleDate,
      input.effectiveOn,
      input.termEndsOn,
      input.annualPremium,
      input.monthlyPremium,
      input.targetPremium ?? null,
      input.insuredAge ?? null,
      input.faceAmount ?? null,
      input.premiumMode ?? null,
      input.paidBy ?? null,
      input.servicingId ?? null,
    ],
  );
  if (!policy) throw conflict(`Policy ${input.number} is already recorded.`);

  for (const seller of sellers) {
    const { requirements } = await eligibilityFor(ctx, seller.partyId, {
      productLine: product.productLine,
      lineOfAuthority: product.lineOfAuthority,
      state: input.state,
      date: input.saleDate,
      entityId: product.entityId,
    });
    await ctx.tx.query(
      `INSERT INTO policy_seller (policy_id, party_id, plan_code, premium_pct, credit_pct, ineligible_because)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        policy.id,
        seller.partyId,
        seller.planCode,
        seller.premiumPct,
        seller.creditPct ?? seller.premiumPct,
        requirements.filter((rule) => !rule.met).map((rule) => rule.reason),
      ],
    );
    await requestAppointment(ctx, ports, {
      partyId: seller.partyId,
      state: input.state,
      lineOfAuthority: product.lineOfAuthority,
      firstBusiness: true,
      entityId: product.entityId,
    });
  }
  await audit(ctx, {
    action: 'POLICY_RECORDED',
    subject: ['policy', policy.id],
    summary: `${input.number}, ${product.name}, ${input.state}`,
  });
  return policy.id;
};

/** FIX-22: details that change no commission. What pay depends on is never edited here. */
export const changePolicyDetails = async (
  ctx: Ctx,
  id: string,
  next: {
    readonly servicingId: string | null;
    readonly premiumMode: PremiumMode | null;
    readonly paidBy: PaidBy | null;
  },
): Promise<void> => {
  const [before] = await ctx.tx.query<Record<string, string | null>>(
    'SELECT number, servicing_id AS "servicingId", premium_mode AS "premiumMode", paid_by AS "paidBy" FROM policy WHERE id = $1 FOR UPDATE',
    [id],
  );
  if (!before) throw notFound('That policy');
  if (next.servicingId) {
    const [agent] = await ctx.tx.query("SELECT 1 FROM party WHERE id = $1 AND status = 'ACTIVE'", [
      next.servicingId,
    ]);
    if (!agent) throw invalid('Choose a producer who works with you now.');
  }
  await ctx.tx.query(
    'UPDATE policy SET servicing_id = $2, premium_mode = $3, paid_by = $4 WHERE id = $1',
    [id, next.servicingId, next.premiumMode, next.paidBy],
  );
  await audit(ctx, {
    action: 'POLICY_DETAILS',
    subject: ['policy', id],
    summary: `Details of ${before.number} changed`,
    before,
    after: next,
  });
};

export type SourceEvent = {
  /** The source system's own ID. Sending it again changes nothing (TXN-3). */
  readonly sourceEventId: string;
  readonly policyNumber: string;
  readonly date: IsoDate;
} & (
  | { readonly kind: PremiumEventKind; readonly amount: string }
  | { readonly kind: 'ENDED'; readonly reason: EndReason }
);

export type EventOutcome = 'POSTED' | 'ALREADY_RECORDED' | 'SUSPENSE' | 'DIFFERENT';

export const recordEvent = async (
  ctx: Ctx,
  input: SourceEvent,
  terms?: Terms,
): Promise<EventOutcome> => {
  const { tx } = ctx;
  const [policy] = await tx.query<{ id: string; status: string }>(
    'SELECT id, status FROM policy WHERE number = $1 FOR UPDATE',
    [input.policyNumber],
  );
  const suspenseReason = !policy
    ? `Policy ${input.policyNumber} is not known.`
    : policy.status === 'ENDED'
      ? `Policy ${input.policyNumber} has already ended.`
      : null;
  const [event] = await tx.query<EventRow>(
    `INSERT INTO premium_event (source_event_id, policy_id, policy_number, kind, amount, event_date,
                                reason, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (tenant_id, source_event_id) DO NOTHING RETURNING *`,
    [
      input.sourceEventId,
      policy?.id ?? null,
      input.policyNumber,
      input.kind,
      input.kind === 'ENDED' ? '0' : input.amount,
      input.date,
      input.kind === 'ENDED' ? input.reason : null,
      suspenseReason ? 'SUSPENSE' : 'POSTED',
    ],
  );
  if (!event) return compareWithRecorded(ctx, input);
  if (!policy || suspenseReason) {
    await openWorkItem(ctx, {
      type: 'SUSPENSE',
      title: `Unmatched event for ${input.policyNumber}`,
      detail: suspenseReason ?? '',
      subject: ['premium_event', event.id],
      amount: input.kind === 'ENDED' ? '0' : input.amount,
    });
    return 'SUSPENSE';
  }
  const inForce = terms ?? (await loadTerms(ctx));
  if (input.kind === 'ENDED') {
    await tx.query(
      "UPDATE policy SET status = 'ENDED', ended_on = $2, end_reason = $3 WHERE id = $1",
      [policy.id, input.date, input.reason],
    );
    await chargeBack(
      ctx,
      { id: event.id, policyId: policy.id, date: input.date },
      input.reason,
      inForce,
    );
    await audit(ctx, {
      action: 'POLICY_ENDED',
      subject: ['policy', policy.id],
      summary: `${input.reason.toLowerCase().replace('_', ' ')} on ${formatDate(input.date)}`,
    });
  } else {
    await postEvent(ctx, event, inForce);
  }
  return 'POSTED';
};

/** TXN-11: the same ID with other contents is never paid, and someone is told. */
const compareWithRecorded = async (ctx: Ctx, input: SourceEvent): Promise<EventOutcome> => {
  const [first] = await ctx.tx.query<{ id: string; same: boolean }>(
    `SELECT id, policy_number = $2 AND kind = $3 AND amount = $4::numeric AND event_date = $5
              AND reason IS NOT DISTINCT FROM $6 AS same
     FROM premium_event WHERE source_event_id = $1`,
    [
      input.sourceEventId,
      input.policyNumber,
      input.kind,
      input.kind === 'ENDED' ? '0' : input.amount,
      input.date,
      input.kind === 'ENDED' ? input.reason : null,
    ],
  );
  if (!first || first.same) return 'ALREADY_RECORDED';
  await openWorkItem(ctx, {
    type: 'EVENT_CONFLICT',
    title: `Event ${input.sourceEventId} arrived twice with different contents`,
    detail: `The first one stands. The second said ${input.kind === 'ENDED' ? `ended, ${input.reason}` : `${input.kind.toLowerCase()} ${input.amount}`} on ${input.date} for ${input.policyNumber}. Ask the source system which is right.`,
    subject: ['premium_event', first.id],
  });
  return 'DIFFERENT';
};

export interface UnmatchedEvent {
  readonly id: string;
  readonly sourceEventId: string;
  readonly policyNumber: string;
  readonly kind: string;
  readonly amount: string;
  readonly date: IsoDate;
  readonly reason: string | null;
  readonly status: 'SUSPENSE' | 'CORRECTED' | 'DISMISSED';
  readonly resolvedBy: string | null;
  readonly resolvedAt: string | null;
  readonly resolution: string | null;
}

export const listUnmatched = (ctx: Ctx): Promise<UnmatchedEvent[]> =>
  ctx.tx.query<UnmatchedEvent>(
    `SELECT id, source_event_id AS "sourceEventId", policy_number AS "policyNumber", kind, amount::text,
            event_date AS date, reason, status, resolved_by AS "resolvedBy",
            resolved_at::text AS "resolvedAt", resolution
     FROM premium_event WHERE status <> 'POSTED' ORDER BY (status <> 'SUSPENSE'), seq DESC LIMIT 200`,
  );

export type EventRepair =
  | {
      readonly action: 'MATCH';
      readonly policyNumber: string;
      readonly amount?: string | undefined;
      readonly date?: IsoDate | undefined;
    }
  | { readonly action: 'DISMISS'; readonly reason: string };

/**
 * TXN-10: the original event never changes. A correction is a second event that points back to it,
 * so replaying the original later still finds it recorded and pays nothing.
 */
export const repairEvent = async (ctx: Ctx, id: string, repair: EventRepair): Promise<void> => {
  const { tx } = ctx;
  const [event] = await tx.query<{
    source_event_id: string;
    policy_number: string;
    kind: PremiumEventKind | 'ENDED';
    amount: string;
    event_date: IsoDate;
    reason: EndReason | null;
    status: string;
  }>('SELECT * FROM premium_event WHERE id = $1 FOR UPDATE', [id]);
  if (!event) throw notFound('That event');
  if (event.status !== 'SUSPENSE') throw conflict('This event has already been dealt with.');
  let resolution: string;
  if (repair.action === 'DISMISS') {
    resolution = `Dismissed: ${repair.reason}`;
  } else {
    const base = {
      sourceEventId: `${event.source_event_id}~corrected`,
      policyNumber: repair.policyNumber.trim(),
      date: repair.date ?? event.event_date,
    };
    const [policy] = await tx.query<{ status: string }>(
      'SELECT status FROM policy WHERE number = $1',
      [base.policyNumber],
    );
    if (!policy) throw notFound(`Policy ${base.policyNumber}`);
    if (policy.status === 'ENDED') throw conflict(`Policy ${base.policyNumber} has already ended.`);
    const outcome = await recordEvent(
      ctx,
      event.kind === 'ENDED'
        ? { ...base, kind: 'ENDED', reason: event.reason ?? 'LAPSED' }
        : { ...base, kind: event.kind, amount: repair.amount ?? event.amount },
    );
    if (outcome !== 'POSTED') throw conflict('The corrected event could not be posted.');
    await tx.query('UPDATE premium_event SET corrects_event_id = $2 WHERE source_event_id = $1', [
      base.sourceEventId,
      id,
    ]);
    resolution = `Matched to ${base.policyNumber}`;
  }
  await tx.query(
    `UPDATE premium_event SET status = $2, resolved_by = $3, resolved_at = now(), resolution = $4 WHERE id = $1`,
    [id, repair.action === 'DISMISS' ? 'DISMISSED' : 'CORRECTED', ctx.actor.name, resolution],
  );
  await closeWorkItem(ctx, 'SUSPENSE', id, resolution);
  await audit(ctx, {
    action: repair.action === 'DISMISS' ? 'EVENT_DISMISSED' : 'EVENT_MATCHED',
    subject: ['premium_event', id],
    summary: `${event.source_event_id}: ${resolution}`,
    before: { policyNumber: event.policy_number, amount: event.amount, date: event.event_date },
    after: repair,
  });
};

export interface PolicySummary {
  readonly id: string;
  readonly number: string;
  readonly product: string;
  readonly productLine: string;
  readonly state: string;
  readonly customer: string;
  readonly status: string;
  readonly endReason: string | null;
  readonly endedOn: IsoDate | null;
  readonly saleDate: IsoDate;
  readonly annualPremium: string;
  readonly sellers: { name: string; pct: string; plan: string }[];
}

export const listPolicies = (
  ctx: Ctx,
  filter: {
    readonly partyIds?: readonly string[];
    readonly search?: string;
    readonly line?: ProductLine | undefined;
    readonly limit?: number;
  },
): Promise<PolicySummary[]> =>
  ctx.tx.query<PolicySummary>(
    `SELECT y.id, y.number, d.name AS product, d.product_line AS "productLine", y.state, y.customer,
            y.status, y.end_reason AS "endReason", y.ended_on AS "endedOn", y.sale_date AS "saleDate",
            y.annual_premium::text AS "annualPremium",
            (SELECT jsonb_agg(jsonb_build_object('name', p.name, 'pct', s.premium_pct::float,
                                                 'plan', s.plan_code) ORDER BY s.premium_pct DESC)
             FROM policy_holder s JOIN party p ON p.id = s.party_id WHERE s.policy_id = y.id) AS sellers
     FROM policy y JOIN product d ON d.id = y.product_id
     WHERE ($1::uuid[] IS NULL OR EXISTS
             (SELECT 1 FROM policy_holder s WHERE s.policy_id = y.id AND s.party_id = ANY($1)))
       AND ($2 = '' OR y.number ILIKE '%' || $2 || '%' OR y.customer ILIKE '%' || $2 || '%')
       AND ($3::text IS NULL OR d.product_line = $3)
     ORDER BY y.sale_date DESC, y.number LIMIT $4`,
    [filter.partyIds ?? null, filter.search ?? '', filter.line ?? null, filter.limit ?? 300],
  );
