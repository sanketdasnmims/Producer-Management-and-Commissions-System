import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ownContract } from '../../modules/own-contract.js';
import { requestAuthority } from '../../modules/authority.js';
import { LINE_LABELS, clearanceMap } from '../../modules/clearance.js';
import { toCsv } from '../../csv.js';
import { estimateChoices, estimateSale } from '../../modules/estimate.js';
import { teamReadiness } from '../../modules/readiness.js';
import { teamOf } from '../../modules/hierarchy.js';
import { progressFor, setGoal } from '../../modules/scorecard.js';
import { sendFile } from '../files.js';
import { getLine, listAdvances, listLines } from '../../modules/commissions.js';
import type { Ctx } from '../../modules/context.js';
import {
  askPerson,
  getDispute,
  listDisputes,
  raiseDispute,
  replyAsProducer,
} from '../../modules/disputes.js';
import { openStandings } from '../../modules/incentives.js';
import { invite, listTeamInvitations } from '../../modules/onboarding.js';
import { getProducer } from '../../modules/producers.js';
import { listPayments, nextPay } from '../../modules/runs.js';
import { listExpiries } from '../../modules/expiries.js';
import { listPolicies } from '../../modules/sales.js';
import { forbidden, notFound } from '../errors.js';
import { type Services, byId, routesFor } from '../route.js';
import { estimate, goal, productLine, state } from '../schemas.js';

const selfOf = (ctx: Ctx): string => {
  if (!ctx.actor.partyId) throw forbidden('This sign-in is not linked to a producer.');
  return ctx.actor.partyId;
};

/** POR-6: a producer sees their own team's business, but never what anyone else is paid. */
const myTeam = (ctx: Ctx): Promise<string[]> => teamOf(ctx, selfOf(ctx));

/** What a new producer does first. It leaves the page once it is done, or after a month. */
const firstWeek = async (
  ctx: Ctx,
  id: string,
): Promise<{ label: string; done: boolean; to: string }[]> => {
  const [row] = await ctx.tx.query<{
    fresh: boolean;
    bank: boolean;
    tax: boolean;
    phone: boolean;
    sold: boolean;
  }>(
    `SELECT EXISTS (SELECT 1 FROM onboarding_case WHERE party_id = p.id AND status = 'APPROVED' AND decided_at > now() - interval '30 days') AS fresh,
            p.bank_last4 IS NOT NULL AS bank, coalesce(p.phone, '') <> '' AS phone,
            EXISTS (SELECT 1 FROM document WHERE party_id = p.id AND kind = 'W9' AND status = 'ACCEPTED') AS tax,
            EXISTS (SELECT 1 FROM policy_seller WHERE party_id = p.id) AS sold
     FROM party p WHERE p.id = $1`,
    [id],
  );
  if (!row?.fresh) return [];
  const items = [
    { label: 'Check your contact details', done: row.phone, to: '/details' },
    { label: 'Add your bank account, so we can pay you', done: row.bank, to: '/details' },
    { label: 'We check your W-9', done: row.tax, to: '/documents' },
    { label: 'See where you can sell', done: row.sold, to: '/credentials' },
    { label: 'Make your first sale', done: row.sold, to: '/business' },
  ];
  return items.every((item) => item.done) ? [] : items;
};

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
        standings: await openStandings(ctx, { id, name: party.name }),
        expiring,
        checklist: await firstWeek(ctx, id),
        payments: (await listPayments(ctx, { partyId: id }))
          .slice(0, 5)
          .map(({ unusual: _, ...row }) => row),
        production: await ctx.tx.query(
          `SELECT to_char(m, 'YYYY-MM') AS month, coalesce(sum(y.annual_premium * s.credit_pct / 100), 0)::numeric(14,2)::text AS premium
           FROM generate_series(date_trunc('month', $2::date) - interval '11 months', date_trunc('month', $2::date), interval '1 month') m
           LEFT JOIN policy_seller s ON s.party_id = ANY($1)
           LEFT JOIN policy y ON y.id = s.policy_id AND date_trunc('month', y.sale_date) = m
           GROUP BY m ORDER BY m`,
          [[id, ...(await myTeam(ctx))], ctx.today],
        ),
      };
    },
  });
  route('GET', '/api/me/progress', {
    for: 'PRODUCER',
    handle: (ctx) => progressFor(ctx, selfOf(ctx)),
  });
  route('PUT', '/api/me/goals', {
    for: 'PRODUCER',
    body: goal,
    handle: (ctx, { body }) => setGoal(ctx, selfOf(ctx), body),
  });
  route('GET', '/api/me/estimate', {
    for: 'PRODUCER',
    handle: (ctx) => estimateChoices(ctx, selfOf(ctx)),
  });
  route('POST', '/api/me/estimate', {
    for: 'PRODUCER',
    body: estimate,
    handle: (ctx, { body }) => estimateSale(ctx, selfOf(ctx), body),
  });
  route('GET', '/api/me/team/readiness', {
    for: 'PRODUCER',
    handle: (ctx) => teamReadiness(ctx, selfOf(ctx)),
  });
  route('GET', '/api/me/team/readiness/file', {
    for: 'PRODUCER',
    handle: async (ctx, _input, reply) =>
      sendFile(reply, {
        name: `team-ready-to-sell-${ctx.today}.csv`,
        mediaType: 'text/csv',
        body: toCsv(
          [
            { key: 'name', label: 'Producer' },
            { key: 'npn', label: 'NPN' },
            { key: 'state', label: 'State' },
            { key: 'line', label: 'Line' },
            { key: 'ready', label: 'Ready to sell' },
            { key: 'missing', label: 'Still needed' },
          ],
          (await teamReadiness(ctx, selfOf(ctx))).map((row) => ({
            ...row,
            line: LINE_LABELS[row.line],
            ready: row.ready ? 'Yes' : 'No',
            missing: row.missing.join(' '),
          })),
        ),
      }),
  });
  route('GET', '/api/me/profile', {
    for: 'PRODUCER',
    handle: async (ctx) => {
      const { timeline: _, endedReason: _why, ...profile } = await getProducer(ctx, selfOf(ctx));
      return profile;
    },
  });
  route('GET', '/api/me/contract', {
    for: 'PRODUCER',
    handle: (ctx) => ownContract(ctx, selfOf(ctx)),
  });
  route('POST', '/api/me/authority', {
    for: 'PRODUCER',
    body: z.object({ state, productLine }),
    handle: (ctx, { body }) => requestAuthority(ctx, selfOf(ctx), body),
  });
  route('GET', '/api/me/invitations', {
    for: 'PRODUCER',
    handle: (ctx) => listTeamInvitations(ctx, selfOf(ctx)),
  });
  route('POST', '/api/me/invitations', {
    for: 'PRODUCER',
    body: z.object({
      email: z.email('Enter a full email address.'),
      name: z.string().trim().max(120).default(''),
    }),
    handle: async (ctx, { body }) => {
      const id = selfOf(ctx);
      const [party] = await ctx.tx.query<{ kind: string; status: string }>(
        'SELECT kind, status FROM party WHERE id = $1',
        [id],
      );
      if (party?.kind !== 'BUSINESS' || party.status !== 'ACTIVE')
        throw forbidden('Only an active agency can invite producers.');
      return invite(ctx, services.ports, { ...body, terms: { uplineId: id }, agencyId: id });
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
      const policies = await listPolicies(ctx, { partyIds: await myTeam(ctx) });
      return policies
        .filter((policy) => policy.number.toLowerCase().includes(query.search.toLowerCase()))
        .map((policy) => ({ ...policy, customer: '' }));
    },
  });
  route('GET', '/api/me/team', {
    for: 'PRODUCER',
    handle: async (ctx) => {
      const team = await myTeam(ctx);
      return ctx.tx.query(
        `SELECT p.id, p.name, u.name AS upline,
                (SELECT level FROM contract c WHERE c.party_id = p.id AND c.effective_from <= $2
                   AND (c.effective_to IS NULL OR c.effective_to >= $2) LIMIT 1) AS level,
                sold.policies AS "policiesThisYear", sold.premium::text AS "premiumThisYear"
         FROM party p LEFT JOIN LATERAL (
           SELECT count(*)::int AS policies, coalesce(sum(y.annual_premium * s.credit_pct / 100), 0)::numeric(14,2) AS premium
           FROM policy_seller s JOIN policy y ON y.id = s.policy_id
           WHERE s.party_id = p.id AND y.sale_date >= date_trunc('year', $2::date)) sold ON true
         LEFT JOIN LATERAL (
           SELECT x.name FROM hierarchy_link h JOIN party x ON x.id = h.upper_id
           WHERE h.lower_id = p.id AND h.kind = 'COMPENSATION' AND h.effective_from <= $2
             AND (h.effective_to IS NULL OR h.effective_to >= $2) LIMIT 1) u ON true
         WHERE p.id = ANY($1) ORDER BY sold.premium DESC, p.name`,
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
  route('POST', '/api/me/questions', {
    for: 'PRODUCER',
    body: z.object({ question: z.string().trim().min(5, 'Write your question.').max(1000) }),
    handle: async (ctx, { body }) => ({
      id: await askPerson(ctx, { partyId: selfOf(ctx), question: body.question }),
    }),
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
