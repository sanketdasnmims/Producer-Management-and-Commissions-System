import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { isIsoDate } from '@pmc/domain';
import { z } from 'zod';

const flag = z
  .enum(['0', '1', 'true', 'false'])
  .default('0')
  .transform((value) => value === '1' || value === 'true');

const schema = z.object({
  NODE_ENV: z.string().default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().default(4000),
  /** Your own PostgreSQL server. Without it, the one that comes with the project is started. */
  DATABASE_URL: z.string().optional(),
  DATA_DIR: z.string().default('.data/postgres'),
  LOCAL_DB_PORT: z.coerce.number().int().default(5433),
  COOKIE_SECRET: z.string().min(32).optional(),
  /** Encrypts uploaded files. Losing it makes them unreadable, so keep a copy somewhere safe. */
  FILE_KEY: z.string().min(32).optional(),
  /** Other origins allowed to change data, separated by commas. The dev servers by default. */
  WEB_ORIGIN: z.string().default('http://localhost:5173,http://localhost:5174'),
  TIME_ZONE: z.string().default('America/Chicago'),
  /** Pins "today" for demos and tests. */
  TODAY: z.string().refine(isIsoDate, 'Use a date like 2026-03-01.').optional(),
  /** Fictional carriers, and sign-in by choosing a person. Never for real data. */
  DEMO_MODE: flag,
  /** Request logs. Off in the demo, so the addresses are easy to find. */
  LOG: z
    .enum(['0', '1'])
    .default('1')
    .transform((value) => value === '1'),
  ANTHROPIC_API_KEY: z.string().optional(),
  ANTHROPIC_MODEL: z.string().default('claude-sonnet-5-6'),
});

export type Config = z.infer<typeof schema>;

export const loadConfig = (env: NodeJS.ProcessEnv): Config => {
  const config = schema.parse(env);
  if (config.NODE_ENV === 'production') {
    if (!config.DATABASE_URL && !config.DEMO_MODE) throw new Error('Set DATABASE_URL.');
    if (!config.COOKIE_SECRET) throw new Error('Set COOKIE_SECRET to at least 32 characters.');
    if (!config.FILE_KEY) throw new Error('Set FILE_KEY to at least 32 characters.');
    if (config.DEMO_MODE && config.DATABASE_URL) {
      throw new Error('DEMO_MODE cannot run against a DATABASE_URL in production.');
    }
  }
  return config;
};

export const clockFor = (config: Pick<Config, 'TODAY' | 'TIME_ZONE'>): (() => string) => {
  const format = new Intl.DateTimeFormat('en-CA', { timeZone: config.TIME_ZONE });
  return () => config.TODAY ?? format.format(new Date());
};

/** On your own computer the key is made once and kept next to the database it belongs to. */
export const fileKeyFor = (config: Pick<Config, 'FILE_KEY' | 'DATA_DIR'>): string => {
  if (config.FILE_KEY) return config.FILE_KEY;
  const path = `${config.DATA_DIR}.file-key`;
  try {
    return readFileSync(path, 'utf8');
  } catch {
    const key = randomBytes(32).toString('hex');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, key, { mode: 0o600 });
    return key;
  }
};
