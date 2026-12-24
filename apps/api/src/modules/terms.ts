import type {
  ChargebackRule,
  CommissionPlan,
  ContractFact,
  HierarchyLink,
  ProductLine,
  RateRow,
} from '@pmc/domain';
import type { Ctx } from './context.js';
import { loadLinks } from './hierarchy.js';

export interface ProductTerms {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly productLine: ProductLine;
  readonly lineOfAuthority: string;
  readonly chargebackRule: ChargebackRule;
}

/** Everything the calculator needs besides the event itself. A preview swaps in changed rates. */
export interface Terms {
  readonly plans: readonly CommissionPlan[];
  readonly rates: readonly RateRow[];
  readonly contracts: readonly ContractFact[];
  readonly links: readonly HierarchyLink[];
  readonly products: ReadonlyMap<string, ProductTerms>;
  /** Keyed by product line and state. */
  readonly limits: ReadonlyMap<string, string>;
}

export const loadPlans = (ctx: Ctx): Promise<CommissionPlan[]> =>
  ctx.tx.query<CommissionPlan>(
    `SELECT code, name, method, basis, bands, excess_rate_pct AS "excessRatePct",
            renewal_hierarchy AS "renewalHierarchy" FROM commission_plan ORDER BY code`,
  );

export const loadRates = (ctx: Ctx): Promise<RateRow[]> =>
  ctx.tx.query<RateRow>(
    `SELECT id, plan_code AS "planCode", product_code AS "productCode", state, level,
            year_from AS "yearFrom", year_to AS "yearTo", value::text AS value,
            effective_from AS "effectiveFrom", effective_to AS "effectiveTo"
     FROM commission_rate ORDER BY plan_code, level, year_from, state NULLS FIRST, effective_from`,
  );

export const loadTerms = async (ctx: Ctx): Promise<Terms> => {
  const { tx } = ctx;
  const products = await tx.query<ProductTerms>(
    `SELECT id, code, name, product_line AS "productLine", line_of_authority AS "lineOfAuthority",
            chargeback_rule AS "chargebackRule" FROM product`,
  );
  const limits = await tx.query<{ key: string; limit: string }>(
    `SELECT product_line || ':' || state AS key, limit_pct::text AS "limit" FROM compensation_limit`,
  );
  return {
    plans: await loadPlans(ctx),
    rates: await loadRates(ctx),
    contracts: await tx.query<ContractFact>(
      `SELECT party_id AS "partyId", level, advance_months AS "advanceMonths",
              effective_from AS "effectiveFrom", effective_to AS "effectiveTo" FROM contract`,
    ),
    links: await loadLinks(ctx),
    products: new Map(products.map((product) => [product.id, product])),
    limits: new Map(limits.map((row) => [row.key, row.limit])),
  };
};
