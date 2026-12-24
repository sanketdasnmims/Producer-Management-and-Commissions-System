import type { Database } from './db/database.js';
import { runDaily } from './modules/sync.js';
import type { Ports } from './ports/registry.js';

const HOUR = 3_600_000;

/** Runs the daily job for every carrier. One carrier's problem never stops the others. */
export const runDailyForAll = async (
  db: Database,
  ports: Ports,
  today: string,
): Promise<{ readonly carrier: string; readonly summary: string }[]> => {
  const tenants = await db.system((tx) =>
    tx.query<{ id: string; name: string }>('SELECT id, name FROM tenant ORDER BY name'),
  );
  const results = [];
  for (const tenant of tenants) {
    try {
      const { summary } = await db.tenant(tenant.id, (tx) =>
        runDaily(
          {
            tx,
            today,
            via: 'SYSTEM',
            actor: { id: '', name: 'Daily check', partyId: null, role: 'OPERATIONS' },
          },
          ports,
        ),
      );
      results.push({ carrier: tenant.name, summary });
    } catch (error) {
      results.push({
        carrier: tenant.name,
        summary: `Failed: ${error instanceof Error ? error.message : 'unknown'}`,
      });
    }
  }
  return results;
};

/**
 * Asks every hour, and the database lets each day's job run once. So a server that was off at
 * night catches up, and two servers never do the same work twice.
 */
export const startDaily = (db: Database, ports: Ports, today: () => string): (() => void) => {
  let running = false;
  const check = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      for (const { carrier, summary } of await runDailyForAll(db, ports, today())) {
        if (summary.startsWith('Failed')) console.error(`Daily check, ${carrier}: ${summary}`);
      }
    } catch (error) {
      console.error('The daily check could not run.', error);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void check(), HOUR);
  timer.unref();
  void check();
  return () => clearInterval(timer);
};
