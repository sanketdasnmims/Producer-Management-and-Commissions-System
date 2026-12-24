import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PortalSettings, PortalState } from '../src/modules/portal.js';
import { type Client, type World, createWorld, people } from './helpers.js';

let world: World;
let operations: Client;
let sam: Client;
beforeAll(async () => {
  world = await createWorld();
  operations = await world.as(people.operations);
  sam = await world.as(people.sam);
});
afterAll(() => world.close());

const edit = async (change: (settings: PortalSettings) => void) => {
  const { draft } = await operations.get<PortalState>('/api/portal');
  change(draft);
  return operations.send('PUT', '/api/portal/draft', draft);
};

describe('configuring the portal', () => {
  it('keeps a draft away from producers until it is published', async () => {
    await edit((settings) => {
      settings.brand.welcome = 'Hello from the new portal';
    });
    const before = await sam.get<PortalSettings>('/api/me/portal');
    expect(before.brand.welcome).toBe('Welcome back');
    await operations.post('/api/portal/publish');
    const after = await sam.get<PortalSettings>('/api/me/portal');
    expect(after.brand.welcome).toBe('Hello from the new portal');
  });

  it('brings an earlier version back through the draft', async () => {
    await edit((settings) => {
      settings.brand.welcome = 'Second';
    });
    await operations.post('/api/portal/publish');
    const state = await operations.post<PortalState>('/api/portal/versions/1/restore');
    expect(state.draft.brand.welcome).toBe('Hello from the new portal');
    expect(state.live.brand.welcome).toBe('Second');
    await operations.send('DELETE', '/api/portal/draft');
  });

  it('refuses to hide what a producer cannot be cleared without', async () => {
    const response = await edit((settings) => {
      settings.onboarding.steps.find((step) => step.key === 'consent')!.visible = false;
    });
    expect(response).toMatchObject({ status: 422, body: { message: /cannot be hidden/ } });
  });

  it("asks applicants the carrier's own question, and waits for the answer", async () => {
    await edit((settings) => {
      settings.onboarding.steps.push({
        key: 'heard_from',
        kind: 'QUESTION',
        label: 'How did you hear about us?',
        help: '',
        input: 'TEXT',
        visible: true,
        lines: [],
        who: 'EVERYONE',
      });
    });
    await operations.post('/api/portal/publish');
    const started = await world.app.inject({
      method: 'POST',
      url: '/api/public/northfield/applications',
      payload: {
        npn: '71000011',
        name: 'Asked',
        email: 'a@example.com',
        states: ['OH'],
        lines: ['LIFE'],
      },
    });
    const headers = { 'x-application-token': started.json<{ token: string }>().token };
    const url = '/api/public/northfield/application';
    const stateOf = async (): Promise<string | undefined> =>
      (await world.app.inject({ url, headers }))
        .json<{ steps: { key: string; state: string }[] }>()
        .steps.find((step) => step.key === 'heard_from')?.state;
    expect(await stateOf()).toBe('TODO');
    const payload = { step: 'question', key: 'heard_from', answer: 'A friend' };
    await world.app.inject({ method: 'POST', url, headers, payload });
    expect(await stateOf()).toBe('DONE');
  });

  it('is closed to producers and to other carriers', async () => {
    expect((await sam.send('POST', '/api/portal/publish')).status).toBe(403);
    const harbor = await world.as(people.harborOperations);
    const { live } = await harbor.get<PortalState>('/api/portal');
    expect(live.brand.displayName).toBe('Harbor Group Benefits');
  });
});

describe('looking at the portal as a producer', () => {
  it('shows exactly what that producer sees, and cannot change anything', async () => {
    const [party] = await operations.get<{ id: string }[]>('/api/producers?search=Sam');
    const headers = { 'x-view-as': party!.id };
    const seen = await operations.send('GET', '/api/me/home', undefined, headers);
    expect(seen.body).toEqual(await sam.get('/api/me/home'));
    const [line] = await sam.get<{ id: string }[]>('/api/me/lines');
    const asked = await operations.send(
      'POST',
      '/api/me/disputes',
      { lineId: line!.id, question: 'Is this right?' },
      headers,
    );
    expect(asked).toMatchObject({ status: 403, body: { message: /preview/ } });
  });

  it('does nothing for a producer who tries it on someone else', async () => {
    const [john] = await operations.get<{ id: string }[]>('/api/producers?search=John');
    const seen = await sam.send('GET', '/api/me/profile', undefined, { 'x-view-as': john!.id });
    expect(seen.body).toMatchObject({ name: 'Sam Rivera' });
  });
});

describe('trying a plan', () => {
  it('pays an imaginary sale, now and with changes that are not live', async () => {
    const [party] = await operations.get<{ id: string }[]>('/api/producers?search=John');
    const { id } = await operations.post<{ id: string }>('/api/change-sets', { title: 'Try' });
    await operations.post(`/api/change-sets/${id}/changes`, {
      type: 'SET_RATE',
      planCode: 'LIFE_LEVEL',
      level: 'STREET',
      yearFrom: 1,
      yearTo: 99,
      value: 22,
      effectiveFrom: '2027-02-01',
    });
    const sale = {
      productCode: 'WL10',
      state: 'TX',
      premium: '10000',
      changeSetId: id,
      sellers: [{ partyId: party!.id, planCode: 'LIFE_LEVEL', pct: '100' }],
    };
    const count = async (): Promise<number> =>
      (await operations.get<unknown[]>('/api/policies')).length;
    const before = await count();
    const result = await operations.post<{
      now: { total: string; lines: { partyName: string; amount: string }[] };
      withChanges: { lines: { partyName: string; amount: string }[] };
    }>('/api/what-if', sale);
    const john = (lines: { partyName: string; amount: string }[]): string =>
      lines.find((line) => line.partyName === 'John Carter')!.amount;
    expect(john(result.now.lines)).toBe('2000.00');
    expect(john(result.withChanges.lines)).toBe('2200.00');
    expect(result.now.total).toBe('2600.00');
    expect(await count()).toBe(before);
  });
});
