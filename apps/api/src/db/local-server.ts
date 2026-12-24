import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';

export interface LocalServer {
  readonly url: string;
  stop(): Promise<void>;
}

const isFree = (port: number): Promise<boolean> =>
  new Promise((done) => {
    const probe = createServer();
    probe.once('error', () => done(false));
    probe.listen(port, '127.0.0.1', () => probe.close(() => done(true)));
  });

/** True when the server on this port is ours, left running by a window that was closed. */
const isOurs = async (url: string, directory: string): Promise<boolean> => {
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 3000 });
  try {
    await client.connect();
    const { rows } = await client.query<{ data_directory: string }>('SHOW data_directory');
    return resolve(rows[0]?.data_directory ?? '') === directory;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => undefined);
  }
};

/** The first line of postmaster.pid is the server's process. Its write-ahead log makes this safe. */
const stopReused = async (directory: string): Promise<void> => {
  const pid = Number(readFileSync(resolve(directory, 'postmaster.pid'), 'utf8').split('\n')[0]);
  if (pid > 0) process.kill(pid, 'SIGINT');
};

/**
 * Starts a real PostgreSQL server that comes with the project, for trying the app and for tests.
 * It listens on this computer only. Production uses DATABASE_URL instead.
 */
export const startLocalServer = async (options: {
  readonly directory: string;
  readonly port: number;
  readonly keep: boolean;
}): Promise<LocalServer> => {
  const directory = resolve(options.directory);
  const url = `postgres://pmc:pmc@127.0.0.1:${options.port}/pmc`;
  if (!(await isFree(options.port))) {
    if (await isOurs(url, directory)) return { url, stop: () => stopReused(directory) };
    throw new Error(
      `Port ${options.port} is used by another program. Close it, or set LOCAL_DB_PORT to another number.`,
    );
  }
  const problems: string[] = [];
  const server = new EmbeddedPostgres({
    databaseDir: directory,
    port: options.port,
    user: 'pmc',
    password: 'pmc',
    persistent: options.keep,
    // Names and notes can be in any language, whatever the computer's own settings are.
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    postgresFlags: ['-c', 'listen_addresses=127.0.0.1'],
    createPostgresUser: process.getuid?.() === 0,
    onLog: () => undefined,
    onError: (message) => {
      if (/FATAL|PANIC|could not|cannot/i.test(String(message)))
        problems.push(String(message).trim());
    },
  });
  const isNew = !existsSync(resolve(directory, 'PG_VERSION'));
  try {
    if (isNew) await server.initialise();
    await server.start();
    if (isNew) await server.createDatabase('pmc');
  } catch (error) {
    throw new Error(`PostgreSQL could not start. ${problems.join(' ')}`.trim(), { cause: error });
  }
  return { url, stop: () => server.stop() };
};
