import { type Server, createServer as createHttp } from 'node:http';
import type { AddressInfo } from 'node:net';
import Anthropic from '@anthropic-ai/sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { type LanguageModel, anthropicModel } from '../src/ai/language-model.js';
import { type Client, type World, createWorld, people } from './helpers.js';

const KEY = 'sk-ant-api03-made-up-for-tests-WXYZ';
const refused = () =>
  new Anthropic.AuthenticationError(401, undefined, 'invalid x-api-key', new Headers());

let world: World;
let grace: Client;
/** What the stand-in for Anthropic does, and the keys and questions it was given. */
let broken = false;
const used: { key: string; name: string; input: string }[] = [];
const connect = (key: string): LanguageModel => ({
  extract: ({ name, input, schema }) => {
    used.push({ key, name, input });
    if (broken || key.includes('wrong')) return Promise.reject(refused());
    const answers: Record<string, object> = {
      connection_test: { word: 'ready' },
      classify_question: {
        intent: 'UPLINE',
        state: null,
        productLine: null,
        policyNumber: null,
        policyYear: null,
        amount: null,
        producerName: null,
      },
    };
    return Promise.resolve(schema.parse(answers[name]));
  },
});

beforeAll(async () => {
  world = await createWorld(null, connect);
  grace = await world.as(people.operations);
});
afterAll(() => world.close());

describe('a carrier adds its own key for Claude on screen', () => {
  it('refuses a key that is not one, or that Anthropic does not accept, and saves neither', async () => {
    const wrongShape = await grace.send('PUT', '/api/ai-connection', { key: 'hello there' });
    expect(wrongShape.status).toBe(422);
    expect(JSON.stringify(wrongShape.body)).toMatch(/starts with sk-ant-/);
    const wrongKey = await grace.send('PUT', '/api/ai-connection', {
      key: 'sk-ant-api03-wrong-key-0000',
    });
    expect(wrongKey.status).toBe(422);
    expect(JSON.stringify(wrongKey.body)).toMatch(/did not accept this key/);
    expect(await grace.get('/api/ai-connection')).toEqual({ connection: null, onServer: false });
  });

  it('is only for people who may see sensitive records, and never for the agent', async () => {
    const before = used.length;
    const alex = await world.as(people.second);
    expect((await alex.send('PUT', '/api/ai-connection', { key: KEY })).status).toBe(403);
    const sam = await world.as(people.sam);
    expect((await sam.send('PUT', '/api/ai-connection', { key: KEY })).status).toBe(403);
    expect((await sam.send('GET', '/api/ai-connection')).status).toBe(403);
    const agent = await grace.send(
      'PUT',
      '/api/ai-connection',
      { key: KEY },
      { 'x-acted-by': 'agent' },
    );
    expect(agent.status).toBe(403);
    // Nobody's key was even tried.
    expect(used).toHaveLength(before);
  });

  it('keeps the key sealed, shows only its end, and uses it at once', async () => {
    expect((await grace.get<{ aiModel: boolean }>('/api/session')).aiModel).toBe(false);
    await grace.put('/api/ai-connection', { key: ` ${KEY} ` });
    expect(await grace.get('/api/ai-connection')).toMatchObject({
      connection: { ending: 'WXYZ', addedBy: 'Grace Kim', problem: '' },
    });
    expect((await grace.get<{ aiModel: boolean }>('/api/session')).aiModel).toBe(true);
    const rows = await world.db.system((tx) =>
      tx.query<{ api_key: Buffer }>('SELECT * FROM ai_connection'),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.api_key.toString('latin1')).not.toContain('sk-ant');
    const history = await world.db.system((tx) =>
      tx.query<{ all: string }>(
        `SELECT summary || coalesce(after::text, '') AS all FROM audit_event WHERE action LIKE 'AI_KEY%'`,
      ),
    );
    expect(history.map((row) => row.all)).toEqual(['Connected Claude with a key ending WXYZ.']);

    const sam = await world.as(people.sam);
    const said = await sam.post<{ text: string }>('/api/assistant', {
      question: 'Who looks after me?',
    });
    expect(said.text).toMatch(/^Your upline is/);
    expect(used.at(-1)).toMatchObject({ key: KEY, name: 'classify_question' });
  });

  it('is never used for another carrier', async () => {
    const before = used.length;
    const ana = await world.as(people.harborOperations);
    expect(await ana.get('/api/ai-connection')).toEqual({ connection: null, onServer: false });
    await ana.post('/api/assistant', { question: 'What should I do first?' });
    expect(used).toHaveLength(before);
  });

  it('goes back to the rules when the key stops working, says so, and recovers', async () => {
    broken = true;
    const sam = await world.as(people.sam);
    const said = await sam.post<{ text: string }>('/api/assistant', {
      question: 'Who is my upline?',
    });
    expect(said.text).toMatch(/^Your upline is/);
    const plan = await grace.post<{ plannedBy: string; steps: unknown[] }>('/api/agent/plan', {
      prompt: 'Set the minimum payment to $60',
    });
    expect(plan).toMatchObject({ plannedBy: 'RULES', steps: [{}] });
    const state = await grace.get<{ connection: { problem: string } }>('/api/ai-connection');
    expect(state.connection.problem).toMatch(/did not accept this key/);
    broken = false;
    await sam.post('/api/assistant', { question: 'Who is my upline?' });
    expect(await grace.get('/api/ai-connection')).toMatchObject({ connection: { problem: '' } });
  });

  it('can be removed', async () => {
    expect((await grace.send('DELETE', '/api/ai-connection')).status).toBe(200);
    expect(await grace.get('/api/ai-connection')).toEqual({ connection: null, onServer: false });
    expect((await grace.send('DELETE', '/api/ai-connection')).status).toBe(409);
  });
});

describe('the call to Anthropic', () => {
  /** Answers as the real service does, on this machine. */
  let server: Server;
  let bodies: Record<string, unknown>[] = [];
  let replies: object[] = [];
  beforeAll(async () => {
    server = createHttp((request, response) => {
      let text = '';
      request.on('data', (part) => (text += String(part)));
      request.on('end', () => {
        bodies.push(JSON.parse(text) as Record<string, unknown>);
        response.setHeader('content-type', 'application/json');
        response.end(
          JSON.stringify({
            id: 'msg_1',
            type: 'message',
            role: 'assistant',
            model: 'm',
            stop_reason: 'end_turn',
            usage: { input_tokens: 1, output_tokens: 1 },
            content: [replies.shift()],
          }),
        );
      });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  });
  afterAll(() => {
    server.close();
  });
  const ask = () =>
    anthropicModel(KEY, 'm', `http://127.0.0.1:${(server.address() as AddressInfo).port}`).extract({
      name: 'give',
      instructions: 'Return the word.',
      input: 'ready',
      schema: z.object({ word: z.string() }),
    });
  const tool = (input: object) => ({ type: 'tool_use', id: 't', name: 'give', input });

  it('never forces a tool, because newer models refuse that', async () => {
    bodies = [];
    replies = [tool({ word: 'ready' })];
    expect(await ask()).toEqual({ word: 'ready' });
    expect(bodies[0]).toMatchObject({ tool_choice: { type: 'auto' }, tools: [{ name: 'give' }] });
  });

  it('asks once more when the answer does not fit, then gives up', async () => {
    bodies = [];
    replies = [{ type: 'text', text: 'ready' }, tool({ word: 'ready' })];
    expect(await ask()).toEqual({ word: 'ready' });
    expect(bodies).toHaveLength(2);
    replies = [{ type: 'text', text: 'no' }, tool({ other: 1 })];
    await expect(ask()).rejects.toThrow();
  });
});
