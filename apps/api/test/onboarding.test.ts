import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type World, createWorld, people } from './helpers.js';

interface View {
  id: string;
  status: string;
  steps: { key: string; state: string; detail: string }[];
}

let world: World;
beforeAll(async () => {
  world = await createWorld();
});
afterAll(() => world.close());

const apply = async (npn: string, lines: string[] = ['LIFE'], states = ['OH']): Promise<string> => {
  const response = await world.app.inject({
    method: 'POST',
    url: '/api/public/northfield/applications',
    payload: { npn, name: `Test ${npn}`, email: 'test@example.com', states, lines },
  });
  expect(response.statusCode).toBe(200);
  return response.json<{ token: string }>().token;
};
const answer = (token: string, payload: object) =>
  world.app.inject({
    method: 'POST',
    url: '/api/public/northfield/application',
    headers: { 'x-application-token': token },
    payload,
  });
const finish = async (token: string): Promise<View> => {
  await answer(token, {
    step: 'insurance',
    carrier: 'Sample Casualty',
    limit: 1_000_000,
    expiresOn: '2027-12-31',
  });
  await answer(token, { step: 'consent', agreed: true });
  return (await answer(token, { step: 'signature', signedName: 'Test Person' })).json<View>();
};
const partyFor = async (npn: string): Promise<string> => {
  const admin = await world.as(people.operations);
  return (await admin.get<{ id: string }[]>(`/api/producers?search=${npn}`))[0]!.id;
};

describe('onboarding (ONB)', () => {
  it('takes a clean applicant from NPN to cleared with no person involved', async () => {
    const view = await finish(await apply('70000011'));
    expect(view.status).toBe('APPROVED');
    const admin = await world.as(people.operations);
    const producer = await admin.get<{
      status: string;
      clearance: {
        state: string;
        productLine: string;
        cleared: boolean;
        requirements: { met: boolean; reason: string }[];
      }[];
    }>(`/api/producers/${await partyFor('70000011')}`);
    const cell = producer.clearance.find(
      (item) => item.state === 'OH' && item.productLine === 'LIFE',
    )!;
    expect(producer.status).toBe('ACTIVE');
    expect(cell.requirements.filter((rule) => !rule.met).map((rule) => rule.reason)).toEqual([]);
  });

  it('stops for a person on a background finding, and only operations can decide', async () => {
    const view = await finish(await apply('70000017'));
    expect(view.status).toBe('IN_PROGRESS');
    const id = await partyFor('70000017');
    const admin = await world.as(people.operations);
    const decision = { kind: 'BACKGROUND', clear: true, reason: 'Older than ten years' };
    const sam = await world.as(people.sam);
    expect((await sam.send('POST', `/api/producers/${id}/checks`, decision)).status).toBe(403);
    // Alex works in operations too, but was not given access to sensitive records (ONB-17).
    const alex = await world.as(people.second);
    expect((await alex.send('POST', `/api/producers/${id}/checks`, decision)).status).toBe(403);
    await admin.post(`/api/producers/${id}/checks`, decision);
    const [review] = (
      await admin.get<{ type: string; subjectId: string; title: string }[]>('/api/work-items')
    ).filter((item) => item.title === 'Approve Test 70000017');
    await admin.post(`/api/onboarding/${review!.subjectId}/approve`);
    expect((await admin.get<{ status: string }>(`/api/producers/${id}`)).status).toBe('ACTIVE');
  });

  it('holds a regulatory action until compliance decides, even when screening is clear', async () => {
    const view = await finish(await apply('70000028'));
    expect(view.steps.find((step) => step.key === 'checks')?.state).toBe('WAITING');
    const admin = await world.as(people.operations);
    await admin.post(`/api/producers/${await partyFor('70000028')}/checks`, {
      kind: 'BACKGROUND',
      clear: false,
      reason: 'Open regulatory matter',
    });
    const open = await admin.get<{ npn: string }[]>('/api/onboarding');
    expect(open.map((item) => item.npn)).not.toContain('70000028');
  });

  it("does not accept a producer's own word for training (TRN-7)", async () => {
    const token = await apply('70000033', ['ANNUITY']);
    await answer(token, {
      step: 'training',
      course: 'Annuity best interest',
      provider: 'Self',
      completedOn: '2026-10-01',
    });
    const view = await finish(token);
    expect(view.steps.find((step) => step.key === 'training')?.state).toBe('TODO');
    const admin = await world.as(people.operations);
    await admin.post(`/api/producers/${await partyFor('70000033')}/training/verify`);
    expect(
      (await admin.get<{ status: string }>(`/api/producers/${await partyFor('70000033')}`)).status,
    ).toBe('ACTIVE');
  });

  it('refuses cover below the minimum and a second application for the same NPN', async () => {
    const token = await apply('70000044');
    const low = await answer(token, {
      step: 'insurance',
      carrier: 'X Mutual',
      limit: 500_000,
      expiresOn: '2027-12-31',
    });
    expect(low.statusCode).toBe(422);
    const again = await world.app.inject({
      method: 'POST',
      url: '/api/public/northfield/applications',
      payload: {
        npn: '70000044',
        name: 'Test',
        email: 't@example.com',
        states: ['OH'],
        lines: ['LIFE'],
      },
    });
    expect(again.statusCode).toBe(409);
  });

  it('opens an application only with its own secret', async () => {
    const response = await world.app.inject({
      url: '/api/public/northfield/application',
      headers: { 'x-application-token': 'a-guess-that-is-long-enough' },
    });
    expect(response.statusCode).toBe(404);
  });

  it('reads a certificate, and marks what a person must check', async () => {
    const token = await apply('70000055');
    const response = await world.app.inject({
      method: 'POST',
      url: '/api/public/northfield/application/read-certificate',
      headers: { 'x-application-token': token },
      payload: {
        name: 'certificate.txt',
        mediaType: 'text/plain',
        base64: Buffer.from(
          'Insurer: Sample Casualty Co.\nLimit per claim: $1,000,000\nPolicy period: 01/01/2026 to 12/31/2027',
        ).toString('base64'),
      },
    });
    expect(response.json()).toMatchObject({
      result: { limit: { value: '1000000' }, expiresOn: { value: '2027-12-31' } },
      confirm: ['carrier'],
    });
  });

  it('never tells the applicant what a check found', async () => {
    const view = await finish(await apply('70000067'));
    expect(JSON.stringify(view)).not.toMatch(/felony/i);
  });
});
