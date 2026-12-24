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
  readonly advanceMonths: number | null;
  /** The company that issues it. Null while the carrier is one company. */
  readonly entityId: string | null;
}

/** Everything the calculator needs besides the event itself. A preview swaps in changed rates. */
export interface Terms {
  readonly plans: readonly CommissionPlan[];
  readonly rates: readonly RateRow[];
  readonly contracts: readonly (ContractFact & {
    readonly advanceCap?: string | null;
    readonly advanceCapMonths?: number;
  })[];
  readonly links: readonly HierarchyLink[];
  readonly products: ReadonlyMap<string, ProductTerms>;
  /** Keyed by product line and state. */
  readonly limits: ReadonlyMap<string, string>;
  /** The most one plan pays a producer early in 12 months. */
  readonly advanceCaps: ReadonlyMap<string, string>;
  /** The last day someone with an ended contract earns on renewals. */
  readonly renewalsEnd: ReadonlyMap<string, string>;
  /** Ended contracts where only part of later commission is kept. */
  readonly vested: ReadonlyMap<string, { readonly endedOn: string; readonly pct: number }>;
}

export const loadPlans = (ctx: Ctx): Promise<CommissionPlan[]> =>
  ctx.tx.query<CommissionPlan>(
    `SELECT code, name, method, basis, bands, excess_rate_pct AS "excessRatePct",
            renewal_hierarchy AS "renewalHierarchy" FROM commission_plan ORDER BY code`,
  );

export const loadRates = (ctx: Ctx): Promise<RateRow[]> =>
  ctx.tx.query<RateRow>(
    `SELECT id, plan_code AS "planCode", product_code AS "productCode", state, level,
            year_from AS "yearFrom", year_to AS "yearTo", age_from AS "ageFrom", age_to AS "ageTo",
            amount_from::text AS "amountFrom", amount_to::text AS "amountTo", value::text AS value,
            effective_from AS "effectiveFrom", effective_to AS "effectiveTo"
     FROM commission_rate ORDER BY plan_code, level, year_from, state NULLS FIRST, product_code NULLS FIRST,
       age_from NULLS FIRST, amount_from NULLS FIRST, effective_from`,
  );

export const loadTerms = async (ctx: Ctx): Promise<Terms> => {
  const { tx } = ctx;
  const products = await tx.query<ProductTerms>(
    `SELECT id, code, name, product_line AS "productLine", line_of_authority AS "lineOfAuthority",
            chargeback_rule AS "chargebackRule", advance_months AS "advanceMonths", entity_id AS "entityId" FROM product`,
  );
  const limits = await tx.query<{ key: string; limit: string }>(
    `SELECT product_line || ':' || state AS key, limit_pct::text AS "limit" FROM compensation_limit`,
  );
  return {
    plans: await loadPlans(ctx),
    rates: await loadRates(ctx),
    advanceCaps: new Map(
      (
        await tx.query<{ code: string; cap: string }>(
          'SELECT code, advance_cap::text AS cap FROM commission_plan WHERE advance_cap IS NOT NULL',
        )
      ).map((row) => [row.code, row.cap]),
    ),
    renewalsEnd: new Map(
      (
        await tx.query<{ id: string; day: string }>(
          'SELECT id, renewals_end_on AS day FROM party WHERE renewals_end_on IS NOT NULL',
        )
      ).map((row) => [row.id, row.day]),
    ),
    vested: new Map(
      (
        await tx.query<{ id: string; endedOn: string; pct: number }>(
          'SELECT id, ended_on AS "endedOn", vested_pct::float AS pct FROM party WHERE ended_on IS NOT NULL AND vested_pct < 100',
        )
      ).map(({ id, ...row }) => [id, row]),
    ),
    contracts: await tx.query<Terms['contracts'][number]>(
      `SELECT party_id AS "partyId", level, advance_months AS "advanceMonths",
              advance_cap::text AS "advanceCap", advance_cap_months AS "advanceCapMonths",
              effective_from AS "effectiveFrom", effective_to AS "effectiveTo",
              coalesce((SELECT name FROM level WHERE code = contract.level), contract.level) AS "levelName" FROM contract`,
    ),
    links: await loadLinks(ctx),
    products: new Map(products.map((product) => [product.id, product])),
    limits: new Map(limits.map((row) => [row.key, row.limit])),
  };
};
