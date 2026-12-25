import type { ConnectModel } from '../src/modules/ai-connection.js';
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import type { LanguageModel } from '../src/ai/language-model.js';
import { loadConfig } from '../src/config.js';
import { type Database, openDatabase } from '../src/db/database.js';
import { createServer } from '../src/http/server.js';
import { guardPorts } from '../src/ports/guard.js';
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
export const createWorld = async (
  model: LanguageModel | null = null,
  /** Stands in for Anthropic. Without one, no key works. */
  connectModel: ConnectModel = () => ({
    extract: () => Promise.reject(new Error('Tests never call a real model.')),
  }),
): Promise<World> => {
  const db = await openTestDatabase();
  const { ports, monitor } = guardPorts(
    samplePorts(() => TODAY),
    db,
    { timeoutMs: 300, retryWaitMs: 1, failuresToPause: 1000, pauseMs: 1 },
  );
  await seedDemo(db, ports, TODAY);
  const config = loadConfig({ NODE_ENV: 'test', DEMO_MODE: '1' });
  const app = await createServer(
    { db, ports, monitor, model, connectModel, demo: true, today: () => TODAY },
    config,
  );
  const as = async (email: string): Promise<Client> => {
    const signIn = await app.inject({
      method: 'POST',
      url: '/api/session/demo',
      payload: { email },
    });
    const cookies = Object.fromEntries(signIn.cookies.map(({ name, value }) => [name, value]));
    // Producers only have the portal, so their calls say so, as the portal itself does.
    const app_ = 'pmc_operations' in cookies ? 'operations' : 'portal';
    const send: Client['send'] = async (method, url, body, headers = {}) => {
      const response = await app.inject({
        method,
        url,
        cookies,
        headers: { 'x-app': app_, ...headers },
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
        const response = await app.inject({
          method: 'GET',
          url,
          cookies,
          headers: { 'x-app': app_, ...headers },
        });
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

export const base64 = (text: string): string => Buffer.from(text).toString('base64');

export const certificate = (carrier = 'Sample Casualty', limit = '1,000,000') => ({
  name: 'certificate.txt',
  mediaType: 'text/plain',
  base64: base64(
    `Insurer: ${carrier}\nLimit per claim: $${limit}\nPolicy period: 01/01/2026 to 12/31/2027`,
  ),
});

/** Speaks to the public application the way a browser does. */
export const applicant = async (
  world: World,
  start: {
    readonly npn: string;
    readonly name?: string;
    readonly email?: string;
    readonly states?: string[];
    readonly lines?: string[];
    readonly invitation?: string;
    readonly kind?: 'PERSON' | 'BUSINESS';
    readonly principal?: { readonly name: string; readonly npn: string };
  },
) => {
  const email = start.email ?? 'test@example.com';
  const call = async (method: 'GET' | 'POST', path: string, payload?: object, secret = '') => {
    const response = await world.app.inject({
      method,
      url: `/api/public/northfield${path}`,
      headers: { 'x-application-token': secret },
      ...(payload ? { payload } : {}),
    });
    return { status: response.statusCode, body: response.json() };
  };
  const started = await call('POST', '/applications', {
    states: ['OH'],
    lines: ['LIFE'],
    name: `Test ${start.npn}`,
    ...start,
    email,
  });
  if (started.status !== 200) throw new Error(JSON.stringify(started.body));
  const { id, token } = started.body as { id: string; token: string };
  const send = (path: string, payload: object) => call('POST', path, payload, token);
  const answer = (payload: object) => send('/application', payload);
  return {
    id,
    token,
    send,
    answer,
    view: async () => (await call('GET', '/application', undefined, token)).body,
    details: (name = start.name ?? `Test ${start.npn}`) =>
      answer({
        step: 'details',
        name,
        email,
        phone: '555 010 0100',
        addressLine: '1 Sample Street',
        city: 'Columbus',
        homeState: 'OH',
        postalCode: '43004',
        contactBy: 'EMAIL',
      }),
    background: async (yes?: { key: string; explanation: string }) => {
      const { disclosures } = (await call('GET', '')).body as {
        disclosures: { key: string }[];
      };
      return answer({
        step: 'background',
        answers: disclosures.map(({ key }) => ({
          key,
          yes: key === yes?.key,
          explanation: key === yes?.key ? yes.explanation : '',
          ...(key === yes?.key
            ? { details: { on: '2022-03-01', state: 'OH', outcome: 'Paid in full' } }
            : {}),
        })),
      });
    },
    taxForm: () =>
      send('/application/documents', {
        kind: 'W9',
        name: 'w9.txt',
        mediaType: 'text/plain',
        base64: base64('FORM W-9 (SAMPLE)'),
      }),
    cover: async (proof: ReturnType<typeof certificate> | null = certificate()) => {
      if (proof) await send('/application/read-certificate', proof);
      return answer({
        step: 'insurance',
        carrier: 'Sample Casualty',
        limit: 1_000_000,
        expiresOn: '2027-12-31',
      });
    },
    acceptTaxForm: async () => {
      const grace = await world.as(people.operations);
      const application = await grace.get<{ partyId: string }>(`/api/applications/${id}`);
      const file = (
        await grace.get<{ id: string; kind: string; status: string }[]>(
          `/api/documents?partyId=${application.partyId}`,
        )
      ).find((item) => item.kind === 'W9' && item.status === 'WAITING');
      if (file) await grace.post(`/api/documents/${file.id}/review`, { accept: true });
    },
    sign: async (signedName = start.principal?.name ?? start.name ?? `Test ${start.npn}`) =>
      (await answer({ step: 'signature', signedName })).body as {
        status: string;
        message?: string;
        steps: { key: string; state: string; detail: string }[];
      },
  };
};
export type Applicant = Awaited<ReturnType<typeof applicant>>;

/** Does every producer step except training, in the order the pages ask for them. */
export const finishApplication = async (person: Applicant) => {
  await person.details();
  await person.background();
  await person.taxForm();
  await person.cover();
  await person.answer({ step: 'consent', agreed: true });
  const signed = await person.sign();
  await person.acceptTaxForm();
  return { ...signed, ...((await person.view()) as typeof signed) };
};
