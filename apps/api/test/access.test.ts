import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, type World, createWorld, people } from './helpers.js';

let world: World;
let admin: Client;
let harbor: Client;
beforeAll(async () => {
  world = await createWorld();
  admin = await world.as(people.operations);
  harbor = await world.as(people.harborOperations);
});
afterAll(() => world.close());

describe('carrier isolation (NFR-9)', () => {
  it('lists only the carrier the person belongs to', async () => {
    const names = (await harbor.get<{ name: string }[]>('/api/producers')).map((row) => row.name);
    expect(names).toEqual(['Felicity Ward', 'Pier Nine Agency']);
  });

  it("answers as if another carrier's record does not exist", async () => {
    const [producer] = await admin.get<{ id: string }[]>('/api/producers?search=John');
    expect((await harbor.send('GET', `/api/producers/${producer!.id}`)).status).toBe(404);
    const lines = await harbor.get<unknown[]>(`/api/lines?partyId=${producer!.id}`);
    expect(lines).toEqual([]);
  });

  it('is enforced by the database even when a query has no filter', async () => {
    const [tenant] = await world.db.system((tx) =>
      tx.query<{ id: string }>("SELECT id FROM tenant WHERE slug = 'harbor'"),
    );
    const seen = await world.db.tenant(tenant!.id, (tx) =>
      tx.query<{ tenant_id: string }>('SELECT DISTINCT tenant_id FROM commission_line'),
    );
    expect(seen).toEqual([{ tenant_id: tenant!.id }]);
  });

  it('refuses to write a row for another carrier', async () => {
    const tenants = await world.db.system((tx) =>
      tx.query<{ id: string }>('SELECT id FROM tenant ORDER BY slug'),
    );
    await expect(
      world.db.tenant(tenants[0]!.id, (tx) =>
        tx.query("INSERT INTO party (tenant_id, kind, name) VALUES ($1, 'PERSON', 'Intruder')", [
          tenants[1]!.id,
        ]),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('keeps password hashes away from business code', async () => {
    const [tenant] = await world.db.system((tx) =>
      tx.query<{ id: string }>('SELECT id FROM tenant'),
    );
    await expect(
      world.db.tenant(tenant!.id, (tx) => tx.query('SELECT password_hash FROM app_user')),
    ).rejects.toThrow(/permission denied/);
  });
});

describe('rights', () => {
  it('needs a session for every business route', async () => {
    for (const url of ['/api/producers', '/api/me/home', '/api/runs', '/api/configuration']) {
      expect((await world.app.inject({ url })).statusCode).toBe(401);
    }
  });

  it('keeps a producer out of carrier screens', async () => {
    const sam = await world.as(people.sam);
    for (const url of [
      '/api/producers',
      '/api/lines',
      '/api/runs',
      '/api/change-sets',
      '/api/portal',
    ]) {
      expect((await sam.send('GET', url)).status).toBe(403);
    }
  });

  it('shows an agency its team without what they are paid', async () => {
    const agency = await world.as(people.agency);
    const team = await agency.get<Record<string, unknown>[]>('/api/me/team');
    expect(team.map((row) => row.name)).toContain('Sam Rivera');
    expect(Object.keys(team[0]!)).not.toContain('earned');
    const lines = await agency.get<{ partyName: string }[]>('/api/me/lines');
    expect(new Set(lines.map((line) => line.partyName))).toEqual(new Set(['Blue Ridge Partners']));
  });

  it('refuses a change sent from another site', async () => {
    const response = await world.app.inject({
      method: 'POST',
      url: '/api/session/demo',
      headers: { origin: 'https://evil.example' },
      payload: { email: people.operations },
    });
    expect(response.statusCode).toBe(403);
  });

  it('gives the same answer for a wrong password and an unknown person', async () => {
    const attempt = (email: string) =>
      world.app.inject({ method: 'POST', url: '/api/session', payload: { email, password: 'x' } });
    const [known, unknown] = [
      await attempt(people.operations),
      await attempt('nobody@example.com'),
    ];
    expect(known.statusCode).toBe(401);
    expect(known.json()).toEqual(unknown.json());
  });
});

describe('history (NFR-12)', () => {
  it('cannot be edited or deleted, even with full database rights', async () => {
    await expect(
      world.db.system((tx) => tx.query("UPDATE audit_event SET summary = 'x'")),
    ).rejects.toThrow(/cannot be changed/);
    await expect(world.db.system((tx) => tx.query('DELETE FROM audit_event'))).rejects.toThrow(
      /cannot be changed/,
    );
  });

  it('refuses to rewrite the amount on a posted line', async () => {
    await expect(
      world.db.system((tx) => tx.query('UPDATE commission_line SET amount = amount + 1')),
    ).rejects.toThrow(/post a correction/);
  });
});
