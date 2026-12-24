import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import type { LanguageModel } from '../src/ai/language-model.js';
import { loadConfig } from '../src/config.js';
import { type Database, openDatabase } from '../src/db/database.js';
import { createServer } from '../src/http/server.js';
import { samplePorts } from '../src/ports/sample.js';
import { seedDemo } from '../src/seed/demo.js';

export const TODAY = '2026-12-24';

export interface World {
  readonly app: FastifyInstance;
  readonly db: Database;
  /** Signs in and returns a client that keeps the session. */
  readonly as: (email: string) => Promise<Client>;
  readonly close: () => Promise<void>;
}

export interface Client {
  readonly get: <T = Record<string, unknown>>(url: string) => Promise<T>;
  readonly send: (
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    body?: object,
    headers?: Record<string, string>,
  ) => Promise<{ readonly status: number; readonly body: never }>;
  /** For files and refusals: the status and the body as text. */
  readonly raw: (
    url: string,
    headers?: Record<string, string>,
  ) => Promise<{ readonly status: number; readonly text: string }>;
  readonly put: <T = Record<string, unknown>>(url: string, body: object) => Promise<T>;
  /** Fails the test unless the call succeeds. */
  readonly post: <T = Record<string, unknown>>(url: string, body?: object) => Promise<T>;
}

/** Each test file gets its own database on the server that test/server.ts started. */
const openTestDatabase = async (): Promise<Database> => {
  const server = process.env.TEST_DATABASE_URL;
  if (!server) throw new Error('The test database server is not running.');
  const name = `pmc_test_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: server });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const url = new URL(server);
  url.pathname = `/${name}`;
  return openDatabase(url.href);
};

/** A full server with the same migrations and security as production. */
export const createWorld = async (model: LanguageModel | null = null): Promise<World> => {
  const db = await openTestDatabase();
  const ports = samplePorts(() => TODAY);
  await seedDemo(db, ports, TODAY);
  const config = loadConfig({ NODE_ENV: 'test', DEMO_MODE: '1' });
  const app = await createServer({ db, ports, model, demo: true, today: () => TODAY }, config);
  const as = async (email: string): Promise<Client> => {
    const signIn = await app.inject({
      method: 'POST',
      url: '/api/session/demo',
      payload: { email },
    });
    const cookies = Object.fromEntries(signIn.cookies.map(({ name, value }) => [name, value]));
    const send: Client['send'] = async (method, url, body, headers = {}) => {
      const response = await app.inject({
        method,
        url,
        cookies,
        headers,
        ...(body ? { payload: body } : {}),
      });
      return { status: response.statusCode, body: response.json() as never };
    };
    const succeed = async (method: 'GET' | 'POST' | 'PUT', url: string, body?: object) => {
      const response = await send(method, url, body);
      if (response.status !== 200) {
        throw new Error(`${method} ${url}: ${response.status} ${JSON.stringify(response.body)}`);
      }
      return response.body;
    };
    return {
      send,
      get: (url) => succeed('GET', url),
      post: (url, body) => succeed('POST', url, body),
      put: (url, body) => succeed('PUT', url, body),
      raw: async (url, headers = {}) => {
        const response = await app.inject({ method: 'GET', url, cookies, headers });
        return { status: response.statusCode, text: response.rawPayload.toString('latin1') };
      },
    };
  };
  return {
    app,
    db,
    as,
    close: async () => {
      await app.close();
      await db.close();
    },
  };
};

export const people = {
  operations: 'grace@northfield.example',
  second: 'alex@northfield.example',
  sam: 'sam@northfield.example',
  john: 'john@northfield.example',
  agency: 'blueridge@northfield.example',
  harborOperations: 'ana@harbor.example',
} as const;
