import { type ProductLine, dec } from '@pmc/domain';
import { z } from 'zod';
import { invalid, notFound } from '../http/errors.js';
import { LINE_LABELS, clearanceMap } from '../modules/clearance.js';
import { listAdvances, listLines } from '../modules/commissions.js';
import type { Ctx } from '../modules/context.js';
import { getDispute, listDisputes } from '../modules/disputes.js';
import { estimateChoices, estimateSale } from '../modules/estimate.js';
import { evidenceFor } from '../modules/evidence.js';
import { listExpiries } from '../modules/expiries.js';
import { teamOf } from '../modules/hierarchy.js';
import { openStandings } from '../modules/incentives.js';
import { levelNames } from '../modules/levels.js';
import { listCases } from '../modules/onboarding.js';
import { ownContract } from '../modules/own-contract.js';
import { PARAMETERS, loadParameters } from '../modules/parameters.js';
import { educationFor } from '../modules/people.js';
import { listPriorities } from '../modules/priorities.js';
import { getProducer } from '../modules/producers.js';
import { getPolicy, listDebts, listHeld } from '../modules/records.js';
import { buildReport, layoutSchema, reportChoices } from '../modules/report-builder.js';
import { listPayments, listRuns, nextPay } from '../modules/runs.js';
import { listPolicies, listUnmatched } from '../modules/sales.js';
import { teamReadiness } from '../modules/readiness.js';
import { loadPlans, loadRates } from '../modules/terms.js';

/** A place in the app that a person can open to check what was said. */
export interface Place {
  readonly label: string;
  readonly path: string;
}
export interface Found {
  readonly records: unknown;
  readonly place?: Place;
}
/** One thing Claude may read. Every one only reads, as the person who is asking. */
export interface LookupPlan {
  readonly name: string;
  readonly about: string;
  readonly schema: z.ZodType;
  readonly find: (ctx: Ctx, input: never) => Promise<Found>;
}

const day = z.iso.date();
const line = z.enum(['PC', 'LIFE', 'ANNUITY', 'GROUP']);
const state = z.string().regex(/^[A-Z]{2}$/, 'Use two letters, such as TX.');
const MOST = 60;

const lookup = <S extends z.ZodType>(
  name: string,
  about: string,
  schema: S,
  find: (ctx: Ctx, input: z.output<S>) => Promise<Found>,
): LookupPlan => ({ name, about, schema, find: find as LookupPlan['find'] });

/** Says how many there are, so nobody counts a list that was cut short. */
const list = <T>(rows: readonly T[], most = MOST) => ({
  total: rows.length,
  ...(rows.length > most ? { shown: most } : {}),
  rows: rows.slice(0, most),
});
const total = (rows: readonly { readonly amount: string }[]): string =>
  rows.reduce((sum, row) => sum.plus(row.amount), dec(0)).toFixed(2);

const self = (ctx: Ctx): string => {
  if (!ctx.actor.partyId) throw invalid('This sign-in is not linked to a producer.');
  return ctx.actor.partyId;
};

/** Finds one producer by name. More than one match is asked about, never guessed. */
const partyNamed = async (ctx: Ctx, name: string): Promise<{ id: string; name: string }> => {
  const like = `%${name.trim().replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
  const found = await ctx.tx.query<{ id: string; name: string }>(
    'SELECT id, name FROM party WHERE name ILIKE $1 OR npn = $2 ORDER BY name LIMIT 8',
    [like, name.trim()],
  );
  const exact = found.filter((row) => row.name.toLowerCase() === name.trim().toLowerCase());
  const [only, ...more] = exact.length > 0 ? exact : found;
  if (!only) throw notFound(`A producer called "${name}"`);
  if (more.length > 0)
    throw invalid(`Several match "${name}": ${found.map((row) => row.name).join(', ')}.`);
  return only;
};
const policyNumbered = async (ctx: Ctx, number: string): Promise<string> => {
  const [row] = await ctx.tx.query<{ id: string }>(
    'SELECT id FROM policy WHERE upper(number) = upper($1)',
    [number.trim()],
  );
  if (!row) throw notFound(`Policy ${number}`);
  return row.id;
};

const payments = async (ctx: Ctx, id: string, from?: string, to?: string) => {
  const rows = (await listPayments(ctx, { partyId: id })).filter(
    (row) => (!from || row.periodEnd >= from) && (!to || row.periodEnd <= to),
  );
  return {
    sumPaid: total(rows.map((row) => ({ amount: row.paid }))),
    ...list(
      rows.map((row) => ({
        periodEnd: row.periodEnd,
        paid: row.paid,
        activity: row.activity,
        carriedIn: row.openingBalance,
        carriedOut: row.closingBalance,
        withheldForTax: row.withheld,
        held: row.holdReason,
        byKind: row.breakdown,
      })),
    ),
  };
};

const lineFilter = z.object({
  policy: z.string().max(40).optional().describe('One policy number. Then each step is included.'),
  from: day.optional().describe('Earned on or after'),
  to: day.optional().describe('Earned on or before'),
  heldOnly: z.boolean().default(false),
});
const commissionLines = async (
  ctx: Ctx,
  partyId: string | undefined,
  input: z.output<typeof lineFilter>,
) => {
  const policyId = input.policy ? await policyNumbered(ctx, input.policy) : undefined;
  const rows = (
    await listLines(ctx, { partyId, policyId, held: input.heldOnly, limit: 2000 })
  ).filter(
    (row) => (!input.from || row.earnedOn >= input.from) && (!input.to || row.earnedOn <= input.to),
  );
  return {
    sum: total(rows),
    ...list(
      rows.map((row) => ({
        policy: row.policyNumber,
        producer: row.partyName,
        product: row.product,
        kind: row.kind,
        status: row.status,
        amount: row.amount,
        ratePct: dec(row.rate).times(100).toString(),
        earnedOn: row.earnedOn,
        heldBecause: row.holdReason,
        ...(input.policy ? { steps: row.trace } : {}),
      })),
    ),
  };
};

const policyFilter = z.object({
  search: z.string().max(60).default('').describe('Part of a policy number'),
  line: line.optional(),
  state: state.optional(),
  status: z.enum(['PENDING', 'IN_FORCE', 'ENDED']).optional(),
  soldFrom: day.optional(),
  soldTo: day.optional(),
  endedFrom: day.optional(),
  endedTo: day.optional(),
});
const policies = async (
  ctx: Ctx,
  partyIds: readonly string[] | undefined,
  input: z.output<typeof policyFilter>,
) => {
  const rows = (
    await listPolicies(ctx, {
      ...(partyIds ? { partyIds } : {}),
      line: input.line,
      limit: 5000,
    })
  ).filter(
    (row) =>
      row.number.toLowerCase().includes(input.search.toLowerCase()) &&
      (!input.state || row.state === input.state) &&
      (!input.status || row.status === input.status) &&
      (!input.soldFrom || row.saleDate >= input.soldFrom) &&
      (!input.soldTo || row.saleDate <= input.soldTo) &&
      (!input.endedFrom || (row.endedOn ?? '') >= input.endedFrom) &&
      (!input.endedTo || (row.endedOn !== null && row.endedOn <= input.endedTo)),
  );
  return {
    sumYearlyPremium: total(rows.map((row) => ({ amount: row.annualPremium }))),
    ...list(
      rows.map((row) => ({
        number: row.number,
        product: row.product,
        line: LINE_LABELS[row.productLine as ProductLine],
        state: row.state,
        status: row.status,
        soldOn: row.saleDate,
        endedOn: row.endedOn,
        endedBecause: row.endReason,
        yearlyPremium: row.annualPremium,
        sellers: row.sellers.map(({ name, pct }) => ({ name, sharePct: pct })),
      })),
    ),
  };
};

const REPORT_ABOUT = `Adds up any number of records. Best for totals, rankings, averages and comparisons: ask once for each period.
Columns by source: ${reportChoices()
  .map(
    (source) =>
      `${source.key} (${source.label}): ${[...source.dimensions, ...source.measures].map((item) => `${item.key} = ${item.label}`).join(', ')}`,
  )
  .join('. ')}`;
const reportFilter = layoutSchema.pick({ source: true, columns: true, sort: true }).extend({
  descending: z.boolean().default(true),
  from: day,
  to: day,
  line: line.nullable().default(null),
  state: state.nullable().default(null),
});
const report = async (
  ctx: Ctx,
  input: z.output<typeof reportFilter>,
  whose: { readonly partyId: string | null; readonly team: boolean },
) => {
  const built = await buildReport(
    ctx,
    { ...input, chart: 'NONE' },
    { from: input.from, to: input.to, line: input.line, state: input.state, level: null, ...whose },
  );
  return {
    from: built.usesDates ? input.from : null,
    to: built.usesDates ? input.to : null,
    columns: built.columns.map(({ key, label }) => ({ key, label })),
    totals: built.total,
    ...list(built.rows),
  };
};

const advances = async (ctx: Ctx, id: string | null) => {
  const rows = await listAdvances(ctx, id);
  return {
    sumOwed: total(rows.map((row) => ({ amount: row.balance }))),
    ...list(
      rows.map((row) => ({
        producer: row.partyName,
        policy: row.policyNumber,
        policyStatus: row.policyStatus,
        paidEarlyOn: row.openedOn,
        paidEarly: row.advanced,
        repaid: row.repaid,
        recovered: row.recovered,
        owed: row.balance,
        takenFromOtherPayPct: row.recoveryPct,
        onlyOtherPayCanRepay: row.fromOtherPay,
        pausedUntil: row.pausedUntil,
      })),
    ),
  };
};

const clearance = async (ctx: Ctx, id: string) =>
  list(
    (await clearanceMap(ctx, id)).map((cell) => ({
      state: cell.state,
      line: LINE_LABELS[cell.productLine],
      cleared: cell.cleared,
      missing: cell.requirements.filter((rule) => !rule.met).map((rule) => rule.reason),
    })),
    200,
  );

const expiring = async (ctx: Ctx, partyId: string | undefined, days: number) =>
  list(
    (await listExpiries(ctx, { ...(partyId ? { partyId } : {}), days })).map((row) => ({
      producer: row.partyName,
      what: row.kind,
      state: row.state,
      covers: row.kind === 'DOCUMENT' ? '' : row.detail,
      endsOn: row.expiresOn,
    })),
  );

const bonus = async (ctx: Ctx, party: { readonly id: string; readonly name: string }) =>
  (await openStandings(ctx, party)).map((standing) => ({
    program: standing.program.name,
    from: standing.program.periodStart,
    to: standing.program.periodEnd,
    paid: standing.program.paySchedule,
    levels: standing.program.levels,
    levelNow: standing.level,
    payoutNow: standing.payout,
    next: standing.next,
  }));

const SALE = z.object({
  product: z.string().max(80).describe('The product’s name'),
  state,
  yearlyPremium: z.string().regex(/^\d{1,9}(\.\d{1,2})?$/),
  employees: z
    .string()
    .regex(/^\d{1,6}$/)
    .default('0')
    .describe('For group products'),
});
const estimate = async (ctx: Ctx, id: string, input: z.output<typeof SALE>) => {
  const { products } = await estimateChoices(ctx, id);
  const product = products.find(
    (item) => item.name.toLowerCase() === input.product.trim().toLowerCase(),
  );
  if (!product)
    throw invalid(`Choose one of these products: ${products.map((item) => item.name).join(', ')}.`);
  return {
    note: 'An estimate, not a promise.',
    ...(await estimateSale(ctx, id, {
      productCode: product.code,
      state: input.state,
      premium: input.yearlyPremium,
      employees: input.employees,
    })),
  };
};

const none = z.object({});
const period = z.object({ from: day.optional(), to: day.optional() });

const PORTAL_PAGES = [
  [
    '/pay',
    'Pay',
    'Payments, statements as PDF or spreadsheet, commission lines, and asking about one',
  ],
  ['/business', 'Business', 'Every policy sold'],
  ['/credentials', 'Where you can sell', 'Licenses, appointments, training, asking for a state'],
  ['/contract', 'My contract', 'Terms, rates and the signed contract'],
  ['/earnings', 'What will I earn?', 'A calculator for a sale that has not happened'],
  ['/documents', 'Documents', 'Adding a W-9, E&O certificate or other file'],
  ['/details', 'My details', 'Address, phone, email and where pay goes'],
  ['/questions', 'Questions', 'Questions asked of the carrier, with the answers'],
  ['/team', 'My team', 'For agencies: people, readiness and invitations'],
] as const;

/** POR-6: only their own records. There is no way to name anyone else. */
const FOR_PRODUCERS: readonly LookupPlan[] = [
  lookup(
    'next_payment',
    'What is ready for the coming payment, and what is held',
    none,
    async (ctx) => {
      const next = await nextPay(ctx, self(ctx));
      return {
        records: {
          ready: next.amount,
          around: next.date,
          held: next.held,
          advancesOwed: next.owed,
          madeOf: next.parts,
          takenBackForAdvances: next.recovery,
        },
        place: { label: 'Pay', path: '/pay' },
      };
    },
  ),
  lookup('payments', 'Payments already made, newest first', period, async (ctx, { from, to }) => ({
    records: await payments(ctx, self(ctx), from, to),
    place: { label: 'Pay', path: '/pay' },
  })),
  lookup(
    'commission_lines',
    'Each amount earned, taken back or held. With one policy, every step of the calculation.',
    lineFilter,
    async (ctx, input) => ({
      records: await commissionLines(ctx, self(ctx), input),
      place: { label: 'Pay', path: '/pay' },
    }),
  ),
  lookup('policies', 'Policies they sold', policyFilter, async (ctx, input) => ({
    records: await policies(ctx, [self(ctx)], input),
    place: { label: 'Business', path: '/business' },
  })),
  lookup(
    'report',
    `${REPORT_ABOUT}. Only their own sales and pay.`,
    reportFilter.extend({ source: z.enum(['SALES', 'COMMISSION']) }),
    async (ctx, input) => ({
      records: await report(ctx, input, { partyId: self(ctx), team: false }),
      place:
        input.source === 'SALES'
          ? { label: 'Business', path: '/business' }
          : { label: 'Pay', path: '/pay' },
    }),
  ),
  lookup('advances', 'Commission paid early that is still owed', none, async (ctx) => ({
    records: await advances(ctx, self(ctx)),
    place: { label: 'Pay', path: '/pay' },
  })),
  lookup(
    'contract',
    'Their level, terms in plain words, plans, rates and what changes next',
    none,
    async (ctx) => {
      const { signed: _, ...terms } = await ownContract(ctx, self(ctx));
      return { records: terms, place: { label: 'My contract', path: '/contract' } };
    },
  ),
  lookup('where_they_can_sell', 'Each state and line, and what is missing', none, async (ctx) => ({
    records: await clearance(ctx, self(ctx)),
    place: { label: 'Where you can sell', path: '/credentials' },
  })),
  lookup(
    'expiring',
    'When licenses, appointments, E&O cover and documents end',
    z.object({ days: z.number().int().min(1).max(3650).default(365) }),
    async (ctx, { days }) => ({
      records: await expiring(ctx, self(ctx), days),
      place: { label: 'Where you can sell', path: '/credentials' },
    }),
  ),
  lookup('education', 'Course hours needed and done, by state', none, async (ctx) => ({
    records: await educationFor(ctx, self(ctx)),
    place: { label: 'Where you can sell', path: '/credentials' },
  })),
  lookup('bonus', 'Open bonus programs, their levels and where they stand', none, async (ctx) => ({
    records: await bonus(ctx, { id: self(ctx), name: ctx.actor.name }),
    place: { label: 'Home', path: '/' },
  })),
  lookup('estimate_sale', 'What one new sale would earn them', SALE, async (ctx, input) => ({
    records: await estimate(ctx, self(ctx), input),
    place: { label: 'What will I earn?', path: '/earnings' },
  })),
  lookup(
    'my_questions',
    'Questions they asked the carrier, and the answers',
    none,
    async (ctx) => ({
      records: list(
        (await listDisputes(ctx, self(ctx))).map((item) => ({
          number: item.number,
          askedOn: item.createdAt.slice(0, 10),
          status: item.status,
          policy: item.policyNumber,
          messages: item.messages.map(({ author, body }) => ({ author, body })),
        })),
        10,
      ),
      place: { label: 'Questions', path: '/questions' },
    }),
  ),
  lookup(
    'team_sales',
    `For an agency: what its team sold, never what anyone is paid. ${REPORT_ABOUT.split('. ')[0] ?? ''} Use source SALES with the columns of report.`,
    reportFilter.extend({ source: z.literal('SALES') }),
    async (ctx, input) => {
      if ((await teamOf(ctx, self(ctx))).length === 0) throw invalid('They have no team.');
      return {
        records: await report(ctx, input, { partyId: self(ctx), team: true }),
        place: { label: 'My team', path: '/team' },
      };
    },
  ),
  lookup(
    'team_readiness',
    'For an agency: where each team member can sell and what is missing',
    none,
    async (ctx) => ({
      records: list(
        (await teamReadiness(ctx, self(ctx))).map(
          ({ name, state: place, line: sells, ready, missing }) => ({
            name,
            state: place,
            line: LINE_LABELS[sells],
            ready,
            missing,
          }),
        ),
        200,
      ),
      place: { label: 'My team', path: '/team' },
    }),
  ),
  lookup(
    'page',
    `Where in the portal something is done. Pages: ${PORTAL_PAGES.map(([path, label, about]) => `${path} ${label}: ${about}`).join('. ')}`,
    z.object({ path: z.enum(PORTAL_PAGES.map(([path]) => path) as [string, ...string[]]) }),
    async (ctx, { path }) => {
      const page = PORTAL_PAGES.find((item) => item[0] === path);
      const { bank_change_hold_days: days } = await loadParameters(ctx);
      return {
        records: {
          page: page?.[1],
          about: page?.[2],
          ...(path === '/details' ? { daysPaymentsWaitAfterABankChange: days } : {}),
        },
        ...(page ? { place: { label: page[1], path: page[0] } } : {}),
      };
    },
  ),
];

const producerName = z.string().min(2).max(120).describe('Name in full, or NPN');
const about = z.object({ producer: producerName });
const page = (id: string, tab = ''): string => `/production/producers/${id}${tab}`;

const FOR_STAFF: readonly LookupPlan[] = [
  lookup(
    'open_work',
    'Everything waiting, ranked by urgency, money and difficulty, with the reasons. Includes held pay, unmatched events, debts nobody can collect, and licenses about to end.',
    z.object({
      sort: z.enum(['IMPORTANCE', 'DIFFICULTY', 'MONEY', 'URGENCY']).default('IMPORTANCE'),
    }),
    async (ctx, { sort }) => ({
      records: list(
        (await listPriorities(ctx, sort)).map((item) => ({
          task: item.key,
          // A finding about a person is not sent, not even whose it is.
          title: item.restricted ? 'A check only some colleagues may open' : item.title,
          reasons: item.reasons,
          money: item.money,
          due: item.dueOn,
          urgency: item.urgency,
          difficulty: item.difficulty,
          score: item.score,
          with: item.assignee,
        })),
        30,
      ),
      place: { label: 'Priorities', path: '/production/priorities' },
    }),
  ),
  lookup(
    'task_facts',
    'The facts and blockers behind one task from open_work',
    z.object({ task: z.string().max(80) }),
    async (ctx, { task }) => {
      const item = (await listPriorities(ctx)).find((other) => other.key === task);
      if (!item) throw notFound('That task');
      if (!item.taskId || item.restricted)
        return { records: { detail: 'Open the page to see it.' } };
      const { facts, blockers } = await evidenceFor(ctx, item.taskId);
      return {
        records: {
          detail: item.detail,
          // What was read from a file can hold tax and bank numbers.
          facts: facts.filter((fact) => !/^(Read:|Account|Payee|Policy$)/.test(fact.label)),
          blockers: blockers.map((blocker) => blocker.text),
        },
        place: { label: item.title, path: item.path },
      };
    },
  ),
  lookup(
    'producer',
    'One producer: status, level, licenses, appointments, training, upline',
    about,
    async (ctx, { producer }) => {
      const { id } = await partyNamed(ctx, producer);
      const found = await getProducer(ctx, id);
      const names = await levelNames(ctx);
      return {
        records: {
          name: found.name,
          npn: found.npn,
          kind: found.kind,
          status: found.status,
          since: found.since,
          channel: found.channel,
          homeState: found.homeState,
          paid: found.payFrequency,
          paymentsOnHold: found.payHold,
          endedOn: found.endedOn,
          owed: found.owed,
          levels: found.contracts.map((row) => {
            const { level, effectiveFrom, effectiveTo } = row as Record<string, string | null>;
            return { level: names[level ?? ''] ?? level, from: effectiveFrom, to: effectiveTo };
          }),
          reportsTo: found.uplines,
          licenses: found.licenses,
          appointments: found.appointments,
          training: found.training,
          checks: found.checks,
          conditions: found.conditions,
        },
        place: { label: found.name, path: page(id) },
      };
    },
  ),
  lookup(
    'producer_pay',
    'One producer’s coming payment and past payments',
    about.extend(period.shape),
    async (ctx, { producer, from, to }) => {
      const { id, name } = await partyNamed(ctx, producer);
      const next = await nextPay(ctx, id);
      return {
        records: {
          producer: name,
          next: {
            ready: next.amount,
            around: next.date,
            held: next.held,
            owed: next.owed,
            madeOf: next.parts,
          },
          payments: await payments(ctx, id, from, to),
        },
        place: { label: `${name}, pay`, path: page(id, '/pay') },
      };
    },
  ),
  lookup(
    'commission_lines',
    'Each amount earned, taken back or held, for a producer, a policy or both. With one policy, every step of the calculation.',
    lineFilter.extend({ producer: producerName.optional() }),
    async (ctx, input) => {
      if (!input.producer && !input.policy) throw invalid('Name a producer or a policy.');
      const party = input.producer ? await partyNamed(ctx, input.producer) : null;
      return {
        records: await commissionLines(ctx, party?.id, input),
        place: party
          ? { label: `${party.name}, pay`, path: page(party.id, '/pay') }
          : {
              label: input.policy ?? 'Policy',
              path: `/production/policies/${await policyNumbered(ctx, input.policy ?? '')}`,
            },
      };
    },
  ),
  lookup(
    'policies',
    'Policies, for everyone or one producer',
    policyFilter.extend({ producer: producerName.optional() }),
    async (ctx, input) => {
      const party = input.producer ? await partyNamed(ctx, input.producer) : null;
      return {
        records: await policies(ctx, party ? [party.id] : undefined, input),
        place: { label: 'Policies', path: '/production/policies' },
      };
    },
  ),
  lookup(
    'policy',
    'One policy: sellers, problems, premium, pay and what is owed on it',
    z.object({ number: z.string().max(40) }),
    async (ctx, { number }) => {
      const found = await getPolicy(ctx, await policyNumbered(ctx, number));
      return {
        records: {
          number: found.number,
          status: found.status,
          product: found.product,
          state: found.state,
          soldOn: found.saleDate,
          startsOn: found.effectiveOn,
          endedOn: found.endedOn,
          endedBecause: found.endReason,
          yearlyPremium: found.annualPremium,
          monthlyPremium: found.monthlyPremium,
          paidTo: found.paidTo,
          sellers: found.sellers.map(({ name, pct, plan, problems }) => ({
            name,
            sharePct: pct,
            plan,
            problems,
          })),
          amounts: found.balances,
          advances: found.debts.map(({ name, advanced, owed }) => ({ name, advanced, owed })),
          events: list(
            found.events.map(({ kind, amount, date, earned }) => ({ kind, amount, date, earned })),
            30,
          ),
        },
        place: { label: found.number, path: `/production/policies/${found.id}` },
      };
    },
  ),
  lookup(
    'report',
    `${REPORT_ABOUT}. For everyone, or for one producer with or without their team.`,
    reportFilter.extend({ producer: producerName.optional(), team: z.boolean().default(false) }),
    async (ctx, { producer, team, ...input }) => {
      const party = producer ? await partyNamed(ctx, producer) : null;
      return {
        records: await report(ctx, input, { partyId: party?.id ?? null, team }),
        place: { label: 'Reports', path: '/production/reports' },
      };
    },
  ),
  lookup(
    'advances',
    'Each advance still owed, for one producer or everyone',
    z.object({ producer: producerName.optional() }),
    async (ctx, { producer }) => {
      const party = producer ? await partyNamed(ctx, producer) : null;
      return {
        records: await advances(ctx, party?.id ?? null),
        place: party
          ? { label: `${party.name}, advances`, path: page(party.id, '/pay/advances') }
          : { label: 'Debt', path: '/production/debt' },
      };
    },
  ),
  lookup(
    'debts',
    'Who owes the most, and how much of it is on policies that ended',
    none,
    async (ctx) => ({
      records: list((await listDebts(ctx)).map(({ id: _, ...row }) => row)),
      place: { label: 'Debt', path: '/production/debt' },
    }),
  ),
  lookup('held_pay', 'Commission that is held, with the reasons', none, async (ctx) => {
    const rows = await listHeld(ctx);
    return {
      records: { sum: total(rows), ...list(rows.map(({ policyId: _, ...row }) => row)) },
      place: { label: 'Held commission', path: '/production/held' },
    };
  }),
  lookup('unmatched_events', 'Premium and policy events that fit no policy', none, async (ctx) => ({
    records: list(
      (await listUnmatched(ctx))
        .filter((row) => row.status === 'SUSPENSE')
        .map(({ sourceEventId, policyNumber, kind, amount, date }) => ({
          event: sourceEventId,
          policyNumberSent: policyNumber,
          kind,
          amount,
          date,
        })),
    ),
    place: { label: 'Unmatched events', path: '/production/unmatched' },
  })),
  lookup(
    'contract',
    'One producer’s level, terms, plans, rates and what changes next',
    about,
    async (ctx, { producer }) => {
      const { id, name } = await partyNamed(ctx, producer);
      const { signed: _, ...terms } = await ownContract(ctx, id);
      return { records: { producer: name, ...terms }, place: { label: name, path: page(id) } };
    },
  ),
  lookup(
    'where_they_can_sell',
    'Each state and line for one producer, and what is missing',
    about,
    async (ctx, { producer }) => {
      const { id, name } = await partyNamed(ctx, producer);
      return {
        records: await clearance(ctx, id),
        place: { label: `${name}, licensing`, path: page(id, '/compliance') },
      };
    },
  ),
  lookup(
    'expiring',
    'Licenses, appointments, E&O cover and documents about to end',
    z.object({
      producer: producerName.optional(),
      days: z.number().int().min(1).max(3650).default(90),
    }),
    async (ctx, { producer, days }) => {
      const party = producer ? await partyNamed(ctx, producer) : null;
      return {
        records: await expiring(ctx, party?.id, days),
        place: { label: 'Expiring soon', path: '/production/expiring' },
      };
    },
  ),
  lookup(
    'education',
    'Course hours one producer needs and has done',
    about,
    async (ctx, { producer }) => {
      const { id, name } = await partyNamed(ctx, producer);
      return {
        records: await educationFor(ctx, id),
        place: { label: `${name}, licensing`, path: page(id, '/compliance') },
      };
    },
  ),
  lookup(
    'bonus',
    'Where one producer stands in each open bonus program',
    about,
    async (ctx, { producer }) => {
      const party = await partyNamed(ctx, producer);
      return {
        records: await bonus(ctx, party),
        place: { label: `${party.name}, pay`, path: page(party.id, '/pay') },
      };
    },
  ),
  lookup(
    'estimate_sale',
    'What one new sale would earn a producer',
    SALE.extend({ producer: producerName }),
    async (ctx, { producer, ...input }) => {
      const { id, name } = await partyNamed(ctx, producer);
      return { records: await estimate(ctx, id, input), place: { label: name, path: page(id) } };
    },
  ),
  lookup('payment_runs', 'Payment runs, newest first', none, async (ctx) => ({
    records: list(
      (await listRuns(ctx)).map(
        ({
          frequency,
          periodEnd,
          status,
          preparedBy,
          approvedBy,
          people,
          paid,
          held,
          unusual,
        }) => ({
          frequency,
          periodEnd,
          status,
          preparedBy,
          approvedBy,
          people,
          paid,
          paymentsHeld: held,
          unusual,
        }),
      ),
      24,
    ),
    place: { label: 'Payment runs', path: '/production/runs' },
  })),
  lookup('plans_and_rates', 'Commission plans and the rates in them now', none, async (ctx) => {
    const names = await levelNames(ctx);
    const rates = (await loadRates(ctx)).filter(
      (row) =>
        row.effectiveFrom <= ctx.today &&
        (row.effectiveTo === null || row.effectiveTo >= ctx.today),
    );
    return {
      records: (await loadPlans(ctx)).map((plan) => ({
        ...plan,
        rates: rates
          .filter((row) => row.planCode === plan.code)
          .map(({ id: _, planCode: _plan, level, ...row }) => ({
            level: names[level] ?? level,
            ...row,
          })),
      })),
      place: { label: 'Commission plans', path: '/configuration/plans' },
    };
  }),
  lookup('settings', 'Limits and settings now', none, async (ctx) => {
    const values = await loadParameters(ctx);
    return {
      records: Object.entries(PARAMETERS).map(([key, { label, unit }]) => ({
        label,
        unit,
        value: values[key as keyof typeof values],
      })),
      place: { label: 'Limits', path: '/configuration/limits' },
    };
  }),
  lookup(
    'pay_questions',
    'Questions producers asked about pay. With a number, the whole conversation.',
    z.object({ number: z.number().int().optional() }),
    async (ctx, { number }) => {
      const all = await listDisputes(ctx, null);
      const one = number ? all.find((item) => item.number === number) : undefined;
      if (number && !one) throw notFound(`Question ${number}`);
      const full = one ? await getDispute(ctx, one.id) : null;
      return {
        records: full
          ? {
              number: full.number,
              producer: full.partyName,
              policy: full.policyNumber,
              status: full.status,
              finding: full.finding,
              proposedCorrection: full.proposedAmount,
              messages: full.messages.map(({ author, body, steps }) => ({ author, body, steps })),
            }
          : list(
              all.map((item) => ({
                number: item.number,
                producer: item.partyName,
                policy: item.policyNumber,
                status: item.status,
                finding: item.finding,
                proposedCorrection: item.proposedAmount,
              })),
            ),
        place: full
          ? { label: `Question ${full.number}`, path: `/production/questions/${full.id}` }
          : { label: 'Pay questions', path: '/production/questions' },
      };
    },
  ),
  lookup(
    'applications',
    'People applying to join, and what each still has to do',
    none,
    async (ctx) => ({
      records: list(
        (await listCases(ctx)).map((item) => ({ name: item.name, status: item.status })),
      ),
      place: { label: 'Onboarding', path: '/production/onboarding' },
    }),
  ),
  lookup(
    'history',
    'Who changed what, for a producer or a policy',
    z.object({ producer: producerName.optional(), policy: z.string().max(40).optional() }),
    async (ctx, input) => {
      if (input.policy) {
        const found = await getPolicy(ctx, await policyNumbered(ctx, input.policy));
        return {
          records: found.activity.map((row) => ({
            on: row.at.slice(0, 10),
            by: row.actor,
            what: row.summary,
          })),
          place: { label: found.number, path: `/production/policies/${found.id}` },
        };
      }
      if (!input.producer) throw invalid('Name a producer or a policy.');
      const { id, name } = await partyNamed(ctx, input.producer);
      return {
        records: (await getProducer(ctx, id)).timeline.map((row) => {
          const { at, actor, summary } = row as Record<string, string>;
          return { on: at?.slice(0, 10), by: actor, what: summary };
        }),
        place: { label: name, path: page(id) },
      };
    },
  ),
];

export const lookupsFor = (role: 'PRODUCER' | 'OPERATIONS'): readonly LookupPlan[] =>
  role === 'OPERATIONS' ? FOR_STAFF : FOR_PRODUCERS;

/** Never sent, whatever a lookup returns: how to reach someone, who the customer is, tax and bank. */
const PRIVATE =
  /^(id|.*Id|email|phone|address.*|mailingAddress|postalCode|birthDate|insuredAge|customer|contacts|tax.*|bank.*|account.*|routing.*|holder|ending|token)$/;
const LONG_NUMBER = /\b\d{3}-\d{2}-\d{4}\b|\b\d{2}-\d{7}\b|\b\d{9,19}\b/g;

export const withoutPrivate = (value: unknown): unknown => {
  if (typeof value === 'string') return value.replace(LONG_NUMBER, '[number removed]');
  if (Array.isArray(value)) return value.map(withoutPrivate);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !PRIVATE.test(key))
      .map(([key, item]) => [key, withoutPrivate(item)]),
  );
};

/** Reads in its own transaction, which the database itself keeps from changing anything. */
export const readOnly =
  (plan: LookupPlan, input: unknown) =>
  async (ctx: Ctx): Promise<Found> => {
    await ctx.tx.query('SET TRANSACTION READ ONLY');
    const found = await plan.find(
      // Claude never sees more than someone without access to sensitive records.
      { ...ctx, actor: { ...ctx.actor, seesSensitive: false } },
      input as never,
    );
    return { ...found, records: withoutPrivate(found.records) };
  };
