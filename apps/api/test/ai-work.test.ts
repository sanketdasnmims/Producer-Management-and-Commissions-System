import { type Server, createServer as createHttp } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Evidence } from '../src/ai/grounding.js';
import {
  type LanguageModel,
  NoAnswer,
  type Research,
  anthropicModel,
} from '../src/ai/language-model.js';
import { lookupsFor, readOnly } from '../src/ai/lookups.js';
import { slips } from '../src/ai/work.js';
import { type Client, TODAY, type World, createWorld, people } from './helpers.js';

interface Said {
  readonly text: string;
  readonly by: string;
  readonly quote: string | null;
  readonly offerPerson: boolean;
  readonly task: string | null;
  readonly sources: { label: string; path: string }[];
}
interface Work {
  readonly title: string;
  readonly done: boolean;
  readonly advised: boolean;
  readonly by: string;
  readonly found: string[];
  readonly yours: string | null;
  readonly steps: {
    id: string;
    label: string;
    because: string;
    path: string;
    body: Record<string, unknown>;
    draft: { field: string; text: string } | null;
    amount: string | null;
  }[];
}
interface Priority {
  readonly key: string;
  readonly title: string;
  readonly reasons: string[];
  readonly money: string;
  readonly dueOn: string | null;
  readonly difficulty: string;
  readonly score: number;
}

/** What the stand-in for Claude does with one question. */
type Script = (
  request: Research<unknown>,
  use: (name: string, input?: object) => Promise<never>,
) => Promise<unknown>;
let script: Script;
/** Everything the stand-in was shown, as Anthropic would see it. */
let shown = '';

const model: LanguageModel = {
  extract: () => Promise.reject(new Error('Only research is used here.')),
  research: async (request) => {
    shown += request.instructions + JSON.stringify(request.messages);
    const use = async (name: string, input: object = {}): Promise<never> => {
      const item = request.lookups.find((other) => other.name === name);
      if (!item) throw new Error(`There is no lookup ${name}`);
      const found = await item.run(item.schema.parse(input));
      shown += JSON.stringify(found);
      return found as never;
    };
    // Three tries, as the real one gets.
    for (let turn = 0; turn < 3; turn += 1) {
      const given = request.answer.schema.safeParse(
        await script(request as Research<unknown>, use),
      );
      if (given.success && request.check(given.data) === null) return given.data;
    }
    throw new NoAnswer('Nothing that could be checked.');
  },
};

let world: World;
let grace: Client;
let alex: Client;
let sam: Client;
beforeAll(async () => {
  world = await createWorld(model);
  grace = await world.as(people.operations);
  alex = await world.as(people.second);
  sam = await world.as(people.sam);
  // Nobody at the license source knows this one, so a task opens.
  const lost = await one<{ id: string }>("SELECT id FROM party WHERE name = 'Casey Dunn'");
  await grace.post(`/api/producers/${lost.id}/sync`);
});
afterAll(() => world.close());
beforeEach(() => {
  shown = '';
  script = () => Promise.reject(new Error('No script'));
});
const ask = (who: Client, question: string, earlier: object[] = []) =>
  who.post<Said>('/api/assistant', { question, earlier });
const one = async <T>(sql: string, values: unknown[] = []): Promise<T> => {
  const [row] = await world.db.system((tx) => tx.query<T & object>(sql, values));
  if (!row) throw new Error(`Nothing found: ${sql}`);
  return row as T;
};

describe('every figure needs a source', () => {
  const evidence = new Evidence();
  evidence.add({ paid: '25451.39', on: '2026-12-28', rate: 85, policy: 'NL-200140' });
  it.each([
    'You were paid $25,451.39 on Dec 28, 2026.',
    'Policy NL-200140 pays 85%.',
    'It was in December 2026, on December 28.',
    'Nothing is held.',
  ])('accepts "%s"', (text) => expect(evidence.missingFrom(text)).toEqual([]));
  it.each([
    ['You were paid $25,451.40.', '25451.4'],
    ['About $25,000.', '25000'],
    ['Policy NL-200141.', 'NL-200141'],
    ['It ends Dec 29, 2026.', '2026-12-29'],
    ['It was in November 2026.', '2026-11'],
    ['It pays 86%.', '86'],
    ['Due January 3.', '01-03'],
  ])('refuses "%s"', (text, missing) => expect(evidence.missingFrom(text)).toEqual([missing]));
});

describe('looking things up at Anthropic', () => {
  let server: Server;
  let bodies: {
    messages: { role: string; content: unknown }[];
    tool_choice: object;
    tools: { name: string }[];
  }[] = [];
  let replies: object[][] = [];
  beforeAll(async () => {
    server = createHttp((request, response) => {
      let text = '';
      request.on('data', (part) => (text += String(part)));
      request.on('end', () => {
        bodies.push(JSON.parse(text) as (typeof bodies)[number]);
        response.setHeader('content-type', 'application/json');
        response.end(
          JSON.stringify({
            id: 'msg_1',
            type: 'message',
            role: 'assistant',
            model: 'm',
            stop_reason: 'tool_use',
            usage: { input_tokens: 1, output_tokens: 1 },
            content: replies.shift() ?? [{ type: 'text', text: 'I do not know.' }],
          }),
        );
      });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  });
  afterAll(() => void server.close());
  beforeEach(() => {
    bodies = [];
    replies = [];
  });
  const tool = (id: string, name: string, input: object) => ({ type: 'tool_use', id, name, input });
  const research = () =>
    anthropicModel(
      'sk-ant-x',
      'm',
      `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    ).research?.({
      instructions: 'Answer.',
      messages: [{ from: 'PERSON', text: 'How much?' }],
      lookups: [
        {
          name: 'pay',
          about: 'Pay',
          schema: z.object({ year: z.number() }),
          run: (input) => Promise.resolve({ paid: (input as { year: number }).year * 2 }),
        },
      ],
      answer: { name: 'answer', schema: z.object({ answer: z.string() }) },
      check: ({ answer }) => (answer.includes('4052') ? null : 'No lookup returned that.'),
    });

  it('runs lookups together, returns every result, and keeps the thinking as it was', async () => {
    const thinking = { type: 'thinking', thinking: 'Two years.', signature: 'abc' };
    replies = [
      [
        thinking,
        tool('a', 'pay', { year: 2026 }),
        tool('b', 'pay', { year: 'last' }),
        tool('c', 'delete_all', {}),
      ],
      [tool('d', 'answer', { answer: 'It was 9999.' })],
      [tool('e', 'answer', { answer: 'It was 4052.' })],
    ];
    expect(await research()).toEqual({ answer: 'It was 4052.' });
    expect(bodies[0]?.tool_choice).toEqual({ type: 'auto' });
    // Another address is another service, which gets the plain form.
    expect(bodies[0]).toMatchObject({ system: 'Answer.' });
    expect(bodies[0]?.tools.map((item) => item.name)).toEqual(['pay', 'answer']);
    const [, assistant, results] = bodies[1]?.messages ?? [];
    expect((assistant?.content as object[])[0]).toEqual(thinking);
    expect(results?.content).toMatchObject([
      { type: 'tool_result', tool_use_id: 'a', content: '{"paid":4052}', is_error: false },
      { tool_use_id: 'b', is_error: true },
      { tool_use_id: 'c', is_error: true, content: 'There is no such tool.' },
    ]);
    expect(JSON.stringify(bodies[2]?.messages.at(-1))).toContain('No lookup returned that.');
  });

  it('gives up after three answers that cannot be shown', async () => {
    await expect(research()).rejects.toThrow(NoAnswer);
    expect(bodies).toHaveLength(3);
  });
});

/** Something fitting for every lookup, so none can be added without being tried here. */
const TRY: Record<string, object[]> = {
  report: [
    {
      source: 'SALES',
      columns: ['month', 'premium', 'policies'],
      from: '2025-01-01',
      to: TODAY,
      sort: null,
    },
    {
      source: 'COMMISSION',
      columns: ['kind', 'earned', 'held'],
      from: '2025-01-01',
      to: TODAY,
      sort: null,
    },
  ],
  team_sales: [
    {
      source: 'SALES',
      columns: ['producer', 'premium'],
      from: '2025-01-01',
      to: TODAY,
      sort: null,
    },
  ],
  estimate_sale: [{ product: 'Term 20', state: 'TX', yearlyPremium: '2400' }],
  page: [{ path: '/details' }],
  policy: [{ number: 'NL-200140' }],
  pay_questions: [{}, { number: 1 }],
  history: [{ producer: 'Sam Rivera' }, { policy: 'NL-200140' }],
  commission_lines: [{ policy: 'NL-200140' }],
  task_facts: [{}],
};
const BY_PRODUCER = new Set([
  'producer',
  'producer_pay',
  'contract',
  'where_they_can_sell',
  'education',
  'bonus',
  'estimate_sale',
]);

describe('what Claude may read', () => {
  const run =
    (role: 'PRODUCER' | 'OPERATIONS', who: string) => async (name: string, input: object) => {
      const plan = lookupsFor(role).find((item) => item.name === name);
      if (!plan) throw new Error(name);
      const user = await one<{
        id: string;
        name: string;
        tenant_id: string;
        party_id: string | null;
      }>('SELECT id, name, tenant_id, party_id FROM app_user WHERE email = $1', [who]);
      return world.db.tenant(user.tenant_id, (tx) =>
        readOnly(
          plan,
          plan.schema.parse(input),
        )({
          tx,
          today: TODAY,
          via: 'PERSON',
          actor: {
            id: user.id,
            name: user.name,
            role,
            partyId: user.party_id,
            seesSensitive: true,
          },
        }),
      );
    };

  it.each([
    ['PRODUCER', people.sam],
    ['PRODUCER', people.agency],
    ['OPERATIONS', people.operations],
  ] as const)('every lookup works and holds nothing private, for %s %s', async (role, who) => {
    const secrets = await world.db.system((tx) =>
      tx.query<{ word: string }>(
        `SELECT email AS word FROM party WHERE email IS NOT NULL UNION SELECT phone FROM party WHERE length(phone) > 5
         UNION SELECT address_line FROM party WHERE length(address_line) > 5 UNION SELECT customer FROM policy WHERE customer <> ''
         UNION SELECT outcome FROM (SELECT jsonb_array_elements(findings)->>'caseNumber' AS outcome FROM credential_check) f WHERE outcome <> ''`,
      ),
    );
    expect(secrets.length).toBeGreaterThan(20);
    for (const { name } of lookupsFor(role)) {
      for (const input of TRY[name] ?? [{}]) {
        const given = {
          ...(role === 'OPERATIONS' && BY_PRODUCER.has(name) ? { producer: 'Sam Rivera' } : {}),
          ...input,
          ...(name === 'task_facts'
            ? {
                task: `SUSPENSE:${(await one<{ id: string }>("SELECT subject_id AS id FROM work_item WHERE type = 'SUSPENSE' AND status = 'OPEN'")).id}`,
              }
            : {}),
        };
        let text = '';
        try {
          text = JSON.stringify((await run(role, who)(name, given)).records);
        } catch (failure) {
          // Some answers are a plain "no", such as a team for someone who has none.
          expect(
            (failure as { status?: number }).status,
            `${name}: ${String(failure)}`,
          ).toBeGreaterThan(399);
        }
        for (const { word } of secrets) expect(text, `${name} holds ${word}`).not.toContain(word);
        // Task keys are swapped for codes before anything is sent. See the test on tasks below.
        if (name !== 'open_work')
          expect(text, name).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/);
        expect(text, name).not.toMatch(/"(bank\w*|tax\w*|email|phone|holder|birthDate|customer)":/);
      }
    }
  });

  it('gives a producer no way to name anyone else, and only their own rows', async () => {
    for (const plan of lookupsFor('PRODUCER'))
      expect(JSON.stringify(z.toJSONSchema(plan.schema, { io: 'input' }))).not.toMatch(
        /"producer"|"partyId"/,
      );
    const look = run('PRODUCER', people.sam);
    const lines = JSON.stringify(await look('commission_lines', {}));
    expect([
      ...new Set([...lines.matchAll(/"producer":"([^"]+)"/g)].map((item) => item[1])),
    ]).toEqual(['Sam Rivera']);
    // Someone else's policy exists, but its pay does not show.
    expect((await look('commission_lines', { policy: 'NL-200136' })).records).toMatchObject({
      total: 0,
    });
    await expect(look('team_sales', TRY.team_sales?.[0] ?? {})).rejects.toThrow('no team');
  });

  it('cannot write, because the database refuses it', async () => {
    const user = await one<{ tenant_id: string }>(
      'SELECT tenant_id FROM app_user WHERE email = $1',
      [people.operations],
    );
    await expect(
      world.db.tenant(user.tenant_id, (tx) =>
        readOnly(
          {
            name: 'bad',
            about: '',
            schema: z.object({}),
            find: async (ctx) => ({ records: await ctx.tx.query("UPDATE party SET name = 'x'") }),
          },
          {},
        )({
          tx,
          today: TODAY,
          via: 'PERSON',
          actor: { id: '', name: '', role: 'OPERATIONS', partyId: null },
        }),
      ),
    ).rejects.toThrow(/read-only/);
  });

  it('does not name a person who is being checked', async () => {
    const { records } = await run('OPERATIONS', people.operations)('open_work', {});
    const { title } = await one<{ title: string }>(
      "SELECT title FROM work_item WHERE type = 'COMPLIANCE_REVIEW' AND status = 'OPEN'",
    );
    expect(JSON.stringify(records)).not.toContain(title);
    expect(JSON.stringify(records)).toContain('only some colleagues may open');
  });
});

describe('open questions', () => {
  it('compares two years with exact sums and links to the records', async () => {
    const real = async (year: number): Promise<string> =>
      (
        await one<{ sum: string }>(
          `SELECT coalesce(sum(y.annual_premium * s.credit_pct / 100), 0)::numeric(14,2)::text AS sum FROM policy y
           JOIN policy_seller s ON s.policy_id = y.id JOIN party p ON p.id = s.party_id
           WHERE p.name = 'Sam Rivera' AND y.sale_date BETWEEN $1 AND $2`,
          [`${year}-01-01`, `${year}-12-31`],
        )
      ).sum;
    script = async (_request, use) => {
      const premium = async (year: number): Promise<string> => {
        const found = await use('report', {
          source: 'SALES',
          columns: ['premium'],
          from: `${year}-01-01`,
          to: `${year}-12-31`,
          sort: null,
        });
        return (
          (found as { records: { rows: { premium: string }[] } }).records.rows[0]?.premium ?? '0'
        );
      };
      const [now, before] = [await premium(2026), await premium(2025)];
      const { result } = (await use('calculate', {
        operation: 'SUBTRACT',
        values: [now, before],
      })) as { result: string };
      return {
        answer: `You sold $${now} this year and $${before} last year, a difference of $${result.replace('-', '')}.`,
        sources: ['S1', 'S9'],
      };
    };
    const said = await ask(sam, 'Did I sell more this year than last year?');
    const [now, before] = [await real(2026), await real(2025)];
    expect(said).toMatchObject({
      by: 'MODEL',
      offerPerson: false,
      sources: [{ label: 'Business', path: '/business' }],
    });
    const money = (value: string) =>
      `$${Number(value).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;
    // Written with a comma, however it was copied.
    expect(said.text).toContain(`${money(now)} this year and ${money(before)} last year`);
    expect(said.text).toContain(money(Math.abs(Number(now) - Number(before)).toFixed(2)));
  });

  it('never shows a figure no record holds, and falls back to the rules', async () => {
    script = () => Promise.resolve({ answer: 'You will be paid $9,999.99.', sources: [] });
    const said = await ask(sam, 'What will I be paid next?');
    expect(said.by).toBe('RULES');
    expect(said.text).not.toContain('9,999.99');
    expect(said.text).toMatch(/^So far \$/);
  });

  it('refuses to calculate with a made-up figure', async () => {
    script = async (_request, use) => {
      expect(await use('calculate', { operation: 'ADD', values: ['777.77', '1'] })).toMatchObject({
        problem: expect.stringContaining('777.77') as string,
      });
      return { answer: 'I cannot tell from your records.', sources: [], person: true };
    };
    expect(await ask(sam, 'Add my secret figure')).toMatchObject({
      by: 'MODEL',
      offerPerson: true,
    });
  });

  it('shows a term as a quote only when the contract says it word for word', async () => {
    let words = '';
    script = async (_request, use) => {
      words = ((await use('contract')) as { records: { words: string[] } }).records.words[0] ?? '';
      return { answer: 'It is in your contract.', sources: ['S1'], quote: words };
    };
    expect((await ask(sam, 'What does my contract say?')).quote).toBe(words);
    script = async (_request, use) => {
      await use('contract');
      return {
        answer: 'It is in your contract.',
        sources: ['S1'],
        quote: 'You keep everything for life.',
      };
    };
    expect((await ask(sam, 'What does my contract say?')).quote).toBeNull();
  });

  it('knows what was said before', async () => {
    script = (request) => {
      expect(request.messages.map((item) => item.from)).toEqual(['PERSON', 'MODEL', 'PERSON']);
      return Promise.resolve({ answer: 'I need to look again.', sources: [] });
    };
    await ask(sam, 'And last year?', [{ question: 'What did I sell this year?', answer: 'Some.' }]);
  });

  it('points staff to the task an answer is about, and never invents one', async () => {
    const [hardest] = (await grace.get<{ items: Priority[] }>('/api/priorities?sort=DIFFICULTY'))
      .items;
    script = async (_request, use) => {
      const { records } = (await use('open_work', { sort: 'DIFFICULTY' })) as {
        records: { rows: { task: string }[] };
      };
      return { answer: 'Start with the hardest.', sources: ['S1'], task: records.rows[0]?.task };
    };
    expect(await ask(grace, 'What is hardest?')).toMatchObject({
      task: hardest?.key,
      sources: [{ path: '/production/priorities' }],
    });
    expect(shown).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/);
    script = () => Promise.resolve({ answer: 'Start there.', sources: [], task: 'RUN:made-up' });
    expect((await ask(grace, 'What is hardest?')).task).toBeNull();
  });

  it('answers from the asking carrier only', async () => {
    const ana = await world.as(people.harborOperations);
    script = async (_request, use) => {
      const found = await use('policy', { number: 'NL-200140' });
      expect(found).toMatchObject({ problem: 'Policy NL-200140 was not found.' });
      return { answer: 'It is not in your records.', sources: [] };
    };
    expect((await ask(ana, 'Tell me about NL-200140')).by).toBe('MODEL');
  });
});

describe('what needs someone first (Priorities)', () => {
  const list = async (who: Client, sort = 'IMPORTANCE') =>
    (await who.get<{ items: Priority[] }>(`/api/priorities?sort=${sort}`)).items;

  it('puts tasks, debts and endings in one order, each with reasons', async () => {
    const items = await list(grace);
    expect(new Set(items.map((item) => item.key.split(':')[0]))).toEqual(
      new Set([
        'HELD_COMMISSION',
        'DOCUMENT',
        'COMPLIANCE_REVIEW',
        'SUSPENSE',
        'SYNC_FAILED',
        'DISPUTE',
        'DEBT',
        'EXPIRY',
      ]),
    );
    expect(items.map((item) => item.score)).toEqual(
      items.map((item) => item.score).sort((a, b) => b - a),
    );
    for (const item of items) expect(item.reasons.length, item.title).toBeGreaterThan(0);
    // Late, and thousands are waiting.
    expect(items[0]).toMatchObject({ title: 'Commission held on NL-100400', money: '3150.00' });
    expect(items[0]?.reasons[0]).toMatch(/^Overdue since/);
  });

  it('sorts by difficulty, money and urgency', async () => {
    const hardest = await list(grace, 'DIFFICULTY');
    const rank = { HARD: 2, MEDIUM: 1, EASY: 0 } as Record<string, number>;
    const levels = hardest.map((item) => rank[item.difficulty] ?? -1);
    expect(levels).toEqual([...levels].sort((a, b) => b - a));
    expect(hardest[0]?.difficulty).toBe('HARD');
    const due = (await list(grace, 'URGENCY')).flatMap((item) => item.dueOn ?? []);
    expect(due[0]).toBe([...due].sort()[0]);
    const money = await list(grace, 'MONEY');
    const waiting = money
      .filter((item) => !item.key.startsWith('EXPIRY'))
      .map((item) => Number(item.money));
    expect(waiting).toEqual([...waiting].sort((a, b) => b - a));
  });

  it('hides a finding from people who may not see it, and is only for staff', async () => {
    const [mine] = (await list(grace)).filter((item) => item.key.startsWith('COMPLIANCE'));
    const [theirs] = (await list(alex)).filter((item) => item.key.startsWith('COMPLIANCE'));
    expect(JSON.stringify(mine)).toMatch(/felony/);
    expect(JSON.stringify(theirs)).not.toMatch(/felony/);
    expect((await sam.send('GET', '/api/priorities')).status).toBe(403);
  });

  it('names the hardest task without a model too', async () => {
    script = () => Promise.reject(new NoAnswer('off'));
    const said = await ask(grace, 'What is the hardest task?');
    const [hardest] = await list(grace, 'DIFFICULTY');
    expect(said).toMatchObject({ by: 'RULES', task: hardest?.key });
    expect(said.text).toContain(hardest?.title);
  });
});

describe('working a task (ADR-009)', () => {
  const byRules = () => {
    script = () => Promise.reject(new NoAnswer('off'));
  };
  const work = (key: string, tried: string[] = [], who = grace) =>
    who.post<Work>('/api/agent/work', { key, tried });
  const take = async (found: Work, id = found.steps[0]?.id, text?: string) => {
    const step = found.steps.find((item) => item.id === id);
    if (!step) throw new Error(`No step ${id ?? ''}`);
    const answer = await grace.send(
      'POST',
      `/api${step.path}`,
      { ...step.body, ...(step.draft ? { [step.draft.field]: text ?? step.draft.text } : {}) },
      { 'x-acted-by': 'agent' },
    );
    return { status: answer.status, id: step.id };
  };
  const key = async (type: string): Promise<string> =>
    `${type}:${(await one<{ id: string }>("SELECT subject_id AS id FROM work_item WHERE type = $1 AND status = 'OPEN' ORDER BY created_at DESC", [type])).id}`;
  const count = async (table: string): Promise<number> =>
    (await one<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).n;

  it('counts slips between policy numbers', () => {
    expect(slips('NL-200143', 'NL-200134')).toBe(1);
    expect(slips('NL-200134', 'NL-200134')).toBe(0);
    expect(slips('NL-20013', 'NL-200134')).toBe(1);
    expect(slips('NL-999999', 'NL-200134')).toBeGreaterThan(2);
  });

  it('changes nothing while it looks, whatever the task', async () => {
    byRules();
    const before = [
      await count('audit_event'),
      await count('commission_line'),
      await count('message'),
    ];
    const { items } = await grace.get<{ items: Priority[] }>('/api/priorities');
    for (const item of items) {
      const found = await work(item.key);
      expect(found.done).toBe(false);
      expect(found.steps.length > 0 || found.yours !== null, item.title).toBe(true);
    }
    expect([
      await count('audit_event'),
      await count('commission_line'),
      await count('message'),
    ]).toEqual(before);
    expect((await sam.send('POST', '/api/agent/work', { key: 'x:1' })).status).toBe(403);
  });

  it('leaves decisions about people and money owed to a person', async () => {
    byRules();
    const { items } = await grace.get<{ items: Priority[] }>('/api/priorities');
    for (const type of ['COMPLIANCE_REVIEW', 'DOCUMENT', 'DEBT']) {
      const found = await work(items.find((item) => item.key.startsWith(type))?.key ?? '');
      expect(found.steps, type).toEqual([]);
      expect(found.yours, type).not.toBeNull();
    }
    // Claude is not even asked about a restricted one.
    shown = '';
    await work(await key('COMPLIANCE_REVIEW'));
    expect(shown).toBe('');
  });

  it('goes through held pay step by step until it is released', async () => {
    byRules();
    const held = await key('HELD_COMMISSION');
    const first = await work(held);
    expect(first.found[0]).toContain('Annuity best interest');
    const look = await take(first);
    expect(look.id).toMatch(/^training-/);
    expect(look.status).toBe(200);
    let now = await work(held, [look.id]);
    if (!now.done) {
      expect(now.steps[0]?.id).toMatch(/^ask-TRAINING/);
      expect(now.steps[0]?.draft?.text).toContain('Tom Becker');
      const sent = await take(now);
      expect(sent.status).toBe(200);
      now = await work(held, [look.id, sent.id]);
      expect(now).toMatchObject({ done: false, steps: [] });
      // The course arrives, and the pay is released.
      const seller = await one<{ id: string }>("SELECT id FROM party WHERE name = 'Tom Becker'");
      await grace.post(`/api/producers/${seller.id}/training`, {
        course: 'Annuity best interest',
        provider: 'Sample School',
        completedOn: '2026-12-01',
      });
      const later = await work(held);
      if (!later.done) await take(later);
    }
    const again = await work(held);
    expect(again.done || again.found.length > 0).toBe(true);
    const via = await one<{ via: string; actor: string }>(
      "SELECT via, actor FROM audit_event WHERE action = 'MESSAGE_SENT' ORDER BY id DESC",
    );
    expect(via).toEqual({ via: 'AGENT', actor: 'Grace Kim' });
  });

  const event = (id: string, policyNumber: string, amount: string, date: string) =>
    grace.post('/api/events', { sourceEventId: id, policyNumber, kind: 'COLLECTED', amount, date });
  const usual = () =>
    one<{ number: string; amount: string; date: string }>(
      `SELECT y.number, e.amount::text, e.event_date::text AS date FROM premium_event e JOIN policy y ON y.id = e.policy_id
       WHERE e.kind = 'COLLECTED' AND e.status = 'POSTED' AND y.status = 'IN_FORCE' AND y.number LIKE 'NL-2001%' AND y.effective_on < '2026-09-01' ORDER BY e.event_date DESC, y.number LIMIT 1`,
    );

  it('finds the policy behind a mistyped number and matches it', async () => {
    byRules();
    const policy = await usual();
    const wrong = `${policy.number}7`;
    await event('typo-1', wrong, policy.amount, '2026-10-07');
    const typo = await key('SUSPENSE');
    const found = await work(typo);
    expect(found).toMatchObject({
      advised: true,
    });
    expect(found.steps[0]).toMatchObject({ id: `match-${policy.number}`, amount: policy.amount });
    expect(found.steps[0]?.because).toMatch(/one slip away/);
    expect((await take(found)).status).toBe(200);
    expect((await work(typo, ['match'])).done).toBe(true);
    expect(
      await one("SELECT status, resolution FROM premium_event WHERE source_event_id = 'typo-1'"),
    ).toEqual({ status: 'CORRECTED', resolution: `Matched to ${policy.number}` });
  });

  it('sees a copy of a payment and offers to dismiss it', async () => {
    byRules();
    const policy = await usual();
    await event('copy-1', `${policy.number}8`, policy.amount, policy.date);
    const copy = await key('SUSPENSE');
    const found = await work(copy);
    expect(found.steps[0]).toMatchObject({ id: 'dismiss', draft: { field: 'reason' } });
    expect(found.found[0]).toContain('looks like a copy');
    expect((await take(found)).status).toBe(200);
    expect((await work(copy)).done).toBe(true);
  });

  it('does not push a match it is not sure of', async () => {
    byRules();
    await event('nothing-1', 'ZZ-000001', '13.57', '2026-12-23');
    const found = await work(await key('SUSPENSE'));
    expect(found.advised).toBe(false);
    expect(found.steps.map((item) => item.id)).toEqual(['dismiss']);
    // Dismissing needs a reason of the person's own.
    expect((await take(found)).status).toBe(422);
    expect(found.yours).toMatch(/Ask whoever sent the file/);
  });

  it('works out a pay question, corrects it and answers', async () => {
    byRules();
    const asked = await key('DISPUTE');
    const found = await work(asked);
    expect(found.found).toEqual([
      'By the contract it should be $200.00, but $15.50 was posted on NL-200078.',
      'The difference is $184.50.',
    ]);
    expect(found.steps[0]).toMatchObject({ amount: '184.50', body: { amount: '184.50' } });
    expect(found.steps[0]?.because).toMatch(/second person still approves/);
    expect((await take(found, undefined, 'You were right, and it is corrected.')).status).toBe(200);
    expect((await work(asked)).done).toBe(true);
    const line = await one<{ amount: string; kind: string }>(
      "SELECT amount::text, kind FROM commission_line WHERE kind = 'ADJUSTMENT' ORDER BY seq DESC",
    );
    expect(line).toEqual({ amount: '184.50', kind: 'ADJUSTMENT' });
  });

  it('leaves a legal question to a person, with no draft', async () => {
    byRules();
    await sam.post('/api/me/questions', {
      question: 'My lawyer wants to know why I was not paid.',
    });
    const found = await work(await key('DISPUTE'));
    expect(found.steps).toEqual([]);
    expect(found.yours).toMatch(/legal/);
  });

  it('checks a license again, then asks for the right number, then waits', async () => {
    byRules();
    const lost = await key('SYNC_FAILED');
    const first = await work(lost);
    const sync = await take(first);
    expect(sync.id).toMatch(/^sync-/);
    const second = await work(lost, [sync.id]);
    expect(second.steps.map((item) => item.id.replace(/-[0-9a-f-]{36}$/, ''))).toEqual(['ask-npn']);
    expect((await work(lost, [sync.id, second.steps[0]?.id ?? ''])).yours).toMatch(
      /Wait for the right number/,
    );
  });

  describe('with Claude', () => {
    it('lets it choose among the prepared steps and write the message', async () => {
      const { items } = await grace.get<{ items: Priority[] }>('/api/priorities');
      const ending = items.find((item) => item.key.startsWith('EXPIRY:LICENSE'))?.key ?? '';
      script = (request) => {
        const given = JSON.stringify(request.messages);
        expect(given).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/);
        const id = /(P\d+)[^}]*?Remind John Carter/.exec(given)?.[1];
        return Promise.resolve({
          found: ['The Texas license ends Jan 17, 2027.'],
          step: id,
          draft: 'Hello John, please renew your Texas license before Jan 17, 2027. Thank you.',
        });
      };
      const found = await work(ending);
      expect(found).toMatchObject({
        by: 'MODEL',
        advised: true,
        found: ['The Texas license ends Jan 17, 2027.'],
      });
      expect(found.steps[0]).toMatchObject({
        draft: {
          text: 'Hello John, please renew your Texas license before Jan 17, 2027. Thank you.',
        },
      });
      // The other step is still there, and the path is the server's own.
      expect(found.steps).toHaveLength(2);
      expect(found.steps[0]?.path).toMatch(/^\/producers\/[0-9a-f-]{36}\/messages$/);
    });

    it('cannot make up a step, or a figure in a message', async () => {
      const { items } = await grace.get<{ items: Priority[] }>('/api/priorities');
      const ending = items.find((item) => item.key.startsWith('EXPIRY:LICENSE'))?.key ?? '';
      script = () =>
        Promise.resolve({ found: ['Pay everyone.'], step: 'pay-everyone', draft: null });
      expect((await work(ending)).by).toBe('RULES');
      script = () =>
        Promise.resolve({
          found: ['It ends soon.'],
          step: 'P2',
          draft: 'You will get $5,000.00 if you renew.',
        });
      const found = await work(ending);
      expect(found.by).toBe('RULES');
      expect(JSON.stringify(found)).not.toContain('5,000');
    });
  });
});
