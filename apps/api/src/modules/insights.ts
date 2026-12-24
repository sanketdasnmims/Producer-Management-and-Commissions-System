import type { ProductLine } from '@pmc/domain';
import type { Ctx } from './context.js';

export interface Insights {
  readonly paidByMonth: { readonly month: string; readonly paid: string }[];
  readonly premiumByLine: { readonly line: ProductLine; readonly premium: string }[];
  readonly topProducers: {
    readonly id: string;
    readonly name: string;
    readonly premium: string;
    readonly earned: string;
  }[];
  readonly totals: {
    readonly advancesOwed: string;
    readonly held: string;
    readonly unpaid: string;
    readonly activeProducers: number;
  };
}

/** Figures for managers. Each comes straight from posted records. */
export const insights = async (ctx: Ctx): Promise<Insights> => {
  const { tx, today } = ctx;
  const [totals] = await tx.query<Insights['totals']>(
    `SELECT
       (SELECT coalesce(sum(advanced - repaid - recovered - written_off), 0)::text FROM advance_account) AS "advancesOwed",
       (SELECT coalesce(sum(amount), 0)::text FROM commission_line WHERE status = 'HELD') AS held,
       (SELECT coalesce(sum(amount), 0)::text FROM commission_line WHERE status = 'READY' AND run_id IS NULL) AS unpaid,
       (SELECT count(*)::int FROM party WHERE status = 'ACTIVE') AS "activeProducers"`,
  );
  return {
    totals: totals ?? { advancesOwed: '0', held: '0', unpaid: '0', activeProducers: 0 },
    paidByMonth: await tx.query(
      `SELECT to_char(r.period_end, 'YYYY-MM') AS month, sum(p.paid)::text AS paid
       FROM commission_run r JOIN payment p ON p.run_id = r.id
       WHERE r.status = 'PAID' AND r.period_end > ($1::date - interval '13 months')
       GROUP BY 1 ORDER BY 1`,
      [today],
    ),
    premiumByLine: await tx.query(
      `SELECT d.product_line AS line, sum(y.annual_premium)::text AS premium
       FROM policy y JOIN product d ON d.id = y.product_id WHERE y.status = 'IN_FORCE'
       GROUP BY 1 ORDER BY sum(y.annual_premium) DESC`,
    ),
    topProducers: await tx.query(
      `SELECT p.id, p.name, sum(y.annual_premium * s.credit_pct / 100)::numeric(14,2)::text AS premium,
              (SELECT coalesce(sum(l.amount), 0)::text FROM commission_line l
               WHERE l.party_id = p.id AND l.status = 'READY'
                 AND l.earned_on >= date_trunc('year', $1::date)) AS earned
       FROM party p JOIN policy_seller s ON s.party_id = p.id JOIN policy y ON y.id = s.policy_id
       WHERE y.sale_date >= date_trunc('year', $1::date)
       GROUP BY p.id, p.name ORDER BY sum(y.annual_premium * s.credit_pct / 100) DESC LIMIT 8`,
      [today],
    ),
  };
};
