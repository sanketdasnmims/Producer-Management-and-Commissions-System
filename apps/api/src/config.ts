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
  /** PostgreSQL in production. Without it, data lives in DATA_DIR with nothing to install. */
  DATABASE_URL: z.string().optional(),
  DATA_DIR: z.string().default('.data/pglite'),
  COOKIE_SECRET: z.string().min(32).optional(),
  /** Origins allowed to change data, besides the one that serves the app. */
  WEB_ORIGIN: z.string().default('http://localhost:5173'),
  TIME_ZONE: z.string().default('America/Chicago'),
  /** Pins "today" for demos and tests. */
  TODAY: z.string().refine(isIsoDate, 'Use a date like 2026-03-01.').optional(),
  /** Fictional carriers, and sign-in by choosing a person. Never for real data. */
  DEMO_MODE: flag,
  ANTHROPIC_API_KEY: z.string().optional(),
  ANTHROPIC_MODEL: z.string().default('claude-sonnet-5-6'),
});

export type Config = z.infer<typeof schema>;

export const loadConfig = (env: NodeJS.ProcessEnv): Config => {
  const config = schema.parse(env);
  if (config.NODE_ENV === 'production') {
    if (!config.COOKIE_SECRET) throw new Error('Set COOKIE_SECRET to at least 32 characters.');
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
