import {
  type CalculatedLine,
  type PremiumEventKind,
  addMonths,
  calculateEvent,
  dec,
  money,
  splitTotalsWhole,
  sum,
} from '@pmc/domain';
import { invalid, notFound } from '../http/errors.js';
import { eligibilityFor } from './clearance.js';
import { applyChange, changeSchema, projectTerms } from './changes.js';
import { rehearse } from './configuration.js';
import type { Ctx } from './context.js';
import { type Terms, loadTerms } from './terms.js';

export interface WhatIf {
  readonly productCode: string;
  readonly state: string;
  readonly premium: string;
  readonly policyYear: number;
  readonly employees: string;
  readonly insuredAge?: number | null | undefined;
  readonly faceAmount?: string | undefined;
  readonly sellers: readonly {
    readonly partyId: string;
    readonly planCode: string;
    readonly pct: string;
  }[];
}

export interface WhatIfLine extends Omit<CalculatedLine, 'rateRowId' | 'sellerId'> {
  readonly partyName: string;
}

export interface WhatIfResult {
  readonly now: { readonly lines: WhatIfLine[]; readonly total: string };
  /** The same sale with the changes that are not live yet, or null when there are none. */
  readonly withChanges: { readonly lines: WhatIfLine[]; readonly total: string } | null;
  readonly notes: string[];
}

const EVENTS: Record<string, PremiumEventKind> = {
  WRITTEN: 'ISSUED',
  COLLECTED: 'COLLECTED',
  LIVES: 'ENROLLMENT',
  ACCOUNT_VALUE: 'ACCOUNT_VALUE',
};

/** Pays an imaginary sale with the real calculator. Nothing is saved (RAT-7). */
export const tryPlan = async (
  ctx: Ctx,
  input: WhatIf,
  changeSetId: string | null,
): Promise<WhatIfResult> => {
  if (!splitTotalsWhole(input.sellers.map((seller) => seller.pct))) {
    throw invalid('The shares must total exactly 100%.');
  }
  const terms = await loadTerms(ctx);
  const product = [...terms.products.values()].find((item) => item.code === input.productCode);
  if (!product) throw notFound('That product');
  const notes: string[] = [];
  const names = new Map(
    (await ctx.tx.query<{ id: string; name: string }>('SELECT id, name FROM party')).map((row) => [
      row.id,
      row.name,
    ]),
  );
  for (const seller of input.sellers) {
    const { requirements } = await eligibilityFor(ctx, seller.partyId, {
      productLine: product.productLine,
      lineOfAuthority: product.lineOfAuthority,
      state: input.state,
      date: ctx.today,
    });
    const missing = requirements.filter((rule) => !rule.met).map((rule) => rule.reason);
    if (missing.length > 0) {
      notes.push(`${names.get(seller.partyId) ?? ''} could not be paid yet. ${missing.join(' ')}`);
    }
  }
  const run = (using: Terms): { lines: WhatIfLine[]; total: string } => {
    const lines: CalculatedLine[] = [];
    // Sellers on one sale can be paid on different things, so each kind of event is played once.
    const kinds = new Set(
      input.sellers.map((seller) => {
        const plan = using.plans.find((item) => item.code === seller.planCode);
        if (!plan) throw notFound(`Plan ${seller.planCode}`);
        return EVENTS[plan.basis] ?? 'COLLECTED';
      }),
    );
    for (const kind of kinds) {
      lines.push(
        ...calculateEvent({
          event: {
            kind,
            amount: kind === 'ENROLLMENT' ? input.employees : input.premium,
            date: addMonths(ctx.today, (input.policyYear - 1) * 12),
          },
          policy: {
            productCode: product.code,
            productLine: product.productLine,
            state: input.state,
            saleDate: ctx.today,
            effectiveOn: ctx.today,
            monthlyPremium: money(dec(input.premium).dividedBy(12)),
            targetPremium: null,
            insuredAge: input.insuredAge ?? null,
            faceAmount: input.faceAmount || null,
          },
          sellers: input.sellers.map((seller) => ({
            partyId: seller.partyId,
            planCode: seller.planCode,
            premiumPct: seller.pct,
            ineligibleBecause: [],
            yearToDatePremium: '0',
          })),
          plans: using.plans,
          rates: using.rates,
          contracts: using.contracts,
          links: using.links,
          limitPct: using.limits.get(`${product.productLine}:${input.state}`) ?? null,
        }).filter((line) => line.kind !== 'ADVANCE'),
      );
    }
    return {
      lines: lines.map(({ rateRowId: _rate, sellerId: _seller, ...line }) => ({
        ...line,
        partyName: names.get(line.partyId) ?? '',
      })),
      total: money(sum(lines.map((line) => line.amount))),
    };
  };
  const now = run(terms);
  if (!changeSetId) return { now, withChanges: null, notes };
  const [set] = await ctx.tx.query<{ changes: unknown[] }>(
    "SELECT changes FROM change_set WHERE id = $1 AND status IN ('DRAFT', 'TESTED')",
    [changeSetId],
  );
  if (!set || set.changes.length === 0) return { now, withChanges: null, notes };
  const changes = set.changes.map((change) => changeSchema.parse(change));
  const after = await rehearse(ctx, async () => {
    for (const change of changes) await applyChange(ctx, change);
    return changes.reduce(projectTerms, await loadTerms(ctx));
  });
  return { now, withChanges: run(after), notes };
};
