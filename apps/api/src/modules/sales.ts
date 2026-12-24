import { type EndReason, type IsoDate, type PremiumEventKind, splitTotalsWhole } from '@pmc/domain';
import { conflict, invalid, notFound } from '../http/errors.js';
import type { Ports } from '../ports/registry.js';
import { requestAppointment } from './appointments.js';
import { eligibilityFor } from './clearance.js';
import { type EventRow, chargeBack, postEvent } from './commissions.js';
import { type Ctx, audit } from './context.js';
import { type Terms, loadTerms } from './terms.js';
import { openWorkItem } from './work-items.js';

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
                         term_ends_on, annual_premium, monthly_premium, target_premium)
     VALUES ($1, $2, $3, $4, 'IN_FORCE', $5, $6, $7, $8, $9, $10)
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
    ],
  );
  if (!policy) throw conflict(`Policy ${input.number} is already recorded.`);

  for (const seller of sellers) {
    const { requirements } = await eligibilityFor(ctx, seller.partyId, {
      productLine: product.productLine,
      lineOfAuthority: product.lineOfAuthority,
      state: input.state,
      date: input.saleDate,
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
    });
  }
  await audit(ctx, {
    action: 'POLICY_RECORDED',
    subject: ['policy', policy.id],
    summary: `${input.number}, ${product.name}, ${input.state}`,
  });
  return policy.id;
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

export type EventOutcome = 'POSTED' | 'ALREADY_RECORDED' | 'SUSPENSE';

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
  if (!event) return 'ALREADY_RECORDED';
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
      summary: `${input.reason.toLowerCase().replace('_', ' ')} on ${input.date}`,
    });
  } else {
    await postEvent(ctx, event, inForce);
  }
  return 'POSTED';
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
  readonly saleDate: IsoDate;
  readonly annualPremium: string;
  readonly sellers: { name: string; pct: string; plan: string }[];
}

export const listPolicies = (
  ctx: Ctx,
  filter: { readonly partyIds?: readonly string[]; readonly search?: string },
): Promise<PolicySummary[]> =>
  ctx.tx.query<PolicySummary>(
    `SELECT y.id, y.number, d.name AS product, d.product_line AS "productLine", y.state, y.customer,
            y.status, y.end_reason AS "endReason", y.sale_date AS "saleDate",
            y.annual_premium::text AS "annualPremium",
            (SELECT jsonb_agg(jsonb_build_object('name', p.name, 'pct', s.premium_pct::float,
                                                 'plan', s.plan_code) ORDER BY s.premium_pct DESC)
             FROM policy_seller s JOIN party p ON p.id = s.party_id WHERE s.policy_id = y.id) AS sellers
     FROM policy y JOIN product d ON d.id = y.product_id
     WHERE ($1::uuid[] IS NULL OR EXISTS
             (SELECT 1 FROM policy_seller s WHERE s.policy_id = y.id AND s.party_id = ANY($1)))
       AND ($2 = '' OR y.number ILIKE '%' || $2 || '%' OR y.customer ILIKE '%' || $2 || '%')
     ORDER BY y.sale_date DESC, y.number LIMIT 300`,
    [filter.partyIds ?? null, filter.search ?? ''],
  );
