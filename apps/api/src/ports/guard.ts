import type { Database } from '../db/database.js';
import { AppError } from '../http/errors.js';
import type { Ports } from './registry.js';

export const SERVICE_NAMES = {
  registry: 'Producer licenses',
  appointments: 'State filings',
  screening: 'Background and sanctions checks',
  vault: 'Bank accounts',
  training: 'Training',
  businesses: 'Business registry',
  mail: 'Email',
} as const;
export type ServiceKey = keyof typeof SERVICE_NAMES;

/** An outside service failed. Nothing it was asked about may count as passed. */
export class ServiceDown extends AppError {
  constructor(
    readonly service: ServiceKey,
    /** True when it did not answer in time, so it may still have received what was sent. */
    readonly unsure: boolean,
    problem: string,
  ) {
    super(503, 'SERVICE_DOWN', `${SERVICE_NAMES[service]}: ${problem}`);
  }
}

interface Health {
  readonly key: ServiceKey;
  readonly lastSuccessAt: string | null;
  readonly lastFailureAt: string | null;
  readonly lastProblem: string;
  readonly failuresInARow: number;
}

export interface Limits {
  readonly timeoutMs: number;
  readonly retryWaitMs: number;
  /** After this many failures in a row, calls are refused at once for a while. */
  readonly failuresToPause: number;
  readonly pauseMs: number;
}
const LIMITS: Limits = { timeoutMs: 8_000, retryWaitMs: 400, failuresToPause: 5, pauseMs: 30_000 };

export type Pretend = 'DOWN' | 'SLOW' | null;

export interface ServiceMonitor {
  readonly health: () => Promise<Health[]>;
  /** For demos: makes a simulator fail or hang on purpose. */
  readonly pretend: (key: ServiceKey, how: Pretend) => void;
  readonly pretending: (key: ServiceKey) => Pretend;
}

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/**
 * FIX-13: puts one guard in front of every outside service: a time limit, a second try where asking
 * twice is safe, a pause when a service keeps failing, and a record of when it last answered.
 * A real adapter gets all of this without any code of its own.
 */
export const guardPorts = (
  ports: Ports,
  db: Database,
  limits: Limits = LIMITS,
): { readonly ports: Ports; readonly monitor: ServiceMonitor } => {
  const pretending = new Map<ServiceKey, Pretend>();
  const state = new Map<ServiceKey, { failures: number; pausedUntil: number; savedAt: number }>();
  let saving: Promise<unknown> = Promise.resolve();
  /** Written outside the caller's transaction, so a failure is on record even when that rolls back. */
  const save = (key: ServiceKey, problem: string | null): void => {
    saving = saving
      .then(() =>
        db.system((tx) =>
          tx.query(
            problem === null
              ? `INSERT INTO outside_service (key, last_success_at) VALUES ($1, now())
                 ON CONFLICT (key) DO UPDATE SET last_success_at = now(), failures_in_a_row = 0`
              : `INSERT INTO outside_service (key, last_failure_at, last_problem, failures_in_a_row) VALUES ($1, now(), $2, 1)
                 ON CONFLICT (key) DO UPDATE SET last_failure_at = now(), last_problem = $2,
                   failures_in_a_row = outside_service.failures_in_a_row + 1`,
            problem === null ? [key] : [key, problem],
          ),
        ),
      )
      .catch(() => undefined);
  };
  const succeeded = (key: ServiceKey): void => {
    const now = Date.now();
    const before = state.get(key);
    // A busy sync would write the same line thousands of times. Once every few seconds is enough.
    if (before && before.failures === 0 && now - before.savedAt < 5_000) return;
    state.set(key, { failures: 0, pausedUntil: 0, savedAt: now });
    save(key, null);
  };
  const failed = (key: ServiceKey, problem: string): void => {
    const failures = (state.get(key)?.failures ?? 0) + 1;
    const pausedUntil = failures >= limits.failuresToPause ? Date.now() + limits.pauseMs : 0;
    state.set(key, { failures, pausedUntil, savedAt: 0 });
    save(key, problem);
  };

  const once = async <T>(key: ServiceKey, work: () => Promise<T>): Promise<T> => {
    const how = pretending.get(key);
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new ServiceDown(key, true, 'The service did not answer in time.')),
        limits.timeoutMs,
      );
    });
    try {
      return await Promise.race([
        how === 'DOWN'
          ? Promise.reject(new Error('The service did not answer.'))
          : how === 'SLOW'
            ? new Promise<never>(() => undefined)
            : work(),
        late,
      ]);
    } finally {
      clearTimeout(timer);
    }
  };

  /** `again` is only for questions. Sending something twice could file or email it twice. */
  const call = async <T>(key: ServiceKey, again: boolean, work: () => Promise<T>): Promise<T> => {
    if ((state.get(key)?.pausedUntil ?? 0) > Date.now())
      throw new ServiceDown(
        key,
        false,
        'The service keeps failing. We try again in half a minute.',
      );
    for (let attempt = 1; ; attempt += 1) {
      try {
        const answer = await once(key, work);
        succeeded(key);
        return answer;
      } catch (error) {
        if (again && attempt < 2) {
          await wait(limits.retryWaitMs);
          continue;
        }
        const down =
          error instanceof ServiceDown
            ? error
            : new ServiceDown(
                key,
                false,
                error instanceof Error ? error.message : 'The service did not answer.',
              );
        failed(key, down.message.slice(SERVICE_NAMES[key].length + 2));
        throw down;
      }
    }
  };

  return {
    ports: {
      ...ports,
      registry: {
        ...ports.registry,
        find: (npn, scope) => call('registry', true, () => ports.registry.find(npn, scope)),
        updateContact: (npn, contact) =>
          call('registry', false, () => ports.registry.updateContact(npn, contact)),
      },
      appointments: {
        ...ports.appointments,
        file: (request, scope) =>
          call('appointments', false, () => ports.appointments.file(request, scope)),
        check: (reference) => call('appointments', true, () => ports.appointments.check(reference)),
      },
      screening: {
        ...ports.screening,
        order: (request) => call('screening', false, () => ports.screening.order(request)),
      },
      vault: {
        ...ports.vault,
        keep: (numbers) => call('vault', false, () => ports.vault.keep(numbers)),
      },
      training: {
        ...ports.training,
        completed: (npn) => call('training', true, () => ports.training.completed(npn)),
      },
      businesses: {
        ...ports.businesses,
        find: (taxId) => call('businesses', true, () => ports.businesses.find(taxId)),
      },
      mail: {
        ...ports.mail,
        send: (message) => call('mail', false, () => ports.mail.send(message)),
      },
    },
    monitor: {
      health: async () => {
        await saving;
        return db.system((tx) =>
          tx.query<Health>(
            `SELECT key, last_success_at::text AS "lastSuccessAt", last_failure_at::text AS "lastFailureAt",
                    last_problem AS "lastProblem", failures_in_a_row AS "failuresInARow" FROM outside_service`,
          ),
        );
      },
      pretend: (key, how) => {
        pretending.set(key, how);
        // Turning it back on ends the pause at once, so a demo does not wait.
        const before = state.get(key);
        if (how === null && before) state.set(key, { ...before, pausedUntil: 0 });
      },
      pretending: (key) => pretending.get(key) ?? null,
    },
  };
};
