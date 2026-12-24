import { addDays, formatDate, isWarningDay } from '@pmc/domain';
import { conflict, notFound } from '../http/errors.js';
import type { Ports, RegistryRecord } from '../ports/registry.js';
import { checkOpenFilings, sendUnsentFilings } from './appointments.js';
import { retryHeldFor } from './commissions.js';
import { type Ctx, audit } from './context.js';
import { finishEndings } from './ending.js';
import { sendMessage, sendWaitingMessages } from './messages.js';
import { payProgramsDue } from './incentives.js';
import { catchMissed } from './just-in-time.js';
import { sendRegistryUpdates } from './person-record.js';
import { lookUpAllTraining, screenWaiting, settleConditions } from './onboarding.js';
import { loadParameters } from './parameters.js';
import { closeWorkItem, openWorkItem } from './work-items.js';

interface LicenseRow {
  id: string;
  state: string;
  line_of_authority: string;
  status: 'ACTIVE' | 'LAPSED';
  expires_on: string;
  number: string;
}

export interface SyncResult {
  readonly partyId: string;
  readonly name: string;
  readonly ok: boolean;
  readonly changes: readonly string[];
  readonly problem: string | null;
}

const authority = (code: string): string => code.toLowerCase().replaceAll('_', ' ');

/** LIC-8, LIC-9: brings one producer in line with the license source and records what changed. */
export const syncProducer = async (
  ctx: Ctx,
  ports: Ports,
  partyId: string,
): Promise<SyncResult> => {
  const { tx, today } = ctx;
  const [party] = await tx.query<{ name: string; npn: string | null }>(
    'SELECT name, npn FROM party WHERE id = $1 FOR UPDATE',
    [partyId],
  );
  if (!party) throw notFound('That producer');
  let record: RegistryRecord | null = null;
  let problem = party.npn ? null : 'There is no NPN to look up.';
  if (party.npn) {
    try {
      record = await ports.registry.find(party.npn, tx);
      if (!record) problem = `${ports.registry.source} does not know NPN ${party.npn}.`;
    } catch (error) {
      problem = error instanceof Error ? error.message : 'The license service did not answer.';
    }
  }
  if (!record) {
    // The last known licenses stay in use, clearly marked (LIC-6).
    await tx.query('UPDATE party SET sync_problem = $2 WHERE id = $1', [partyId, problem]);
    await openWorkItem(ctx, {
      type: 'SYNC_FAILED',
      title: `License sync failed: ${party.name}`,
      detail: problem ?? '',
      subject: ['party', partyId],
    });
    return { partyId, name: party.name, ok: false, changes: [], problem };
  }

  const before = await tx.query<LicenseRow>('SELECT * FROM license WHERE party_id = $1', [partyId]);
  const keyOf = (state: string, line: string): string => `${state}:${line}`;
  const known = new Map(before.map((row) => [keyOf(row.state, row.line_of_authority), row]));
  const changes: { text: string; before: object | null; after: object | null }[] = [];
  const lost: string[] = [];
  for (const license of record.licenses) {
    const key = keyOf(license.state, license.lineOfAuthority);
    const old = known.get(key);
    known.delete(key);
    const name = `${license.state} ${authority(license.lineOfAuthority)}`;
    const status = license.expiresOn < today ? 'LAPSED' : license.status;
    if (
      old &&
      old.status === status &&
      old.expires_on === license.expiresOn &&
      old.number === license.number
    ) {
      continue;
    }
    await tx.query(
      `INSERT INTO license (party_id, state, number, line_of_authority, status, effective_from, expires_on)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (tenant_id, party_id, state, line_of_authority) DO UPDATE SET number = EXCLUDED.number,
         status = EXCLUDED.status, effective_from = EXCLUDED.effective_from, expires_on = EXCLUDED.expires_on`,
      [
        partyId,
        license.state,
        license.number,
        license.lineOfAuthority,
        status,
        license.effectiveFrom,
        license.expiresOn,
      ],
    );
    if (old?.status === 'ACTIVE' && status === 'LAPSED') lost.push(name);
    changes.push({
      text: !old
        ? `${name} license added`
        : old.status !== status
          ? `${name} license ${status === 'ACTIVE' ? 'active again' : 'no longer active'}`
          : `${name} license now runs to ${formatDate(license.expiresOn)}`,
      before: old ? { status: old.status, expiresOn: old.expires_on, number: old.number } : null,
      after: { status, expiresOn: license.expiresOn, number: license.number },
    });
  }
  // On file here but gone from the source.
  for (const old of known.values()) {
    if (old.status === 'LAPSED') continue;
    const name = `${old.state} ${authority(old.line_of_authority)}`;
    await tx.query("UPDATE license SET status = 'LAPSED' WHERE id = $1", [old.id]);
    lost.push(name);
    changes.push({
      text: `${name} license no longer listed`,
      before: { status: old.status },
      after: { status: 'LAPSED' },
    });
  }
  for (const item of record.appointments ?? []) {
    if (item.status !== 'TERMINATED') continue;
    const [ended] = await tx.query(
      `UPDATE appointment SET status = 'TERMINATED', ended_on = $4, note = 'Ended by the state'
       WHERE party_id = $1 AND state = $2 AND line_of_authority = $3 AND status = 'ACTIVE' RETURNING id`,
      [partyId, item.state, item.lineOfAuthority, today],
    );
    if (ended) {
      changes.push({
        text: `${item.state} ${authority(item.lineOfAuthority)} appointment ended by the state`,
        before: { status: 'ACTIVE' },
        after: { status: 'TERMINATED' },
      });
    }
  }
  await recordActions(ctx, partyId, party.name, record.regulatoryActions);
  await tx.query(
    'UPDATE party SET synced_at = now(), sync_source = $2, sync_problem = NULL WHERE id = $1',
    [partyId, ports.registry.source],
  );
  await tx.query('UPDATE license SET checked_at = now() WHERE party_id = $1', [partyId]);
  await closeWorkItem(ctx, 'SYNC_FAILED', partyId, 'Synced');
  for (const change of changes) {
    await audit(ctx, {
      action: 'LICENSE_CHANGED',
      subject: ['party', partyId],
      summary: `${change.text}. Source: ${ports.registry.source}`,
      before: change.before,
      after: change.after,
    });
  }
  if (lost.length > 0) {
    await openWorkItem(ctx, {
      type: 'LICENSE_LOST',
      title: `License lost: ${party.name}`,
      detail: `${lost.join(', ')}. They cannot sell there, and commission on new sales is held.`,
      subject: ['party', partyId],
      blocksProducer: true,
    });
  } else {
    const [stillLost] = await tx.query(
      `SELECT 1 FROM license l JOIN appointment a ON a.party_id = l.party_id AND a.state = l.state
         AND a.line_of_authority = l.line_of_authority AND a.status = 'ACTIVE'
       WHERE l.party_id = $1 AND l.status = 'LAPSED'`,
      [partyId],
    );
    if (changes.length > 0) await retryHeldFor(ctx, partyId);
    if (!stillLost) await closeWorkItem(ctx, 'LICENSE_LOST', partyId, 'Active again');
  }
  return {
    partyId,
    name: party.name,
    ok: true,
    changes: changes.map((change) => change.text),
    problem: null,
  };
};

/** A regulatory action is a finding until a person decides it. Seen before means no new task. */
const recordActions = async (
  ctx: Ctx,
  partyId: string,
  name: string,
  actions: readonly string[],
): Promise<void> => {
  if (actions.length === 0) return;
  const [seen] = await ctx.tx.query<{ found: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM audit_event WHERE subject_type = 'party' AND subject_id = $1
       AND action = 'REGULATORY_ACTION' AND after = $2::jsonb) AS found`,
    [partyId, JSON.stringify(actions)],
  );
  if (seen?.found) return;
  const detail = actions.join('; ');
  await ctx.tx.query(
    `INSERT INTO credential_check (party_id, kind, result, detail) VALUES ($1, 'BACKGROUND', 'REVIEW', $2)
     ON CONFLICT (tenant_id, party_id, kind)
     DO UPDATE SET result = 'REVIEW', detail = EXCLUDED.detail, updated_at = now()`,
    [partyId, detail],
  );
  await audit(ctx, {
    action: 'REGULATORY_ACTION',
    subject: ['party', partyId],
    summary: 'A regulatory action was reported',
    after: actions,
  });
  await openWorkItem(ctx, {
    type: 'COMPLIANCE_REVIEW',
    title: `Regulatory action: ${name}`,
    detail,
    subject: ['party', partyId],
    blocksProducer: true,
  });
};

export const syncMany = async (
  ctx: Ctx,
  ports: Ports,
  partyIds: readonly string[] | null,
): Promise<SyncResult[]> => {
  const parties = await ctx.tx.query<{ id: string }>(
    `SELECT id FROM party WHERE status <> 'TERMINATED' AND npn IS NOT NULL
       AND ($1::uuid[] IS NULL OR id = ANY($1)) ORDER BY name`,
    [partyIds],
  );
  const results: SyncResult[] = [];
  for (const party of parties) results.push(await syncProducer(ctx, ports, party.id));
  return results;
};

export interface Expiry {
  readonly kind: 'LICENSE' | 'APPOINTMENT' | 'INSURANCE' | 'DOCUMENT';
  readonly partyId: string;
  readonly partyName: string;
  readonly state: string | null;
  readonly detail: string;
  readonly expiresOn: string;
  readonly appointmentId: string | null;
}

/** LIC-10: everything that runs out soon. The window is the longest warning set in Limits. */
export const listExpiries = async (
  ctx: Ctx,
  options: { readonly partyId?: string; readonly days?: number } = {},
): Promise<Expiry[]> => {
  const days = options.days ?? Math.max(...(await loadParameters(ctx)).license_warning_days);
  return ctx.tx.query<Expiry>(
    `SELECT x.kind, x.party_id AS "partyId", p.name AS "partyName", x.state, x.detail,
            x.expires_on AS "expiresOn", x.appointment_id AS "appointmentId"
     FROM (
       SELECT 'LICENSE' AS kind, party_id, state, line_of_authority AS detail, expires_on, NULL::uuid AS appointment_id
         FROM license WHERE status = 'ACTIVE'
       UNION ALL SELECT 'APPOINTMENT', party_id, state, line_of_authority, renews_on, id
         FROM appointment WHERE status = 'ACTIVE' AND renews_on IS NOT NULL
       UNION ALL SELECT 'INSURANCE', party_id, NULL, detail, expires_on, NULL
         FROM credential_check WHERE kind = 'INSURANCE' AND expires_on IS NOT NULL
       UNION ALL SELECT 'DOCUMENT', party_id, NULL, name, expires_on, NULL
         FROM document WHERE status = 'ACCEPTED' AND kind <> 'INSURANCE' AND expires_on IS NOT NULL
     ) x JOIN party p ON p.id = x.party_id
     WHERE x.expires_on <= $1 AND p.status <> 'TERMINATED' AND ($2::uuid IS NULL OR x.party_id = $2)
     ORDER BY x.expires_on, p.name`,
    [addDays(ctx.today, days), options.partyId ?? null],
  );
};

const EXPIRY_NAMES = {
  LICENSE: 'license',
  APPOINTMENT: 'appointment',
  INSURANCE: 'errors and omissions cover',
  DOCUMENT: 'document',
} as const;

/** The daily job for one carrier. Asking twice on one day does nothing the second time. */
export const runDaily = async (
  ctx: Ctx,
  ports: Ports,
  again = false,
): Promise<{ readonly ran: boolean; readonly summary: string }> => {
  const [claimed] = await ctx.tx.query(
    `INSERT INTO job_run (job, ran_on, result) VALUES ('DAILY', $1, '{}')
     ON CONFLICT (tenant_id, job, ran_on) DO ${again ? 'UPDATE SET finished_at = now()' : 'NOTHING'} RETURNING job`,
    [ctx.today],
  );
  if (!claimed) return { ran: false, summary: 'Already done today.' };
  const synced = await syncMany(ctx, ports, null);
  // What an outage held back goes first, so a new problem is not mixed with an old one.
  await screenWaiting(ctx, ports);
  const courses = await lookUpAllTraining(ctx, ports);
  await sendRegistryUpdates(ctx, ports);
  await settleConditions(ctx);
  await sendUnsentFilings(ctx, ports);
  await sendWaitingMessages(ctx, ports);
  const decided = await checkOpenFilings(ctx, ports);
  await finishEndings(ctx, ports);
  await catchMissed(ctx);
  const bonuses = await payProgramsDue(ctx);
  const { license_warning_days: warningDays } = await loadParameters(ctx);
  let warned = 0;
  for (const item of await listExpiries(ctx)) {
    if (item.kind === 'APPOINTMENT') continue; // The carrier renews these, not the producer.
    if (!isWarningDay(ctx.today, item.expiresOn, warningDays)) continue;
    const what = `${item.state ? `${item.state} ` : ''}${EXPIRY_NAMES[item.kind]}`;
    const sent = await sendMessage(ctx, ports, {
      partyId: item.partyId,
      subject: `Your ${what} ends on ${formatDate(item.expiresOn)}`,
      body: `Renew it before ${formatDate(item.expiresOn)} so you can keep selling and being paid.`,
      onceKey: `${item.partyId}:${item.kind}:${item.state ?? item.detail}:${item.expiresOn}:${ctx.today}`,
    });
    if (sent) warned += 1;
  }
  const changed = synced.filter((item) => item.changes.length > 0).length;
  const failed = synced.filter((item) => !item.ok).length;
  const summary = `${synced.length} producers checked, ${changed} changed, ${failed} failed. ${decided} filings decided. ${warned} expiry emails.${courses > 0 ? ` ${courses} courses confirmed.` : ''}${bonuses > 0 ? ` ${bonuses} bonus payments posted.` : ''}`;
  await ctx.tx.query(
    "UPDATE job_run SET result = $2, finished_at = now() WHERE job = 'DAILY' AND ran_on = $1",
    [ctx.today, JSON.stringify({ summary })],
  );
  await audit(ctx, { action: 'DAILY_CHECK', subject: ['job', ctx.today], summary });
  return { ran: true, summary };
};

export type Simulation =
  | { readonly action: 'EXPIRE'; readonly state: string }
  | { readonly action: 'RESTORE' }
  | { readonly action: 'FAIL_SYNC'; readonly on: boolean }
  | { readonly action: 'REGULATORY_ACTION'; readonly text: string }
  | { readonly action: 'FILING'; readonly answer: 'ACCEPT' | 'REJECT' | 'WAIT' };

/** Demo only: changes what the simulator will answer. The producer changes at the next sync. */
export const simulate = async (
  ctx: Ctx,
  ports: Ports,
  partyId: string,
  change: Simulation,
): Promise<void> => {
  const [tenant] = await ctx.tx.query<{ demo: boolean }>(
    'SELECT uses_sample_data AS demo FROM tenant',
  );
  if (!ports.registry.simulated || !tenant?.demo)
    throw conflict('Only a demo carrier can use the simulator.');
  const [party] = await ctx.tx.query<{ npn: string | null }>(
    'SELECT npn FROM party WHERE id = $1',
    [partyId],
  );
  if (!party?.npn) throw notFound('A producer with an NPN');
  const set = (sql: string, params: readonly unknown[]): Promise<unknown> =>
    ctx.tx.query(`UPDATE simulated_registry SET ${sql} WHERE npn = $1`, [party.npn, ...params]);
  if (change.action === 'FAIL_SYNC') {
    await ctx.tx.query(
      'INSERT INTO simulated_registry (npn) VALUES ($1) ON CONFLICT (tenant_id, npn) DO NOTHING',
      [party.npn],
    );
    await set('failing = $2', [change.on]);
  } else {
    await set('failing = false', []);
    const record = await ports.registry.find(party.npn, ctx.tx);
    if (!record) throw conflict('The simulator does not know this NPN.');
    switch (change.action) {
      case 'EXPIRE':
        await set('record = $2', [
          JSON.stringify({
            ...record,
            licenses: record.licenses.map((license) =>
              license.state === change.state
                ? { ...license, status: 'LAPSED', expiresOn: addDays(ctx.today, -1) }
                : license,
            ),
          }),
        ]);
        break;
      case 'RESTORE':
        await set("filing = 'ACCEPT', record = $2", [
          JSON.stringify({
            ...record,
            licenses: record.licenses.map((license) =>
              license.expiresOn < ctx.today
                ? { ...license, status: 'ACTIVE', expiresOn: addDays(ctx.today, 730) }
                : license,
            ),
          }),
        ]);
        break;
      case 'REGULATORY_ACTION':
        await set('record = $2', [
          JSON.stringify({
            ...record,
            regulatoryActions: [...record.regulatoryActions, change.text],
          }),
        ]);
        break;
      case 'FILING':
        await set('filing = $2', [change.answer]);
        break;
    }
  }
  await audit(ctx, {
    action: 'SIMULATOR_CHANGED',
    subject: ['party', partyId],
    summary: `Simulator: ${change.action.toLowerCase().replaceAll('_', ' ')}`,
    after: change,
  });
};
