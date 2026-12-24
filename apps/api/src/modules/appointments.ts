import { appointmentDecision } from '@pmc/domain';
import { conflict, forbidden, notFound } from '../http/errors.js';
import type { Ports } from '../ports/registry.js';
import { stateRule } from './clearance.js';
import { type Ctx, audit, can } from './context.js';
import { openWorkItem } from './work-items.js';

export interface AppointmentRequest {
  readonly partyId: string;
  readonly state: string;
  readonly lineOfAuthority: string;
  /** True when a sale has arrived, which starts the clock in first-business states (APT-4). */
  readonly firstBusiness: boolean;
}

/** APT-1 to APT-4. Returns why it did or did not file, in words a producer can read. */
export const requestAppointment = async (
  ctx: Ctx,
  ports: Ports,
  request: AppointmentRequest,
): Promise<{ readonly filed: boolean; readonly reason: string }> => {
  const { tx, today } = ctx;
  const [existing] = await tx.query(
    `SELECT 1 FROM appointment
     WHERE party_id = $1 AND state = $2 AND line_of_authority = $3 AND status IN ('PENDING', 'ACTIVE')`,
    [request.partyId, request.state, request.lineOfAuthority],
  );
  if (existing) return { filed: false, reason: `Already appointed in ${request.state}.` };

  const [license] = await tx.query(
    `SELECT 1 FROM license WHERE party_id = $1 AND state = $2 AND line_of_authority = $3
       AND status = 'ACTIVE' AND effective_from <= $4 AND expires_on >= $4`,
    [request.partyId, request.state, request.lineOfAuthority, today],
  );
  const { rule, filingDays } = await stateRule(ctx, request.state);
  const decision = appointmentDecision({
    rule,
    licenseMatches: Boolean(license),
    hasFirstBusiness: request.firstBusiness,
    triggerDate: today,
    filingDays,
  });
  if (!decision.file) return { filed: false, reason: decision.reason };

  const [party] = await tx.query<{ npn: string | null; name: string }>(
    'SELECT npn, name FROM party WHERE id = $1',
    [request.partyId],
  );
  if (!party) throw notFound('That producer');
  if (!party.npn) throw conflict(`${party.name} has no NPN, which the state needs.`);
  const answer = await ports.appointments.file({
    npn: party.npn,
    state: request.state,
    lineOfAuthority: request.lineOfAuthority,
  });
  const [row] = await tx.query<{ id: string }>(
    `INSERT INTO appointment (party_id, state, line_of_authority, status, effective_from, file_by,
                              reference, note)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [
      request.partyId,
      request.state,
      request.lineOfAuthority,
      answer.accepted ? 'ACTIVE' : 'REJECTED',
      answer.accepted ? today : null,
      decision.deadline,
      answer.reference,
      answer.note,
    ],
  );
  await audit(ctx, {
    action: answer.accepted ? 'APPOINTED' : 'APPOINTMENT_REJECTED',
    subject: ['party', request.partyId],
    summary: `${request.state} ${request.lineOfAuthority}: ${answer.note}`,
  });
  if (!answer.accepted && row) {
    await openWorkItem(ctx, {
      type: 'APPOINTMENT',
      title: `${request.state} rejected ${party.name}'s appointment`,
      detail: answer.note,
      subject: ['party', request.partyId],
      permission: 'producers.write',
      blocksProducer: true,
    });
  }
  return { filed: answer.accepted, reason: answer.note };
};

/** APT-8 to APT-10: ends future clearance only. A for-cause ending needs a compliance decision. */
export const terminateAppointment = async (
  ctx: Ctx,
  id: string,
  input: { readonly forCause: boolean; readonly reason: string },
): Promise<void> => {
  if (input.forCause && !ctx.actor.permissions.has('compliance.decide')) {
    throw conflict('Ending an appointment for cause needs a compliance officer.');
  }
  if (!can(ctx, 'producers.write') && !can(ctx, 'compliance.decide')) throw forbidden();
  const [row] = await ctx.tx.query<{ party_id: string; state: string }>(
    `UPDATE appointment SET status = 'TERMINATED', ended_on = $2, for_cause = $3, note = $4
     WHERE id = $1 AND status = 'ACTIVE' RETURNING party_id, state`,
    [id, ctx.today, input.forCause, input.reason],
  );
  if (!row) throw notFound('An active appointment');
  await audit(ctx, {
    action: 'APPOINTMENT_ENDED',
    subject: ['party', row.party_id],
    summary: `${row.state}, ${input.forCause ? 'for cause' : 'not for cause'}: ${input.reason}`,
  });
};
