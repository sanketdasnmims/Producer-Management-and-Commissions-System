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

/**
 * APT-4: approved to sell in a state that appoints with the first application, and no application yet.
 * Nothing is stored for them. They leave this list as soon as a request exists.
 */
export const listWaiting = async (
  ctx: Ctx,
): Promise<{ readonly rows: Waiting[]; readonly feesHeld: string }> => {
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
  return { rows, feesHeld: sum([...fees.values()]).toFixed(2) };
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
}

/** Sorts every producer, state and line into send now, wait or cannot. Changes nothing. */
export const planBatch = async (
  ctx: Ctx,
  request: {
    readonly partyIds: readonly string[];
    readonly states: readonly string[];
    readonly lines: readonly ProductLine[];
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
  const rows: BatchRow[] = [];
  const planned = new Set<string>();
  for (const party of parties)
    for (const state of request.states)
      for (const productLine of request.lines) {
        const base = { partyId: party.id, partyName: party.name, state, productLine, fee: null };
        const no = (reason: string): void => {
          rows.push({ ...base, group: 'NO', reason });
        };
        const authority = AUTHORITY[productLine];
        if (party.status !== 'ACTIVE') no('Not an active producer.');
        else if (!approved.has(`${party.id}:${state}:${productLine}`))
          no(`Not approved to sell ${LINE_LABELS[productLine]} in ${state}.`);
        else if (planned.has(`${party.id}:${state}:${authority}`))
          no('Covered by the same appointment as the line above.');
        else {
          const { rule } = await stateRule(ctx, state);
          const plan = await planAppointment(ctx, {
            partyId: party.id,
            state,
            lineOfAuthority: authority,
            // Asks what would happen with an application, so waiting is told apart from impossible.
            firstBusiness: true,
          });
          if (!plan.allowed) no(plan.reason);
          else {
            planned.add(`${party.id}:${state}:${authority}`);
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
  input: { readonly npn: string; readonly state: string; readonly productLine: ProductLine },
): Promise<{ readonly filed: boolean; readonly reason: string }> => {
  const [party] = await ctx.tx.query<{ id: string }>('SELECT id FROM party WHERE npn = $1', [
    input.npn,
  ]);
  if (!party) throw notFound(`A producer with NPN ${input.npn}`);
  const request: AppointmentRequest = {
    partyId: party.id,
    state: input.state,
    lineOfAuthority: AUTHORITY[input.productLine],
    firstBusiness: true,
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
