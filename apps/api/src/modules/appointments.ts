import { type IsoDate, addMonths, appointmentDecision } from '@pmc/domain';
import { AppError, conflict, notFound } from '../http/errors.js';
import { ServiceDown } from '../ports/guard.js';
import type { FilingAnswer, Ports } from '../ports/registry.js';
import { type Ctx, audit } from './context.js';
import { stateRule } from './clearance.js';
import { closeWorkItem, openWorkItem } from './work-items.js';

export interface AppointmentRequest {
  readonly partyId: string;
  readonly state: string;
  readonly lineOfAuthority: string;
  /** True when a sale has arrived, which starts the clock in first-business states (APT-4). */
  readonly firstBusiness: boolean;
  /** Which of the carrier's companies appoints them. Left out when there is only one. */
  readonly entityId?: string | null | undefined;
}

export interface FilingOutcome {
  readonly filed: boolean;
  readonly reason: string;
}

export interface Filing {
  readonly id: string;
  readonly partyId: string;
  readonly partyName: string;
  readonly action: 'APPOINT' | 'RENEW' | 'END';
  readonly state: string;
  readonly lineOfAuthority: string;
  readonly status: 'DRAFT' | 'SUBMITTED' | 'ACCEPTED' | 'REJECTED';
  readonly reason: string | null;
  readonly fee: string | null;
  readonly dueOn: IsoDate | null;
  readonly tries: number;
  readonly createdAt: string;
  readonly submittedAt: string | null;
  readonly decidedAt: string | null;
  readonly company: string | null;
}

export const listFilings = (
  ctx: Ctx,
  filter: { readonly partyId?: string | undefined; readonly status?: string | undefined } = {},
): Promise<Filing[]> =>
  ctx.tx.query<Filing>(
    `SELECT f.id, f.party_id AS "partyId", p.name AS "partyName", f.action, f.state,
            f.line_of_authority AS "lineOfAuthority", f.status, f.reason, f.fee::text, f.due_on AS "dueOn",
            f.tries, f.created_at::text AS "createdAt", f.submitted_at::text AS "submittedAt",
            f.decided_at::text AS "decidedAt", e.name AS company
     FROM appointment_filing f JOIN party p ON p.id = f.party_id LEFT JOIN legal_entity e ON e.id = f.entity_id
     WHERE ($1::uuid IS NULL OR f.party_id = $1) AND ($2::text IS NULL OR f.status = $2)
     ORDER BY f.created_at DESC, p.name LIMIT 500`,
    [filter.partyId ?? null, filter.status ?? null],
  );

/** APT-12: what the carrier entered for this state. Null means it has not entered a fee. */
const feeFor = async (ctx: Ctx, action: string, state: string): Promise<string | null> => {
  if (action === 'END') return null;
  const [row] = await ctx.tx.query<{ fee: string | null }>(
    `SELECT ${action === 'RENEW' ? 'renewal_fee' : 'appointment_fee'}::text AS fee FROM state_rule WHERE state = $1`,
    [state],
  );
  return row?.fee ?? null;
};

interface FilingRow {
  id: string;
  party_id: string;
  appointment_id: string | null;
  action: 'APPOINT' | 'RENEW' | 'END';
  state: string;
  line_of_authority: string;
  status: string;
  for_cause: boolean | null;
  reference: string | null;
  name: string;
  npn: string | null;
  company_code: string | null;
}

const lockFiling = async (ctx: Ctx, id: string): Promise<FilingRow> => {
  const [row] = await ctx.tx.query<FilingRow>(
    `SELECT f.*, p.name, p.npn, (SELECT naic FROM legal_entity WHERE id = f.entity_id) AS company_code
     FROM appointment_filing f JOIN party p ON p.id = f.party_id
     WHERE f.id = $1 FOR UPDATE OF f`,
    [id],
  );
  if (!row) throw notFound('That filing');
  return row;
};

/** Writes a state's answer onto the filing, the appointment and the task list together. */
const applyAnswer = async (ctx: Ctx, filing: FilingRow, answer: FilingAnswer): Promise<void> => {
  const { tx, today } = ctx;
  const accepted = answer.outcome === 'ACCEPTED';
  await tx.query(
    `UPDATE appointment_filing SET status = $2, reason = $3, reference = $4,
       decided_at = CASE WHEN $2 = 'SUBMITTED' THEN NULL ELSE now() END WHERE id = $1`,
    [filing.id, answer.outcome, answer.note, answer.reference],
  );
  if (filing.action === 'APPOINT') {
    await tx.query(
      `UPDATE appointment SET status = $2, effective_from = CASE WHEN $2 = 'ACTIVE' THEN $3::date END,
         renews_on = CASE WHEN $2 = 'ACTIVE' THEN $4::date END, reference = $5, note = $6 WHERE id = $1`,
      [
        filing.appointment_id,
        accepted ? 'ACTIVE' : answer.outcome === 'REJECTED' ? 'REJECTED' : 'PENDING',
        today,
        addMonths(today, 12),
        answer.reference,
        answer.note,
      ],
    );
  } else if (accepted && filing.action === 'RENEW') {
    await tx.query(
      `UPDATE appointment SET renews_on = (greatest(renews_on, $2::date) + interval '12 months')::date WHERE id = $1`,
      [filing.appointment_id, today],
    );
  }
  const names = { APPOINT: 'appointment', RENEW: 'renewal', END: 'termination' } as const;
  await audit(ctx, {
    action:
      answer.outcome === 'REJECTED'
        ? 'APPOINTMENT_REJECTED'
        : accepted && filing.action === 'APPOINT'
          ? 'APPOINTED'
          : `FILING_${answer.outcome}`,
    subject: ['party', filing.party_id],
    summary: `${filing.state} ${filing.line_of_authority.toLowerCase().replaceAll('_', ' ')} ${names[filing.action]}: ${answer.note}`,
    before: { status: filing.status },
    after: { status: answer.outcome },
  });
  if (answer.outcome === 'REJECTED') {
    await openWorkItem(ctx, {
      type: 'APPOINTMENT',
      title: `${filing.state} rejected ${filing.name}'s ${names[filing.action]}`,
      detail: answer.note,
      subject: ['appointment_filing', filing.id],
      blocksProducer: filing.action === 'APPOINT',
    });
  } else if (accepted) {
    await closeWorkItem(ctx, 'APPOINTMENT', filing.id, 'Accepted');
  }
};

/** The service failed. The request stays a draft, and never looks sent or accepted. */
const notSent = async (
  ctx: Ctx,
  filing: FilingRow,
  failure: ServiceDown,
): Promise<FilingOutcome> => {
  const reason = failure.unsure
    ? `No answer came in time, so ${filing.state} may already have it. Check with the state before you send it again.`
    : 'Not sent. The filing service did not answer. We try again by ourselves.';
  await ctx.tx.query(
    `UPDATE appointment_filing SET status = 'DRAFT', reason = $2, unsure = $3, submitted_at = NULL WHERE id = $1`,
    [filing.id, reason, failure.unsure],
  );
  await openWorkItem(ctx, {
    type: 'APPOINTMENT',
    title: `${filing.state} filing not sent: ${filing.name}`,
    detail: reason,
    subject: ['appointment_filing', filing.id],
    blocksProducer: filing.action === 'APPOINT',
  });
  await audit(ctx, {
    action: 'FILING_NOT_SENT',
    subject: ['party', filing.party_id],
    summary: `${filing.state}: ${reason}`,
  });
  return { filed: false, reason };
};

/** Sends what an outage held back. A request the state may already have is left to a person. */
export const sendUnsentFilings = async (
  ctx: Ctx,
  ports: Ports,
): Promise<{ readonly sent: number; readonly waiting: number }> => {
  const waiting = await ctx.tx.query<{ id: string; unsure: boolean }>(
    "SELECT id, unsure FROM appointment_filing WHERE status = 'DRAFT' AND tries > 0 ORDER BY due_on",
  );
  let sent = 0;
  for (const { id, unsure } of waiting) {
    if (unsure) continue;
    if ((await submitFiling(ctx, ports, id)).filed) sent += 1;
  }
  return { sent, waiting: waiting.length - sent };
};

/** Sends a draft, or sends a rejected request again. The filing keeps its one history. */
export const submitFiling = async (ctx: Ctx, ports: Ports, id: string): Promise<FilingOutcome> => {
  const filing = await lockFiling(ctx, id);
  if (filing.status !== 'DRAFT' && filing.status !== 'REJECTED')
    throw conflict('This request has already been sent.');
  if (!filing.npn) throw conflict(`${filing.name} has no NPN, which the state needs.`);
  await ctx.tx.query(
    'UPDATE appointment_filing SET tries = tries + 1, submitted_at = now(), unsure = false WHERE id = $1',
    [id],
  );
  const answer = await ports.appointments
    .file(
      {
        action: filing.action,
        npn: filing.npn,
        state: filing.state,
        lineOfAuthority: filing.line_of_authority,
        company: filing.company_code,
      },
      ctx.tx,
    )
    .catch((failure: unknown) => {
      if (failure instanceof ServiceDown) return failure;
      throw failure;
    });
  if (answer instanceof ServiceDown) return notSent(ctx, filing, answer);
  await applyAnswer(ctx, filing, answer);
  return { filed: answer.outcome !== 'REJECTED', reason: answer.note };
};

/** Drops a request that has not been accepted. */
export const withdrawFiling = async (ctx: Ctx, id: string): Promise<void> => {
  const filing = await lockFiling(ctx, id);
  if (!['DRAFT', 'REJECTED'].includes(filing.status))
    throw conflict('Only a draft or a rejected request can be withdrawn.');
  await ctx.tx.query('DELETE FROM appointment_filing WHERE id = $1', [id]);
  if (filing.action === 'APPOINT')
    await ctx.tx.query(
      "UPDATE appointment SET status = 'TERMINATED', ended_on = $2 WHERE id = $1",
      [filing.appointment_id, ctx.today],
    );
  await closeWorkItem(ctx, 'APPOINTMENT', id, 'Withdrawn');
  await audit(ctx, {
    action: 'FILING_WITHDRAWN',
    subject: ['party', filing.party_id],
    summary: `${filing.state}: request withdrawn`,
  });
};

/** Asks about every request a state had not answered. Part of the daily job. */
export const checkOpenFilings = async (ctx: Ctx, ports: Ports): Promise<number> => {
  const open = await ctx.tx.query<{ id: string }>(
    "SELECT id FROM appointment_filing WHERE status = 'SUBMITTED'",
  );
  let decided = 0;
  for (const { id } of open) {
    const filing = await lockFiling(ctx, id);
    const answer = await ports.appointments.check(filing.reference ?? '').catch(() => null);
    // No answer is not an acceptance. The request stays open and is asked about again.
    if (!answer || answer.outcome === 'SUBMITTED') continue;
    await applyAnswer(ctx, filing, answer);
    decided += 1;
  }
  return decided;
};

interface Plan {
  readonly allowed: boolean;
  readonly reason: string;
  readonly deadline: IsoDate | null;
  readonly fee: string | null;
}

/** Whether a request makes sense now, and what it should cost. Changes nothing. */
export const planAppointment = async (ctx: Ctx, request: AppointmentRequest): Promise<Plan> => {
  const { tx, today } = ctx;
  const no = (reason: string): Plan => ({ allowed: false, reason, deadline: null, fee: null });
  const [existing] = await tx.query<{ status: string }>(
    `SELECT status FROM appointment
     WHERE party_id = $1 AND state = $2 AND line_of_authority = $3 AND status IN ('PENDING', 'ACTIVE', 'REJECTED')
       AND ($4::uuid IS NULL OR entity_id IS NULL OR entity_id = $4)
     ORDER BY created_at DESC LIMIT 1`,
    [request.partyId, request.state, request.lineOfAuthority, request.entityId ?? null],
  );
  if (existing?.status === 'ACTIVE') return no(`Already appointed in ${request.state}.`);
  if (existing) return no(`A request for ${request.state} is already open. See Filings.`);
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
  if (!decision.file) return no(decision.reason);
  return {
    allowed: true,
    reason: decision.reason,
    deadline: decision.deadline,
    fee: await feeFor(ctx, 'APPOINT', request.state),
  };
};

/** APT-1 to APT-4. Returns why it did or did not file, in words a producer can read. */
export const requestAppointment = async (
  ctx: Ctx,
  ports: Ports,
  request: AppointmentRequest,
  draft = false,
): Promise<FilingOutcome> => {
  const plan = await planAppointment(ctx, request);
  if (!plan.allowed) return { filed: false, reason: plan.reason };
  const [appointment] = await ctx.tx.query<{ id: string }>(
    `INSERT INTO appointment (party_id, state, line_of_authority, status, file_by, entity_id)
     VALUES ($1, $2, $3, 'PENDING', $4, $5) RETURNING id`,
    [
      request.partyId,
      request.state,
      request.lineOfAuthority,
      plan.deadline,
      request.entityId ?? null,
    ],
  );
  const [filing] = await ctx.tx.query<{ id: string }>(
    `INSERT INTO appointment_filing (party_id, appointment_id, action, state, line_of_authority, status,
                                     fee, due_on, created_by, entity_id)
     VALUES ($1, $2, 'APPOINT', $3, $4, 'DRAFT', $5, $6, $7, $8) RETURNING id`,
    [
      request.partyId,
      appointment?.id,
      request.state,
      request.lineOfAuthority,
      plan.fee,
      plan.deadline,
      ctx.actor.name,
      request.entityId ?? null,
    ],
  );
  if (!filing) throw new Error('The filing was not saved');
  if (draft) {
    await audit(ctx, {
      action: 'FILING_DRAFTED',
      subject: ['party', request.partyId],
      summary: `${request.state}: draft appointment request`,
    });
    return { filed: false, reason: 'Saved as a draft.' };
  }
  return submitFiling(ctx, ports, filing.id);
};

const onAppointment = async (
  ctx: Ctx,
  ports: Ports,
  id: string,
  action: 'RENEW' | 'END',
  forCause: boolean | null,
): Promise<FilingOutcome> => {
  const [row] = await ctx.tx.query<{
    party_id: string;
    state: string;
    line: string;
    due: IsoDate | null;
    entity_id: string | null;
  }>(
    `SELECT party_id, state, line_of_authority AS line, renews_on AS due, entity_id FROM appointment
     WHERE id = $1 AND status = 'ACTIVE' FOR UPDATE`,
    [id],
  );
  if (!row) throw notFound('An active appointment');
  const [open] = await ctx.tx.query<{ id: string }>(
    `SELECT id FROM appointment_filing WHERE appointment_id = $1 AND action = $2 AND status <> 'ACCEPTED'`,
    [id, action],
  );
  if (open) return { filed: false, reason: 'A request is already open. See Filings.' };
  const [filing] = await ctx.tx.query<{ id: string }>(
    `INSERT INTO appointment_filing (party_id, appointment_id, action, state, line_of_authority, status,
                                     fee, due_on, for_cause, created_by, entity_id)
     VALUES ($1, $2, $3, $4, $5, 'DRAFT', $6, $7, $8, $9, $10) RETURNING id`,
    [
      row.party_id,
      id,
      action,
      row.state,
      row.line,
      await feeFor(ctx, action, row.state),
      action === 'RENEW' ? row.due : addMonths(ctx.today, 1),
      forCause,
      ctx.actor.name,
      row.entity_id,
    ],
  );
  return submitFiling(ctx, ports, filing?.id ?? '');
};

/** APT-8 to APT-10: ends future clearance at once. Pay already earned is not touched. */
export const terminateAppointment = async (
  ctx: Ctx,
  ports: Ports,
  id: string,
  input: { readonly forCause: boolean; readonly reason: string },
): Promise<FilingOutcome> => {
  const outcome = await onAppointment(ctx, ports, id, 'END', input.forCause);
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
  return outcome;
};

export type BulkRequest =
  | {
      readonly action: 'APPOINT';
      readonly partyIds: readonly string[];
      readonly state: string;
      readonly lineOfAuthority: string;
    }
  | { readonly action: 'RENEW'; readonly appointmentIds: readonly string[] }
  | {
      readonly action: 'END';
      readonly appointmentIds: readonly string[];
      readonly forCause: boolean;
      readonly reason: string;
    };

export interface BulkRow {
  readonly partyName: string;
  readonly state: string;
  readonly ok: boolean;
  readonly reason: string;
  readonly fee: string | null;
}

/** APT-11: several at once. A preview says what each one will do and cost, and sends nothing. */
export const bulkFile = async (
  ctx: Ctx,
  ports: Ports,
  request: BulkRequest,
  preview: boolean,
): Promise<BulkRow[]> => {
  const rows: BulkRow[] = [];
  if (request.action === 'APPOINT') {
    const parties = await ctx.tx.query<{ id: string; name: string }>(
      'SELECT id, name FROM party WHERE id = ANY($1) ORDER BY name',
      [request.partyIds],
    );
    for (const party of parties) {
      const one = {
        partyId: party.id,
        state: request.state,
        lineOfAuthority: request.lineOfAuthority,
        firstBusiness: true,
      };
      const plan = await planAppointment(ctx, one);
      const sent = preview || !plan.allowed ? null : await requestAppointment(ctx, ports, one);
      rows.push({
        partyName: party.name,
        state: request.state,
        ok: sent ? sent.filed : plan.allowed,
        reason: sent?.reason ?? plan.reason,
        fee: plan.fee,
      });
    }
    return rows;
  }
  const appointments = await ctx.tx.query<{
    id: string;
    name: string;
    state: string;
    status: string;
  }>(
    `SELECT a.id, p.name, a.state, a.status FROM appointment a JOIN party p ON p.id = a.party_id
     WHERE a.id = ANY($1) ORDER BY p.name, a.state`,
    [request.appointmentIds],
  );
  for (const item of appointments) {
    const fee = await feeFor(ctx, request.action, item.state);
    const base = { partyName: item.name, state: item.state, fee };
    if (item.status !== 'ACTIVE') {
      rows.push({ ...base, ok: false, reason: 'Not active, so there is nothing to do.' });
    } else if (preview) {
      rows.push({
        ...base,
        ok: true,
        reason:
          request.action === 'RENEW' ? 'Will be renewed for 12 months.' : 'Will be ended today.',
      });
    } else {
      try {
        const outcome =
          request.action === 'RENEW'
            ? await onAppointment(ctx, ports, item.id, 'RENEW', null)
            : await terminateAppointment(ctx, ports, item.id, request);
        rows.push({ ...base, ok: outcome.filed, reason: outcome.reason });
      } catch (error) {
        // A refusal belongs to its own row. Anything else must undo the whole batch.
        if (!(error instanceof AppError)) throw error;
        rows.push({ ...base, ok: false, reason: error.message });
      }
    }
  }
  return rows;
};
