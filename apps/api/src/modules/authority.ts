import type { ProductLine } from '@pmc/domain';
import { conflict, notFound } from '../http/errors.js';
import type { Ports } from '../ports/registry.js';
import { requestAppointment } from './appointments.js';
import { AUTHORITY, LINE_LABELS } from './clearance.js';
import { type Ctx, audit } from './context.js';
import { retryHeldFor } from './commissions.js';
import { sendMessage } from './messages.js';
import { closeWorkItem, openWorkItem } from './work-items.js';

interface Place {
  readonly state: string;
  readonly productLine: ProductLine;
}
const nameOf = ({ state, productLine }: Place): string => `${LINE_LABELS[productLine]} in ${state}`;

/** Records the carrier's approval for one state and line, then files the appointment if it is due. */
export const giveAuthority = async (
  ctx: Ctx,
  ports: Ports,
  partyId: string,
  place: Place,
): Promise<void> => {
  await ctx.tx.query(
    `INSERT INTO selling_authority (party_id, state, product_line, status, asked_by, decided_by, decided_at)
     VALUES ($1, $2, $3, 'APPROVED', $4, $4, now())
     ON CONFLICT (tenant_id, party_id, state, product_line)
     DO UPDATE SET status = 'APPROVED', reason = NULL, decided_by = EXCLUDED.decided_by, decided_at = now()`,
    [partyId, place.state, place.productLine, ctx.actor.name],
  );
  await requestAppointment(ctx, ports, {
    partyId,
    state: place.state,
    lineOfAuthority: AUTHORITY[place.productLine],
    firstBusiness: false,
  });
};

/** One step for a producer to ask for another state or line. */
export const requestAuthority = async (ctx: Ctx, partyId: string, place: Place): Promise<void> => {
  const [party] = await ctx.tx.query<{ name: string; status: string }>(
    'SELECT name, status FROM party WHERE id = $1',
    [partyId],
  );
  if (party?.status !== 'ACTIVE') throw conflict('Only an active producer can ask for more.');
  const [row] = await ctx.tx.query<{ id: string }>(
    `INSERT INTO selling_authority (party_id, state, product_line, status, asked_by) VALUES ($1, $2, $3, 'REQUESTED', $4)
     ON CONFLICT (tenant_id, party_id, state, product_line)
     DO UPDATE SET status = 'REQUESTED', reason = NULL, asked_by = EXCLUDED.asked_by, asked_at = now(),
       decided_by = NULL, decided_at = NULL WHERE selling_authority.status IN ('DECLINED', 'ENDED')
     RETURNING id`,
    [partyId, place.state, place.productLine, ctx.actor.name],
  );
  if (!row) throw conflict(`${nameOf(place)} is already approved or asked for.`);
  await openWorkItem(ctx, {
    type: 'AUTHORITY',
    title: `${party.name} asks to sell ${nameOf(place)}`,
    detail: 'Approve it, or say why not.',
    subject: ['selling_authority', row.id],
    dueInDays: 2,
  });
  await audit(ctx, {
    action: 'AUTHORITY_REQUESTED',
    subject: ['party', partyId],
    summary: `Asked to sell ${nameOf(place)}`,
  });
};

export const decideAuthority = async (
  ctx: Ctx,
  ports: Ports,
  id: string,
  decision: { readonly approve: boolean; readonly reason?: string | undefined },
): Promise<void> => {
  const [row] = await ctx.tx.query<{
    party_id: string;
    state: string;
    product_line: ProductLine;
    status: string;
  }>('SELECT * FROM selling_authority WHERE id = $1 FOR UPDATE', [id]);
  if (!row) throw notFound('That request');
  if (row.status !== 'REQUESTED') throw conflict('This request has already been answered.');
  const place = { state: row.state, productLine: row.product_line };
  if (decision.approve) {
    await giveAuthority(ctx, ports, row.party_id, place);
  } else {
    if (!decision.reason) throw conflict('Say why, so the producer knows.');
    await ctx.tx.query(
      `UPDATE selling_authority SET status = 'DECLINED', reason = $2, decided_by = $3, decided_at = now() WHERE id = $1`,
      [id, decision.reason, ctx.actor.name],
    );
  }
  const outcome = decision.approve ? 'approved' : 'not approved';
  await closeWorkItem(ctx, 'AUTHORITY', id, outcome);
  await audit(ctx, {
    action: 'AUTHORITY_DECIDED',
    subject: ['party', row.party_id],
    summary: `${nameOf(place)} ${outcome}${decision.reason ? `: ${decision.reason}` : ''}`,
  });
  await sendMessage(ctx, ports, {
    partyId: row.party_id,
    subject: `${nameOf(place)}: ${outcome}`,
    body: decision.approve
      ? 'Open Where I can sell to see if anything is left to do.'
      : (decision.reason ?? ''),
  });
  if (decision.approve) await retryHeldFor(ctx, row.party_id);
};

/** The carrier adds a state and line itself, without waiting to be asked. */
export const addAuthority = async (
  ctx: Ctx,
  ports: Ports,
  partyId: string,
  place: Place,
): Promise<void> => {
  await giveAuthority(ctx, ports, partyId, place);
  await audit(ctx, {
    action: 'AUTHORITY_GIVEN',
    subject: ['party', partyId],
    summary: `Approved to sell ${nameOf(place)}`,
  });
  await retryHeldFor(ctx, partyId);
};
