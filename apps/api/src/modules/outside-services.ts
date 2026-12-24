import { conflict } from '../http/errors.js';
import { SERVICE_NAMES, type ServiceKey, type ServiceMonitor } from '../ports/guard.js';
import type { Ports } from '../ports/registry.js';
import { checkOpenFilings, sendUnsentFilings } from './appointments.js';
import type { Ctx } from './context.js';
import { sendWaitingMessages } from './messages.js';
import { lookUpAllTraining, screenWaiting } from './onboarding.js';
import { sendRegistryUpdates } from './person-record.js';
import { syncMany } from './sync.js';

export interface OutsideService {
  readonly key: ServiceKey;
  readonly name: string;
  readonly about: string;
  readonly simulated: boolean;
  readonly state: 'WORKING' | 'DOWN' | 'UNUSED';
  readonly lastSuccessAt: string | null;
  readonly lastFailureAt: string | null;
  readonly problem: string;
  /** What this carrier's work is waiting for, and what people can do until it answers. */
  readonly waiting: number;
  readonly meanwhile: string;
  readonly pretending: string | null;
}

const ABOUT: Record<ServiceKey, { readonly about: string; readonly meanwhile: string }> = {
  registry: {
    about: 'Licenses, appointments and regulatory actions, such as NIPR',
    meanwhile:
      'The last known licenses stay in use, with their date. A new applicant cannot be approved until theirs are found.',
  },
  appointments: {
    about: 'Sends appointments, renewals and endings to the states',
    meanwhile:
      'Requests wait under State filings. If a state deadline is near, file on the state’s own site and note it.',
  },
  screening: {
    about: 'Screens each applicant',
    meanwhile: 'Applicants can finish their part. Nobody is approved without a clear result.',
  },
  vault: {
    about: 'Keeps full account numbers, so this system never does',
    meanwhile: 'New bank accounts cannot be added. Accounts on file keep being paid.',
  },
  training: {
    about: 'Confirms courses and hours by NPN, such as RegEd, Kaplan and LIMRA',
    meanwhile: 'Producers can add a certificate, and a person checks it.',
  },
  businesses: {
    about: 'Finds an agency’s registered name and address from its tax ID',
    meanwhile: 'Agencies type their details, and a person checks them.',
  },
  mail: {
    about: 'Invitations, reminders and messages to producers',
    meanwhile: 'Messages wait here and go out once it answers. Call anyone who cannot wait.',
  },
};

const isSimulated = (ports: Ports, key: ServiceKey): boolean =>
  key === 'screening' ? ports.screening.simulated : ports[key].simulated;

export const listServices = async (
  ctx: Ctx,
  ports: Ports,
  monitor: ServiceMonitor,
): Promise<OutsideService[]> => {
  const health = new Map((await monitor.health()).map((row) => [row.key, row]));
  const [waiting] = await ctx.tx.query<Partial<Record<ServiceKey, number>>>(
    `SELECT (SELECT count(*)::int FROM party WHERE sync_problem IS NOT NULL)
         + (SELECT count(*)::int FROM registry_update WHERE status = 'WAITING') AS registry,
       (SELECT count(*)::int FROM appointment_filing WHERE status = 'SUBMITTED' OR (status = 'DRAFT' AND tries > 0)) AS appointments,
       (SELECT count(DISTINCT party_id)::int FROM credential_check WHERE kind = 'BACKGROUND' AND result = 'PENDING') AS screening,
       (SELECT count(*)::int FROM message WHERE status = 'WAITING') AS mail`,
  );
  return (Object.keys(SERVICE_NAMES) as ServiceKey[]).map((key) => {
    const row = health.get(key);
    return {
      key,
      name: SERVICE_NAMES[key],
      ...ABOUT[key],
      simulated: isSimulated(ports, key),
      state: !row ? 'UNUSED' : row.failuresInARow > 0 ? 'DOWN' : 'WORKING',
      lastSuccessAt: row?.lastSuccessAt ?? null,
      lastFailureAt: row?.lastFailureAt ?? null,
      problem: row && row.failuresInARow > 0 ? row.lastProblem : '',
      waiting: waiting?.[key] ?? 0,
      pretending: monitor.pretending(key),
    };
  });
};

/** Tries everything that was waiting for one service. Returns what happened, in words. */
export const retryService = async (ctx: Ctx, ports: Ports, key: ServiceKey): Promise<string> => {
  const count = (done: number, what: string): string => `${done} ${what}${done === 1 ? '' : 's'}`;
  switch (key) {
    case 'registry': {
      const waiting = await ctx.tx.query<{ id: string }>(
        'SELECT id FROM party WHERE sync_problem IS NOT NULL ORDER BY name LIMIT 500',
      );
      const ids = waiting.map((row) => row.id);
      const told = await sendRegistryUpdates(ctx, ports);
      if (ids.length === 0)
        return told > 0 ? `${count(told, 'contact change')} sent.` : 'Nothing is waiting for it.';
      const results = await syncMany(ctx, ports, ids);
      return `${count(results.filter((item) => item.ok).length, 'producer')} looked up. ${results.filter((item) => !item.ok).length} still waiting.`;
    }
    case 'appointments': {
      const { sent, waiting } = await sendUnsentFilings(ctx, ports);
      return `${count(sent, 'filing')} sent, ${await checkOpenFilings(ctx, ports)} decided. ${waiting} still waiting.`;
    }
    case 'screening': {
      const { done, waiting } = await screenWaiting(ctx, ports);
      return `${count(done, 'applicant')} screened. ${waiting} still waiting.`;
    }
    case 'training':
      return `${count(await lookUpAllTraining(ctx, ports), 'course')} confirmed.`;
    case 'mail': {
      const { sent, waiting } = await sendWaitingMessages(ctx, ports);
      return `${count(sent, 'message')} sent. ${waiting} still waiting.`;
    }
    case 'vault':
    case 'businesses':
      throw conflict('Nothing waits for this service. Try the step again on its own page.');
  }
};
