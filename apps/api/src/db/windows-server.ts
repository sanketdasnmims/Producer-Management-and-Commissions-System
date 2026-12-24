import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** Runs pg_ctl. Its output is dropped because the server would hold a pipe open. */
const control = async (args: readonly string[]): Promise<number> => {
  const name = '@embedded-postgres/windows-x64';
  const { pg_ctl: program } = (await import(name)) as { pg_ctl: string };
  return new Promise((done, fail) => {
    const child = spawn(program, args, { stdio: 'ignore', windowsHide: true });
    child.once('error', fail);
    child.once('exit', (code) => done(code ?? 1));
  });
};

/**
 * Windows needs pg_ctl. The server itself refuses to run in an administrator's window, and
 * pg_ctl gives those rights up first. It is also the only way to stop the server cleanly there.
 */
export const startOnWindows = async (directory: string, port: number): Promise<void> => {
  const log = resolve(directory, 'server.log');
  const options = `-p ${port} -c listen_addresses=127.0.0.1`;
  const code = await control([
    'start',
    '--wait',
    '--timeout=60',
    `--pgdata=${directory}`,
    `--log=${log}`,
    `--options=${options}`,
  ]);
  if (code === 0) return;
  let reason = `pg_ctl ended with code ${code}.`;
  try {
    reason += ` ${readFileSync(log, 'utf8').trim().split('\n').slice(-5).join(' ')}`;
  } catch {
    // There is no log when the server never got as far as writing one.
  }
  throw new Error(reason);
};

/** Ctrl+C reaches the server too, so it may have stopped already. That is not a problem. */
export const stopOnWindows = async (directory: string): Promise<void> => {
  await control(['stop', '--wait', '--mode=fast', `--pgdata=${directory}`]);
};
