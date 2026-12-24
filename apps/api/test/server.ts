import { chmodSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startLocalServer } from '../src/db/local-server.js';

/** Starts one PostgreSQL server for the whole run, unless TEST_DATABASE_URL names another. */
export default async (): Promise<(() => Promise<void>) | undefined> => {
  if (process.env.TEST_DATABASE_URL) return undefined;
  const folder = mkdtempSync(join(tmpdir(), 'pmc-test-'));
  // PostgreSQL will not run as root, so in a container it runs as another user that must get in.
  chmodSync(folder, 0o755);
  const server = await startLocalServer({
    directory: join(folder, 'data'),
    port: 5499,
    keep: false,
  });
  process.env.TEST_DATABASE_URL = server.url;
  return () => server.stop();
};
