import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import pg from 'pg';

export type Row = Record<string, unknown>;

export interface Tx {
  query<T extends object = Row>(sql: string, params?: readonly unknown[]): Promise<T[]>;
}

export interface Database {
  /** Work for one carrier. Row-level security hides every other carrier's rows. */
  tenant<T>(tenantId: string, work: (tx: Tx) => Promise<T>): Promise<T>;
  /** Work above any carrier: migrations, sign-in and seeding only. */
  system<T>(work: (tx: Tx) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const DATE_OID = 1082;
const asText = (value: string): string => value;

const enterTenant = async (tx: Tx, tenantId: string): Promise<void> => {
  await tx.query('SET LOCAL ROLE pmc_app');
  await tx.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
};

/** Dates stay "YYYY-MM-DD" and numerics stay strings, so nothing shifts by time zone or float. */
const connectPglite = async (directory: string | undefined): Promise<Database> => {
  if (directory) mkdirSync(directory, { recursive: true });
  const db = await PGlite.create({
    ...(directory ? { dataDir: directory } : {}),
    extensions: { pgcrypto },
    parsers: { [DATE_OID]: asText },
  });
  const run = <T>(work: (tx: Tx) => Promise<T>): Promise<T> =>
    db.transaction((inner) =>
      work({
        query: async <R extends object>(sql: string, params: readonly unknown[] = []) =>
          (await inner.query<R>(sql, [...params])).rows,
      }),
    );
  return {
    system: run,
    tenant: (tenantId, work) =>
      run(async (tx) => {
        await enterTenant(tx, tenantId);
        return work(tx);
      }),
    close: () => db.close(),
  };
};

const connectPostgres = (url: string): Database => {
  pg.types.setTypeParser(DATE_OID, asText);
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  const run = async <T>(work: (tx: Tx) => Promise<T>): Promise<T> => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const value = await work({
        query: async <R extends object>(sql: string, params: readonly unknown[] = []) =>
          (await client.query(sql, [...params])).rows as R[],
      });
      await client.query('COMMIT');
      return value;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  };
  return {
    system: run,
    tenant: (tenantId, work) =>
      run(async (tx) => {
        await enterTenant(tx, tenantId);
        return work(tx);
      }),
    close: () => pool.end(),
  };
};

const MIGRATIONS = new URL('./migrations/', import.meta.url);

/** Runs each migration file once, in name order, in its own transaction. */
export const migrate = async (db: Database): Promise<void> => {
  await db.system((tx) =>
    tx.query(
      'CREATE TABLE IF NOT EXISTS schema_migration (name text PRIMARY KEY, applied_at timestamptz DEFAULT now())',
    ),
  );
  for (const name of readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith('.sql'))
    .sort()) {
    await db.system(async (tx) => {
      const [done] = await tx.query('SELECT 1 FROM schema_migration WHERE name = $1', [name]);
      if (done) return;
      const script = readFileSync(new URL(name, MIGRATIONS), 'utf8');
      for (const statement of splitStatements(script)) await tx.query(statement);
      await tx.query('INSERT INTO schema_migration (name) VALUES ($1)', [name]);
    });
  }
};

/** Splits on semicolons that end a line, outside $$ blocks. */
const splitStatements = (script: string): string[] => {
  const statements: string[] = [];
  let current = '';
  let inBody = false;
  for (const line of script.split('\n')) {
    if ((line.match(/\$\$/g) ?? []).length % 2 === 1) inBody = !inBody;
    current += `${line}\n`;
    if (!inBody && line.trimEnd().endsWith(';')) {
      statements.push(current);
      current = '';
    }
  }
  return statements;
};

export const openDatabase = async (options: {
  readonly url?: string | undefined;
  readonly directory?: string | undefined;
}): Promise<Database> => {
  const db = options.url ? connectPostgres(options.url) : await connectPglite(options.directory);
  await migrate(db);
  return db;
};
