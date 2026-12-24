import { type IsoDate, addDays, formatDate } from '@pmc/domain';
import { conflict, notFound } from '../http/errors.js';
import type { Ports } from '../ports/registry.js';
import { terminateAppointment } from './appointments.js';
import { vestingOn } from './agreements.js';
import { listAdvances } from './commissions.js';
import { type Ctx, audit } from './context.js';
import { sendMessage } from './messages.js';
import { openWorkItem } from './work-items.js';

export interface EndingPreview {
  readonly name: string;
  readonly endedOn: IsoDate | null;
  readonly appointments: { readonly state: string; readonly lineOfAuthority: string }[];
  readonly policies: number;
  readonly premium: string;
  readonly held: string;
  readonly waiting: string;
  readonly owed: string;
  /** The share of later commission kept, when the contract has a vesting scale. */
  readonly vesting: { readonly pct: number; readonly years: number; readonly hasScale: boolean };
  readonly agreements: string;
  /** Producers directly under them, who need a new upline. */
  readonly team: { readonly id: string; readonly name: string }[];
}

/** Everything that has to be settled when a producer leaves, before anyone confirms it. */
export const previewEnding = async (ctx: Ctx, partyId: string): Promise<EndingPreview> => {
  const [row] = await ctx.tx.query<Omit<EndingPreview, 'appointments' | 'team' | 'vesting'>>(
    `SELECT p.name, p.ended_on AS "endedOn",
            (SELECT count(*)::int FROM policy_holder h JOIN policy y ON y.id = h.policy_id
             WHERE h.party_id = p.id AND y.status = 'IN_FORCE') AS policies,
            (SELECT coalesce(sum(y.annual_premium * h.premium_pct / 100), 0)::numeric(14, 2)::text FROM policy_holder h
             JOIN policy y ON y.id = h.policy_id WHERE h.party_id = p.id AND y.status = 'IN_FORCE') AS premium,
            (SELECT coalesce(sum(amount), 0)::text FROM commission_line WHERE party_id = p.id AND status = 'HELD') AS held,
            (SELECT coalesce(sum(amount), 0)::text FROM commission_line WHERE party_id = p.id AND status = 'READY' AND run_id IS NULL) AS waiting,
            (SELECT coalesce(sum(advanced - repaid - recovered - written_off), 0)::text FROM advance_account WHERE party_id = p.id) AS owed,
            (SELECT coalesce(sum(amount), 0)::text FROM commission_line WHERE party_id = p.id
             AND kind IN ('LOAN', 'LOAN_REPAID', 'DRAW', 'DRAW_REPAID')) AS agreements
     FROM party p WHERE p.id = $1`,
    [partyId],
  );
  if (!row) throw notFound('That producer');
  return {
    ...row,
    vesting: await vestingOn(ctx, partyId, ctx.today, false),
    appointments: await ctx.tx.query(
      `SELECT state, line_of_authority AS "lineOfAuthority" FROM appointment WHERE party_id = $1 AND status = 'ACTIVE' ORDER BY state`,
      [partyId],
    ),
    team: await ctx.tx.query(
      `SELECT DISTINCT p.id, p.name FROM hierarchy_link h JOIN party p ON p.id = h.lower_id
       WHERE h.upper_id = $1 AND h.kind = 'COMPENSATION' AND (h.effective_to IS NULL OR h.effective_to >= $2) ORDER BY p.name`,
      [partyId, ctx.today],
    ),
  };
};

/** CON-8: ends a contract on a day. Nothing already earned or recorded is touched. */
export const endContract = async (
  ctx: Ctx,
  ports: Ports,
  partyId: string,
  input: {
    readonly endsOn: IsoDate;
    readonly reason: string;
    readonly forCause: boolean;
    readonly renewals: 'KEEP' | 'STOP';
  },
): Promise<void> => {
  const [party] = await ctx.tx.query<{ status: string; ended_on: IsoDate | null }>(
    'SELECT status, ended_on FROM party WHERE id = $1 FOR UPDATE',
    [partyId],
  );
  if (!party) throw notFound('That producer');
  if (party.status !== 'ACTIVE' || party.ended_on)
    throw conflict('This contract has already ended, or is set to end.');
  const [contract] = await ctx.tx.query<{ id: string; effective_from: IsoDate }>(
    'SELECT id, effective_from FROM contract WHERE party_id = $1 AND effective_to IS NULL',
    [partyId],
  );
  if (contract && contract.effective_from > input.endsOn)
    throw conflict(
      `The contract starts on ${formatDate(contract.effective_from)}. Choose a later day.`,
    );
  if (contract) {
    await ctx.tx.query('UPDATE contract SET effective_to = $2 WHERE id = $1', [
      contract.id,
      input.endsOn,
    ]);
  }
  const vesting = await vestingOn(ctx, partyId, input.endsOn, input.forCause);
  await ctx.tx.query(
    `UPDATE party SET vested_pct = $6, ended_on = $2, ended_reason = $3, ended_for_cause = $4, renewals_end_on = $5 WHERE id = $1`,
    [
      partyId,
      input.endsOn,
      input.reason,
      input.forCause,
      input.renewals === 'STOP' ? input.endsOn : null,
      vesting.pct,
    ],
  );
  await audit(ctx, {
    action: 'CONTRACT_ENDED',
    subject: ['party', partyId],
    summary: `Contract ends ${formatDate(input.endsOn)}${input.forCause ? ', for cause' : ''}: ${input.reason}. Renewals ${input.renewals === 'STOP' ? 'stop that day' : vesting.pct < 100 ? `are paid at the vested ${vesting.pct}%` : 'are still paid'}.`,
    before: { status: party.status },
    after: input,
  });
  await sendMessage(ctx, ports, {
    partyId,
    subject: `Your contract ends on ${formatDate(input.endsOn)}`,
    body: 'You can still sign in to see your statements, documents and any balance.',
  });
  await finishEndings(ctx, ports);
};

/** Closes everyone whose last day has passed. The daily job calls it, so a future date just works. */
export const finishEndings = async (ctx: Ctx, ports: Ports): Promise<number> => {
  const due = await ctx.tx.query<{
    id: string;
    name: string;
    ended_reason: string;
    ended_for_cause: boolean;
  }>(
    `SELECT id, name, ended_reason, ended_for_cause FROM party WHERE status = 'ACTIVE' AND ended_on <= $1`,
    [ctx.today],
  );
  for (const party of due) {
    const appointments = await ctx.tx.query<{ id: string }>(
      "SELECT id FROM appointment WHERE party_id = $1 AND status = 'ACTIVE'",
      [party.id],
    );
    for (const { id } of appointments) {
      await terminateAppointment(ctx, ports, id, {
        forCause: party.ended_for_cause,
        reason: party.ended_reason,
      });
    }
    await ctx.tx.query(
      "UPDATE selling_authority SET status = 'ENDED', decided_at = now() WHERE party_id = $1 AND status <> 'ENDED'",
      [party.id],
    );
    await ctx.tx.query("UPDATE party SET status = 'TERMINATED' WHERE id = $1", [party.id]);
    const { policies, team } = await previewEnding(ctx, party.id);
    const owed = (await listAdvances(ctx, party.id)).length;
    const left = [
      policies > 0 && `${policies} policies in force are still in their name.`,
      team.length > 0 && `${team.map((person) => person.name).join(', ')} still need a new upline.`,
      owed > 0 && 'They still owe an advance.',
    ].filter(Boolean);
    if (left.length > 0) {
      await openWorkItem(ctx, {
        type: 'SETUP',
        title: `Finish closing ${party.name}`,
        detail: left.join(' '),
        subject: ['party', party.id],
        dueInDays: 5,
      });
    }
    await audit(ctx, {
      action: 'PRODUCER_CLOSED',
      subject: ['party', party.id],
      summary: `${appointments.length} appointments ended. The portal now shows pay and documents only.`,
    });
  }
  return due.length;
};

/** Takes back an ending that has not happened yet. */
export const cancelEnding = async (ctx: Ctx, partyId: string): Promise<void> => {
  const [party] = await ctx.tx.query<{ ended_on: IsoDate }>(
    "SELECT ended_on FROM party WHERE id = $1 AND status = 'ACTIVE' AND ended_on > $2",
    [partyId, ctx.today],
  );
  if (!party) throw conflict('Only an ending in the future can be cancelled.');
  await ctx.tx.query(
    'UPDATE contract SET effective_to = NULL WHERE party_id = $1 AND effective_to = $2',
    [partyId, party.ended_on],
  );
  await ctx.tx.query(
    `UPDATE party SET ended_on = NULL, ended_reason = NULL, ended_for_cause = NULL, vested_pct = NULL, renewals_end_on = NULL WHERE id = $1`,
    [partyId],
  );
  await audit(ctx, {
    action: 'ENDING_CANCELLED',
    subject: ['party', partyId],
    summary: `The contract no longer ends on ${formatDate(party.ended_on)}. It runs on from ${formatDate(addDays(party.ended_on, 1))}.`,
  });
};
