import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { codeAt, counterNow } from '../src/modules/second-step.js';
import {
  type Client,
  TODAY,
  type World,
  applicant,
  createWorld,
  finishApplication,
  people,
} from './helpers.js';

interface Line {
  partyName: string;
  kind: string;
  amount: string;
  trace: { label: string; detail: string }[];
}

let world: World;
let grace: Client;
let alex: Client;
let ids: Map<string, string>;
const idOf = (name: string): string => ids.get(name) ?? '';
beforeAll(async () => {
  world = await createWorld();
  grace = await world.as(people.operations);
  alex = await world.as(people.second);
  const rows = await grace.get<{ id: string; name: string }[]>('/api/producers');
  ids = new Map(rows.map((row) => [row.name, row.id]));
}, 120_000);
afterAll(() => world.close());

const sell = (number: string, seller: string, over: object = {}) =>
  grace.post<{ id: string }>('/api/policies', {
    number,
    productCode: 'WL10',
    state: 'OH',
    customer: 'Test',
    saleDate: TODAY,
    effectiveOn: TODAY,
    termEndsOn: '2036-12-24',
    annualPremium: '12000',
    monthlyPremium: '1000',
    sellers: [{ partyId: idOf(seller), premiumPct: '100' }],
    ...over,
  });
const linesOn = async (id: string): Promise<Line[]> => grace.get(`/api/lines?policyId=${id}`);

describe('signing in (UX-12)', () => {
  const EMAIL = 'new.producer@example.com';
  const PASSWORD = 'a long enough password';
  let secret = '';
  const post = async (path: string, payload: object, app = 'portal') => {
    const response = await world.app.inject({
      method: 'POST',
      url: `/api/session${path}`,
      headers: { 'x-app': app },
      payload,
      remoteAddress: `10.0.0.${Math.floor(Math.random() * 250) + 1}`,
    });
    return { status: response.statusCode, body: response.json(), cookies: response.cookies };
  };
  beforeAll(async () => {
    const person = await applicant(world, { npn: '70000300', email: EMAIL });
    await finishApplication(person);
    await grace.post(`/api/onboarding/${person.id}/approve`);
    await person.send('/application/sign-in', { password: PASSWORD });
  });

  it('needs a second step, and a code works once', async () => {
    const first = await post('', { email: EMAIL, password: PASSWORD });
    expect(first.body.next).toBe('SET_UP');
    expect(first.cookies).toEqual([]);
    secret = first.body.secret as string;
    const code = codeAt(secret, counterNow());
    const done = await post('', { email: EMAIL, password: PASSWORD, code }, 'operations');
    // Asked for Operations, but the account decides, so they are pointed to the portal.
    expect(done.body).toMatchObject({ next: 'DONE', app: 'portal', wrongApp: true });
    expect(done.cookies.map((cookie) => cookie.name)).toEqual(['pmc_portal']);
    expect((await post('', { email: EMAIL, password: PASSWORD })).body).toEqual({ next: 'CODE' });
    expect((await post('', { email: EMAIL, password: PASSWORD, code })).status).toBe(401);
  });

  it('says the same thing for an unknown email, a wrong password and a locked account', async () => {
    const unknown = await post('', { email: 'nobody@example.com', password: 'x' });
    const answers = [];
    for (let index = 0; index < 6; index += 1)
      answers.push(await post('', { email: EMAIL, password: 'wrong' }));
    const locked = await post('', { email: EMAIL, password: PASSWORD });
    expect(locked.status).toBe(401);
    for (const answer of [...answers, locked]) expect(answer.body).toEqual(unknown.body);
  });

  it('resets a password once, ends open sessions, and never says who has an account', async () => {
    expect((await post('/forgot', { email: 'nobody@example.com' })).body.demoPath).toBeNull();
    const { demoPath } = (await post('/forgot', { email: EMAIL })).body as { demoPath: string };
    const token = demoPath.split('reset=')[1];
    expect((await post('/reset', { token, password: 'short' })).status).toBe(422);
    const password = 'another long password';
    expect((await post('/reset', { token, password })).status).toBe(200);
    expect((await post('/reset', { token, password })).status).toBe(409);
    expect((await post('', { email: EMAIL, password: PASSWORD })).status).toBe(401);
    expect((await post('', { email: EMAIL, password })).body).toEqual({ next: 'CODE' });
  });

  it('signs operations people in to both apps at once', async () => {
    const response = await post('/demo', { email: people.operations }, 'operations');
    expect(response.cookies.map((cookie) => cookie.name).sort()).toEqual([
      'pmc_operations',
      'pmc_portal',
    ]);
  });
});

describe('a limit on what is paid early (FIX-11)', () => {
  it('reduces an advance over the limit and says why', async () => {
    await grace.post(`/api/producers/${idOf('Sam Rivera')}/contract`, {
      level: 'STREET',
      advanceMonths: 9,
      recoveryPct: 50,
      advanceCap: '100.00',
      advanceCapMonths: 1,
      effectiveFrom: TODAY,
    });
    const { id } = await sell('NL-CAP-1', 'Sam Rivera', {
      productCode: 'TERM20',
      termEndsOn: '2046-12-24',
    });
    await grace.post('/api/events', {
      sourceEventId: 'cap-1',
      policyNumber: 'NL-CAP-1',
      date: TODAY,
      kind: 'ISSUED',
      amount: '12000',
    });
    const advance = (await linesOn(id)).find((line) => line.kind === 'ADVANCE');
    expect(Number(advance?.amount)).toBeLessThanOrEqual(100);
    expect(JSON.stringify(advance?.trace)).toMatch(/Reduced/);
  });
});

describe('changing how an advance is recovered (FIX-34)', () => {
  it('waits for a second person, then counts', async () => {
    const debt = (await grace.get<{ id: string; balance: string }[]>('/api/advances'))[0]!;
    const change = { action: 'SPREAD', perRun: '50.00', reason: 'Agreed by phone' };
    await grace.post(`/api/advances/${debt.id}`, change);
    expect((await grace.send('POST', `/api/advances/${debt.id}`, change)).status).toBe(409);
    const task = (
      await grace.get<{ type: string; subjectId: string; assignee: string }[]>('/api/work-items')
    ).find((item) => item.type === 'RECOVERY_APPROVAL')!;
    expect(task.assignee).toBe('Alex Morgan');
    const decide = (who: Client) =>
      who.send('POST', `/api/recovery/${task.subjectId}`, { approve: true });
    expect((await decide(grace)).status).toBe(403);
    expect((await decide(alex)).status).toBe(200);
    const [now] = (await grace.get<{ id: string; perRun: string }[]>('/api/advances')).filter(
      (row) => row.id === debt.id,
    );
    expect(now?.perRun).toBe('50.00');
  });
});

describe('moving a book of business (FIX-24)', () => {
  it('pays the new producer from the day it moved, and leaves the past alone', async () => {
    const { id } = await sell('NL-MOVE-1', 'John Carter');
    const collect = (sourceEventId: string, date: string) =>
      grace.post('/api/events', {
        sourceEventId,
        policyNumber: 'NL-MOVE-1',
        date,
        kind: 'COLLECTED',
        amount: '1000',
      });
    await collect('move-1', TODAY);
    const request = {
      fromId: idOf('John Carter'),
      toId: idOf('Sam Rivera'),
      policyIds: [id],
      effectiveFrom: '2027-01-01',
      reason: 'John is retiring',
    };
    const preview = await grace.post<{ policies: { number: string }[]; notes: string[] }>(
      '/api/transfers/preview',
      request,
    );
    expect(preview.policies.map((policy) => policy.number)).toEqual(['NL-MOVE-1']);
    expect(preview.notes.join(' ')).toContain('goes to Sam Rivera');
    const refused = await grace.send('POST', '/api/transfers', {
      ...request,
      effectiveFrom: TODAY,
    });
    expect(refused.status).toBe(409);
    expect(await grace.post('/api/transfers', request)).toEqual({ moved: 1 });
    await collect('move-2', '2027-01-15');
    const lines = (await linesOn(id)).filter((line) => line.kind === 'COMMISSION');
    expect(lines.map((line) => line.partyName).sort()).toEqual(['John Carter', 'Sam Rivera']);
  });
});

describe("ending a producer's contract (FIX-08)", () => {
  it('can be set ahead, taken back, and closes everything on the day', async () => {
    const id = idOf('Maya Chen');
    const maya = () =>
      grace.get<{ status: string; appointments: { status: string }[]; endedOn: string | null }>(
        `/api/producers/${id}`,
      );
    const preview = await grace.get<{ appointments: unknown[]; policies: number }>(
      `/api/producers/${id}/ending`,
    );
    expect(preview.appointments.length).toBeGreaterThan(0);
    const end = (endsOn: string) =>
      grace.post(`/api/producers/${id}/ending`, {
        endsOn,
        reason: 'Moving away',
        renewals: 'STOP',
      });
    await end('2027-03-31');
    expect(await maya()).toMatchObject({ status: 'ACTIVE', endedOn: '2027-03-31' });
    expect((await grace.send('DELETE', `/api/producers/${id}/ending`)).status).toBe(200);
    expect((await maya()).endedOn).toBeNull();
    await end(TODAY);
    const closed = await maya();
    expect(closed.status).toBe('TERMINATED');
    expect(closed.appointments.some((item) => item.status === 'ACTIVE')).toBe(false);
    const tasks = await grace.get<{ title: string }[]>('/api/work-items');
    if (preview.policies > 0)
      expect(tasks.map((task) => task.title)).toContain('Finish closing Maya Chen');
  });
});

describe('changes the agent makes to pay (FIX-38)', () => {
  it('go live only when a different person releases them', async () => {
    const agent = { 'x-acted-by': 'agent' };
    const send = (path: string, body?: object) =>
      grace.send('POST', `/api/change-sets${path}`, body, agent);
    const { id } = (await send('', { title: 'Agent rate', prompt: 'x' })).body as { id: string };
    const config = await grace.get<{
      rates: { id: string; value: string; planCode: string }[];
    }>('/api/configuration');
    const rate = config.rates[0]!;
    await send(`/${id}/changes`, {
      type: 'SET_PLAN',
      planCode: rate.planCode,
      name: 'Renamed by the agent',
      renewalHierarchy: 'AT_ISSUE',
      advanceCap: '5000.00',
    });
    await send(`/${id}/test`);
    const own = await grace.send('POST', `/api/change-sets/${id}/release`);
    expect(own.status).toBe(403);
    expect((await alex.send('POST', `/api/change-sets/${id}/release`)).status).toBe(200);
  });
});
