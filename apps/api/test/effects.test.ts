import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, type World, createWorld, people } from './helpers.js';

let world: World;
let grace: Client;
let ids: Map<string, string>;
beforeAll(async () => {
  world = await createWorld();
  grace = await world.as(people.operations);
  const rows = await grace.get<{ id: string; name: string }[]>('/api/producers');
  ids = new Map(rows.map((row) => [row.name, row.id]));
});
afterAll(() => world.close());

interface Effect {
  readonly people: number;
  readonly biggest: { readonly name: string; readonly before: string; readonly after: string }[];
}

describe('what a change does, before it is saved (UX-08, UI-11)', () => {
  it('shows pay before and after a move, and the policies, and saves nothing', async () => {
    const move = {
      partyId: ids.get('Sam Rivera'),
      uplineId: ids.get('Summit Marketing'),
      productLine: null,
      effectiveFrom: '2027-01-01',
    };
    const count = () =>
      world.db.system((tx) => tx.query('SELECT count(*) FROM hierarchy_link')) as Promise<unknown>;
    const before = await count();
    const effect = await grace.post<Effect>('/api/changes/effect', {
      type: 'MOVE_PRODUCER',
      partyName: 'Sam Rivera',
      uplineName: 'Summit Marketing',
      ...move,
    });
    const lakeside = effect.biggest.find((row) => row.name === 'Lakeside Agency');
    expect(Number(lakeside?.after)).toBeLessThan(Number(lakeside?.before));
    const preview = await grace.post<{ policies: number; examples: unknown[] }>(
      '/api/hierarchy/preview',
      { ...move, kind: 'COMPENSATION', reason: 'Test' },
    );
    expect(preview.policies).toBeGreaterThan(0);
    expect(preview.examples.length).toBeGreaterThan(0);
    expect(await count()).toEqual(before);
  });

  it('tries new contract terms without saving them', async () => {
    const url = `/api/producers/${ids.get('Sam Rivera')}`;
    const terms = {
      level: 'GA',
      advanceMonths: 0,
      recoveryPct: 50,
      effectiveFrom: '2026-12-24',
    };
    const effect = await grace.post<Effect & { openPolicies: number }>(
      `${url}/contract/preview`,
      terms,
    );
    expect(effect.people).toBeGreaterThan(0);
    expect(effect.openPolicies).toBeGreaterThan(0);
    const { contracts } = await grace.get<{ contracts: { level: string }[] }>(url);
    expect(contracts[0]?.level).toBe('STREET');
  });

  it('shows who earns on a sale, with amounts', async () => {
    const [example] = await grace.get<{ lines: { partyName: string; amount: string }[] }[]>(
      `/api/producers/${ids.get('Sam Rivera')}/sale-example`,
    );
    expect(example?.lines[0]).toMatchObject({ partyName: 'Sam Rivera', amount: '800.00' });
    expect(example?.lines.length).toBeGreaterThan(1);
  });

  it('shows the details of a finding only to people who may see them (UX-04)', async () => {
    const task = (await grace.get<{ id: string; type: string }[]>('/api/work-items')).find(
      (item) => item.type === 'COMPLIANCE_REVIEW',
    );
    const url = `/api/work-items/${task?.id}/evidence`;
    const labels = (await grace.get<{ facts: { label: string }[] }>(url)).facts.map(
      (fact) => fact.label,
    );
    expect(labels).toContain('Matched on');
    const alex = await world.as(people.second);
    expect((await alex.get<{ facts: unknown[] }>(url)).facts).toEqual([]);
  });
});
