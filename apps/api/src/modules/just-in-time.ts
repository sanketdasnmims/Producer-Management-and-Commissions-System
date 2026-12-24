import { type ProductLine, addDays, formatDate, sum } from '@pmc/domain';
import { notFound } from '../http/errors.js';
import type { Ports } from '../ports/registry.js';
import { type AppointmentRequest, planAppointment, requestAppointment } from './appointments.js';
import { AUTHORITY, LINE_LABELS, stateRule } from './clearance.js';
import { type Ctx, audit } from './context.js';
import { openWorkItem } from './work-items.js';

export interface Waiting {
  readonly partyId: string;
  readonly partyName: string;
  readonly state: string;
  readonly productLine: ProductLine;
  readonly since: string;
  readonly fee: string | null;
}

const LINE_AUTHORITY = Object.entries(AUTHORITY)
  .map(([line, authority]) => `('${line}', '${authority}')`)
  .join(', ');

export interface FeeMonth {
  readonly month: string;
  /** What appointing everyone on approval would have cost by then, and what was really spent. */
  readonly atOnce: string;
  readonly spent: string;
}

/** FIX-40: fees avoided over the last 12 months in states that appoint with the first application. */
const feesAvoided = (ctx: Ctx): Promise<FeeMonth[]> =>
  ctx.tx.query<FeeMonth>(
    `WITH months AS (
       SELECT (date_trunc('month', $1::date) - make_interval(months => 11 - n))::date AS month FROM generate_series(0, 11) n),
     approved AS (
       SELECT a.party_id, a.state, m.line_of_authority, min(a.decided_at::date) AS on_day, max(r.appointment_fee) AS fee
       FROM selling_authority a JOIN state_rule r ON r.state = a.state AND r.appointment_rule = 'FIRST_BUSINESS'
       JOIN (VALUES ${LINE_AUTHORITY}) AS m (product_line, line_of_authority) ON m.product_line = a.product_line
       WHERE a.status IN ('APPROVED', 'ENDED') AND a.decided_at IS NOT NULL GROUP BY 1, 2, 3)
     SELECT to_char(m.month, 'YYYY-MM') AS month,
       (SELECT coalesce(sum(fee), 0)::numeric(12, 2)::text FROM approved WHERE on_day < m.month + interval '1 month') AS "atOnce",
       (SELECT coalesce(sum(a.fee), 0)::numeric(12, 2)::text FROM approved a WHERE EXISTS
         (SELECT 1 FROM appointment t WHERE t.party_id = a.party_id AND t.state = a.state
          AND t.line_of_authority = a.line_of_authority
          AND coalesce(t.effective_from, t.created_at::date) < m.month + interval '1 month')) AS spent
     FROM months m ORDER BY m.month`,
    [ctx.today],
  );

/**
 * APT-4: approved to sell in a state that appoints with the first application, and no application yet.
 * Nothing is stored for them. They leave this list as soon as a request exists.
 */
export const listWaiting = async (
  ctx: Ctx,
): Promise<{
  readonly rows: Waiting[];
  readonly feesHeld: string;
  readonly avoided: FeeMonth[];
}> => {
  const rows = await ctx.tx.query<Waiting>(
    `SELECT a.party_id AS "partyId", p.name AS "partyName", a.state, a.product_line AS "productLine",
            a.decided_at::date::text AS since, r.appointment_fee::text AS fee
     FROM selling_authority a JOIN party p ON p.id = a.party_id AND p.status = 'ACTIVE'
     JOIN state_rule r ON r.state = a.state AND r.appointment_rule = 'FIRST_BUSINESS'
     JOIN (VALUES ${LINE_AUTHORITY}) AS m (product_line, line_of_authority) ON m.product_line = a.product_line
     WHERE a.status = 'APPROVED'
       AND EXISTS (SELECT 1 FROM license l WHERE l.party_id = a.party_id AND l.state = a.state
         AND l.line_of_authority = m.line_of_authority AND l.status = 'ACTIVE')
       AND NOT EXISTS (SELECT 1 FROM appointment t WHERE t.party_id = a.party_id AND t.state = a.state
         AND t.line_of_authority = m.line_of_authority AND t.status IN ('PENDING', 'ACTIVE', 'REJECTED'))
     ORDER BY p.name, a.state, a.product_line`,
  );
  // Life and annuities share one appointment, so its fee counts once.
  const fees = new Map(
    rows.map((row) => [
      `${row.partyId}:${row.state}:${AUTHORITY[row.productLine]}`,
      row.fee ?? '0',
    ]),
  );
  return { rows, feesHeld: sum([...fees.values()]).toFixed(2), avoided: await feesAvoided(ctx) };
};

export interface BatchRow {
  readonly partyId: string;
  readonly partyName: string;
  readonly state: string;
  readonly productLine: ProductLine;
  /** Send it now, hold it for the first application, or leave it out. */
  readonly group: 'NOW' | 'WAIT' | 'NO';
  readonly reason: string;
  readonly fee: string | null;
  /** The appointing company, when the carrier has more than one. */
  readonly entityId: string | null;
  readonly company: string | null;
}

/** The companies that issue a product line. One entry without an ID while there is only one. */
const companiesFor = async (ctx: Ctx, line: ProductLine) => {
  const rows = await ctx.tx.query<{ entityId: string | null; company: string | null }>(
    `SELECT DISTINCT e.id AS "entityId", e.name AS company FROM product d JOIN legal_entity e ON e.id = d.entity_id
     WHERE d.product_line = $1 ORDER BY 2`,
    [line],
  );
  return rows.length > 0 ? rows : [{ entityId: null, company: null }];
};

/** Sorts every producer, state and line into send now, wait or cannot. Changes nothing. */
export const planBatch = async (
  ctx: Ctx,
  request: {
    readonly partyIds: readonly string[];
    readonly states: readonly string[];
    readonly lines: readonly ProductLine[];
    /** Left out, every company that sells the line. */
    readonly entityIds?: readonly string[] | undefined;
  },
): Promise<BatchRow[]> => {
  const parties = await ctx.tx.query<{ id: string; name: string; status: string }>(
    'SELECT id, name, status FROM party WHERE id = ANY($1) ORDER BY name',
    [request.partyIds],
  );
  const approved = new Set(
    (
      await ctx.tx.query<{ key: string }>(
        `SELECT party_id || ':' || state || ':' || product_line AS key FROM selling_authority
         WHERE status = 'APPROVED' AND party_id = ANY($1)`,
        [request.partyIds],
      )
    ).map((row) => row.key),
  );
  const companies = new Map<ProductLine, Awaited<ReturnType<typeof companiesFor>>>();
  for (const line of request.lines) companies.set(line, await companiesFor(ctx, line));
  const wanted = request.entityIds?.length ? new Set(request.entityIds) : null;
  const rows: BatchRow[] = [];
  const planned = new Set<string>();
  for (const party of parties)
    for (const state of request.states)
      for (const productLine of request.lines)
        for (const { entityId, company } of companies.get(productLine) ?? []) {
          if (wanted && entityId && !wanted.has(entityId)) continue;
          const base = {
            partyId: party.id,
            partyName: party.name,
            state,
            productLine,
            fee: null,
            entityId,
            company,
          };
          const no = (reason: string): void => {
            rows.push({ ...base, group: 'NO', reason });
          };
          const authority = AUTHORITY[productLine];
          if (party.status !== 'ACTIVE') no('Not an active producer.');
          else if (!approved.has(`${party.id}:${state}:${productLine}`))
            no(`Not approved to sell ${LINE_LABELS[productLine]} in ${state}.`);
          else if (planned.has(`${party.id}:${state}:${authority}:${entityId}`))
            no('Covered by the same appointment as the line above.');
          else {
            const { rule } = await stateRule(ctx, state);
            const plan = await planAppointment(ctx, {
              partyId: party.id,
              state,
              lineOfAuthority: authority,
              // Asks what would happen with an application, so waiting is told apart from impossible.
              firstBusiness: true,
              entityId,
            });
            if (!plan.allowed) no(plan.reason);
            else {
              planned.add(`${party.id}:${state}:${authority}:${entityId}`);
              rows.push({
                ...base,
                fee: plan.fee,
                group: rule === 'FIRST_BUSINESS' ? 'WAIT' : 'NOW',
                reason:
                  rule === 'FIRST_BUSINESS'
                    ? `${state} appoints with the first application, so nothing is sent or paid yet.`
                    : plan.reason,
              });
            }
          }
        }
  return rows;
};

/** Sends only what the preview put under send now. */
export const sendBatch = async (
  ctx: Ctx,
  ports: Ports,
  request: Parameters<typeof planBatch>[1],
): Promise<{ readonly sent: number; readonly waiting: number; readonly refused: number }> => {
  const rows = await planBatch(ctx, request);
  let sent = 0;
  let refused = 0;
  for (const row of rows.filter((item) => item.group === 'NOW')) {
    const outcome = await requestAppointment(ctx, ports, {
      partyId: row.partyId,
      state: row.state,
      lineOfAuthority: AUTHORITY[row.productLine],
      firstBusiness: false,
      entityId: row.entityId,
    });
    if (outcome.filed) sent += 1;
    else refused += 1;
  }
  return { sent, refused, waiting: rows.filter((row) => row.group === 'WAIT').length };
};

/** The policy system has an application. This is what a held appointment waits for. */
export const applicationArrived = async (
  ctx: Ctx,
  ports: Ports,
  input: {
    readonly npn: string;
    readonly state: string;
    readonly productLine: ProductLine;
    /** Says which company it is for, when the carrier has several. */
    readonly productCode?: string | undefined;
  },
): Promise<{ readonly filed: boolean; readonly reason: string }> => {
  const [product] = await ctx.tx.query<{ entity_id: string | null }>(
    'SELECT entity_id FROM product WHERE code = $1',
    [input.productCode ?? ''],
  );
  const known = await companiesFor(ctx, input.productLine);
  const entityId = product?.entity_id ?? (known.length === 1 ? (known[0]?.entityId ?? null) : null);
  const [party] = await ctx.tx.query<{ id: string }>('SELECT id FROM party WHERE npn = $1', [
    input.npn,
  ]);
  if (!party) throw notFound(`A producer with NPN ${input.npn}`);
  const request: AppointmentRequest = {
    partyId: party.id,
    state: input.state,
    lineOfAuthority: AUTHORITY[input.productLine],
    firstBusiness: true,
    entityId,
  };
  const outcome = await requestAppointment(ctx, ports, request);
  await audit(ctx, {
    action: 'APPLICATION_ARRIVED',
    subject: ['party', party.id],
    summary: `First application reported in ${input.state}: ${outcome.reason}`,
  });
  return outcome;
};

/** Daily: a sale with no appointment behind it, or a request about to miss its last day, needs a person. */
export const catchMissed = async (ctx: Ctx): Promise<number> => {
  const missed = await ctx.tx.query<{ party_id: string; name: string; state: string }>(
    `SELECT DISTINCT s.party_id, p.name, y.state
     FROM policy y JOIN product d ON d.id = y.product_id JOIN policy_seller s ON s.policy_id = y.id
     JOIN party p ON p.id = s.party_id AND p.status = 'ACTIVE'
     JOIN state_rule r ON r.state = y.state AND r.appointment_rule = 'FIRST_BUSINESS'
     WHERE y.sale_date >= $1 AND NOT EXISTS (SELECT 1 FROM appointment a WHERE a.party_id = s.party_id AND a.state = y.state
       AND a.line_of_authority = d.line_of_authority)`,
    [addDays(ctx.today, -90)],
  );
  for (const row of missed)
    await openWorkItem(ctx, {
      type: 'SETUP',
      title: `Appoint ${row.name} in ${row.state}`,
      detail: 'They sold there, but no appointment was sent. Send it now.',
      subject: ['party', row.party_id],
      blocksProducer: true,
      dueInDays: 1,
    });
  const late = await ctx.tx.query<{ id: string; name: string; state: string; due: string }>(
    `SELECT f.id, p.name, f.state, f.due_on AS due FROM appointment_filing f JOIN party p ON p.id = f.party_id
     WHERE f.status = 'DRAFT' AND f.due_on <= $1`,
    [addDays(ctx.today, 5)],
  );
  for (const row of late)
    await openWorkItem(ctx, {
      type: 'APPOINTMENT',
      title: `Send ${row.name}'s ${row.state} request`,
      detail: `The state needs it by ${formatDate(row.due)}.`,
      subject: ['appointment_filing', row.id],
      blocksProducer: true,
      dueInDays: 1,
    });
  return missed.length + late.length;
};
