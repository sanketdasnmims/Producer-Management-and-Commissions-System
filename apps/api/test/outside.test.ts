import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type Client,
  type World,
  applicant,
  certificate,
  createWorld,
  finishApplication,
  people,
} from './helpers.js';

let world: World;
let grace: Client;
beforeAll(async () => {
  world = await createWorld();
  grace = await world.as(people.operations);
});
afterAll(() => world.close());

const pretend = (key: string, how: 'DOWN' | 'SLOW' | null) =>
  grace.put(`/api/services/${key}/pretend`, { how });
const service = async (key: string) =>
  (
    await grace.get<
      {
        key: string;
        state: string;
        waiting: number;
        problem: string;
        lastSuccessAt: string | null;
      }[]
    >('/api/services')
  ).find((item) => item.key === key);
const retry = (key: string) => grace.post<{ said: string }>(`/api/services/${key}/retry`);
const checksOf = (id: string) =>
  world.db.system((tx) =>
    tx.query<{ kind: string; result: string }>(
      `SELECT kind, result FROM credential_check WHERE party_id = $1 AND kind <> 'INSURANCE' ORDER BY kind`,
      [id],
    ),
  );
const idOf = async (npn: string) =>
  (
    await world.db.system((tx) =>
      tx.query<{ id: string }>('SELECT id FROM party WHERE npn = $1', [npn]),
    )
  )[0]?.id ?? '';

describe('outside services that fail (FIX-13)', () => {
  it.each(['DOWN', 'SLOW'] as const)(
    'never counts a background check as passed when the service is %s',
    async (how) => {
      const npn = how === 'DOWN' ? '70000401' : '70000402';
      const person = await applicant(world, { npn });
      await pretend('screening', how);
      const view = await finishApplication(person);
      expect(view.status).not.toBe('APPROVED');
      const id = await idOf(npn);
      expect((await checksOf(id)).map((row) => row.result)).toEqual(['PENDING', 'PENDING']);
      expect(await service('screening')).toMatchObject({ state: 'DOWN', waiting: 1 });
      const tasks = await grace.get<{ title: string; subjectId: string }[]>('/api/work-items');
      expect(tasks.find((task) => task.subjectId === id)?.title).toMatch(/check not done/);
      // Still down: trying again changes nothing.
      expect((await retry('screening')).said).toMatch(/1 still waiting/);
      await pretend('screening', null);
      expect((await retry('screening')).said).toMatch(/1 applicant screened. 0 still/);
      expect((await checksOf(id)).map((row) => row.result)).toEqual(['CLEAR', 'CLEAR']);
      expect(await service('screening')).toMatchObject({ state: 'WORKING', waiting: 0 });
    },
  );

  it('keeps an email that could not go out, and sends it later once', async () => {
    const sam = (await grace.get<{ id: string; name: string }[]>('/api/producers')).find(
      (item) => item.name === 'Sam Rivera',
    )?.id;
    const status = async () =>
      (
        await grace.get<{ subject: string; status: string }[]>(`/api/producers/${sam}/messages`)
      ).filter((item) => item.subject === 'Outage test');
    await pretend('mail', 'DOWN');
    await grace.post(`/api/producers/${sam}/messages`, { subject: 'Outage test', body: 'Hello' });
    expect(await status()).toMatchObject([{ status: 'WAITING' }]);
    await pretend('mail', null);
    expect((await retry('mail')).said).toMatch(/1 message sent/);
    expect(await status()).toMatchObject([{ status: 'SENT' }]);
    expect((await retry('mail')).said).toMatch(/0 messages sent/);
  });

  it('gives the same answer to a password reset when email is down', async () => {
    await pretend('mail', 'DOWN');
    const ask = (email: string) =>
      world.app.inject({ method: 'POST', url: '/api/session/forgot', payload: { email } });
    const [known, unknown] = [await ask(people.sam), await ask('nobody@example.com')];
    await pretend('mail', null);
    expect([known.statusCode, unknown.statusCode]).toEqual([200, 200]);
  });

  it('refuses a new bank account and keeps the old one when the bank service is down', async () => {
    const sam = await world.as(people.sam);
    const bankOf = async () => (await sam.get<{ bank: unknown }>('/api/me/profile')).bank;
    const before = await bankOf();
    await pretend('vault', 'DOWN');
    const answer = await sam.send('PUT', '/api/me/bank', {
      bankName: 'New Bank',
      holder: 'Sam Rivera',
      accountType: 'CHECKING',
      routing: '021000021',
      account: '12345678',
    });
    await pretend('vault', null);
    expect(answer.status).toBe(503);
    expect(JSON.stringify(answer.body)).not.toContain('12345678');
    expect(await bankOf()).toEqual(before);
  });

  it('holds a filing back when it was not sent, and never sends twice when unsure', async () => {
    const state = async (id: string) =>
      (
        await world.db.system((tx) =>
          tx.query<{ status: string; reason: string }>(
            'SELECT status, reason FROM appointment_filing WHERE id = $1',
            [id],
          ),
        )
      )[0];
    const draft = async () => {
      const [row] = await world.db.system((tx) =>
        tx.query<{ id: string }>(
          `INSERT INTO appointment_filing (tenant_id, party_id, action, state, line_of_authority, status, created_by)
           SELECT tenant_id, id, 'RENEW', 'NV', 'LIFE', 'DRAFT', 'Test' FROM party WHERE name = 'Sam Rivera' LIMIT 1 RETURNING id`,
        ),
      );
      return row?.id ?? '';
    };
    const first = await draft();
    await pretend('appointments', 'DOWN');
    await grace.post(`/api/filings/${first}/submit`);
    expect(await state(first)).toMatchObject({
      status: 'DRAFT',
      reason: expect.stringMatching(/Not sent/),
    });
    await pretend('appointments', null);
    expect((await retry('appointments')).said).toMatch(/1 filing sent/);
    expect((await state(first))?.status).toBe('ACCEPTED');

    const second = await draft();
    await pretend('appointments', 'SLOW');
    await grace.post(`/api/filings/${second}/submit`);
    await pretend('appointments', null);
    expect((await state(second))?.reason).toMatch(/may already have it/);
    expect((await retry('appointments')).said).toMatch(/0 filings sent.*1 still waiting/);
    expect((await state(second))?.status).toBe('DRAFT');
  });

  it('lets only Operations in a demo pretend', async () => {
    const sam = await world.as(people.sam);
    expect((await sam.send('PUT', '/api/services/mail/pretend', { how: 'DOWN' })).status).toBe(403);
  });
});

describe('courses and hours from training providers (FIX-33)', () => {
  it('matches them by NPN and counts the hours once', async () => {
    const person = await applicant(world, { npn: '70000404' });
    await person.cover(certificate());
    const id = await idOf('70000404');
    await retry('training');
    await retry('training');
    const credits = await world.db.system((tx) =>
      tx.query<{ hours: string; source: string }>(
        'SELECT hours::text, source FROM education_credit WHERE party_id = $1',
        [id],
      ),
    );
    expect(credits).toEqual([{ hours: '3.0', source: 'Training provider simulator' }]);
  });
});
