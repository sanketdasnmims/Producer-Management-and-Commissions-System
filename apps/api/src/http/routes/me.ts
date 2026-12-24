import { downline } from '@pmc/domain';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { clearanceMap } from '../../modules/clearance.js';
import { getLine, listAdvances, listLines } from '../../modules/commissions.js';
import type { Ctx } from '../../modules/context.js';
import { getDispute, listDisputes, raiseDispute, replyAsProducer } from '../../modules/disputes.js';
import { loadLinks } from '../../modules/hierarchy.js';
import { listPrograms, standingFor } from '../../modules/incentives.js';
import { getProducer } from '../../modules/producers.js';
import { listPayments, nextPay } from '../../modules/runs.js';
import { listExpiries } from '../../modules/sync.js';
import { listPolicies } from '../../modules/sales.js';
import { forbidden, notFound } from '../errors.js';
import { type Services, byId, routesFor } from '../route.js';

const selfOf = (ctx: Ctx): string => {
  if (!ctx.actor.partyId) throw forbidden('This sign-in is not linked to a producer.');
  return ctx.actor.partyId;
};

/** POR-6: a producer sees their own team's business, but never what anyone else is paid. */
const teamOf = async (ctx: Ctx): Promise<string[]> => [
  ...downline(await loadLinks(ctx), selfOf(ctx), 'COMPENSATION', ctx.today),
];

export const meRoutes = (app: FastifyInstance, services: Services): void => {
  const route = routesFor(app, services);

  route('GET', '/api/me/home', {
    for: 'PRODUCER',
    handle: async (ctx) => {
      const id = selfOf(ctx);
      const [party] = await ctx.tx.query<{ name: string }>('SELECT name FROM party WHERE id = $1', [
        id,
      ]);
      if (!party) throw notFound('That producer');
      const standings = [];
      for (const program of (await listPrograms(ctx)).filter((item) => !item.finalizedOn)) {
        standings.push(await standingFor(ctx, program, { id, name: party.name }));
      }
      const expiring = (await listExpiries(ctx, { partyId: id })).filter(
        (item, index, all) =>
          item.kind !== 'APPOINTMENT' &&
          all.findIndex((other) => other.kind === item.kind && other.state === item.state) ===
            index,
      );
      return {
        name: party.name,
        pay: await nextPay(ctx, id),
        clearance: await clearanceMap(ctx, id),
        standings: standings.map((standing) => ({
          ...standing,
          payout: standing.payout.toFixed(2),
        })),
        expiring,
        payments: (await listPayments(ctx, { partyId: id }))
          .slice(0, 5)
          .map(({ unusual: _, ...row }) => row),
        production: await ctx.tx.query(
          `SELECT to_char(m, 'YYYY-MM') AS month, coalesce(sum(y.annual_premium * s.credit_pct / 100), 0)::numeric(14,2)::text AS premium
           FROM generate_series(date_trunc('month', $2::date) - interval '11 months', date_trunc('month', $2::date), interval '1 month') m
           LEFT JOIN policy_seller s ON s.party_id = ANY($1)
           LEFT JOIN policy y ON y.id = s.policy_id AND date_trunc('month', y.sale_date) = m
           GROUP BY m ORDER BY m`,
          [[id, ...(await teamOf(ctx))], ctx.today],
        ),
      };
    },
  });
  route('GET', '/api/me/profile', {
    for: 'PRODUCER',
    handle: async (ctx) => {
      const { timeline: _, ...profile } = await getProducer(ctx, selfOf(ctx));
      return profile;
    },
  });
  route('GET', '/api/me/lines', {
    for: 'PRODUCER',
    handle: (ctx) => listLines(ctx, { partyId: selfOf(ctx) }),
  });
  route('GET', '/api/me/statements', {
    for: 'PRODUCER',
    handle: async (ctx) =>
      (await listPayments(ctx, { partyId: selfOf(ctx) })).map(({ unusual: _, ...row }) => row),
  });
  route('GET', '/api/me/advances', {
    for: 'PRODUCER',
    handle: (ctx) => listAdvances(ctx, selfOf(ctx)),
  });
  route('GET', '/api/me/policies', {
    for: 'PRODUCER',
    query: z.object({
      search: z.string().max(80).default(''),
      team: z.coerce.boolean().default(false),
    }),
    handle: async (ctx, { query }) => {
      if (!query.team) return listPolicies(ctx, { search: query.search, partyIds: [selfOf(ctx)] });
      // OQ-14: an agency sees what its team sold, but not to whom, and cannot find out by searching.
      const policies = await listPolicies(ctx, { partyIds: await teamOf(ctx) });
      return policies
        .filter((policy) => policy.number.toLowerCase().includes(query.search.toLowerCase()))
        .map((policy) => ({ ...policy, customer: '' }));
    },
  });
  route('GET', '/api/me/team', {
    for: 'PRODUCER',
    handle: async (ctx) => {
      const team = await teamOf(ctx);
      return ctx.tx.query(
        `SELECT p.id, p.name, u.name AS upline,
                (SELECT level FROM contract c WHERE c.party_id = p.id AND c.effective_from <= $2
                   AND (c.effective_to IS NULL OR c.effective_to >= $2) LIMIT 1) AS level,
                (SELECT count(*)::int FROM policy_seller s JOIN policy y ON y.id = s.policy_id
                 WHERE s.party_id = p.id AND y.sale_date >= date_trunc('year', $2::date)) AS "policiesThisYear",
                (SELECT coalesce(sum(y.annual_premium * s.credit_pct / 100), 0)::numeric(14,2)::text
                 FROM policy_seller s JOIN policy y ON y.id = s.policy_id
                 WHERE s.party_id = p.id AND y.sale_date >= date_trunc('year', $2::date)) AS "premiumThisYear"
         FROM party p LEFT JOIN LATERAL (
           SELECT x.name FROM hierarchy_link h JOIN party x ON x.id = h.upper_id
           WHERE h.lower_id = p.id AND h.kind = 'COMPENSATION' AND h.effective_from <= $2
             AND (h.effective_to IS NULL OR h.effective_to >= $2) LIMIT 1) u ON true
         WHERE p.id = ANY($1) ORDER BY "premiumThisYear" DESC, p.name`,
        [team, ctx.today],
      );
    },
  });

  route('GET', '/api/me/disputes', {
    for: 'PRODUCER',
    handle: (ctx) => listDisputes(ctx, selfOf(ctx)),
  });
  route('POST', '/api/me/disputes', {
    for: 'PRODUCER',
    body: z.object({ lineId: z.uuid(), question: z.string().trim().min(3).max(2000) }),
    handle: async (ctx, { body }) => {
      const partyId = selfOf(ctx);
      const line = await getLine(ctx, body.lineId);
      if (line.partyId !== partyId) throw notFound('That commission line');
      const id = await raiseDispute(ctx, { partyId, ...body });
      return getDispute(ctx, id);
    },
  });
  route('POST', '/api/me/disputes/:id/reply', {
    for: 'PRODUCER',
    params: byId,
    body: z.object({ body: z.string().trim().min(2).max(2000) }),
    handle: async (ctx, { params, body }) => {
      const dispute = await getDispute(ctx, params.id);
      if (dispute.partyId !== selfOf(ctx)) throw notFound('That question');
      await replyAsProducer(ctx, params.id, body.body);
      return getDispute(ctx, params.id);
    },
  });
};
