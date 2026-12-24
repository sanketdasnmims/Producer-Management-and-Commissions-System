import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type Client,
  type World,
  applicant,
  createWorld,
  finishApplication,
  people,
} from './helpers.js';

let world: World;
let grace: Client;
let alex: Client;
let samId: string;
beforeAll(async () => {
  world = await createWorld();
  grace = await world.as(people.operations);
  alex = await world.as(people.second);
  samId = (await (await world.as(people.sam)).get<{ id: string }>('/api/me/profile')).id;
});
afterAll(() => world.close());

interface All {
  workflows: { id: string; tested: boolean; isOn: boolean; running: number }[];
  templates: { name: string; steps: object[] }[];
  people: { id: string; name: string }[];
}
const all = () => grace.get<All>('/api/workflows');
const fromTemplate = async (name: string, change: object = {}) => {
  const { templates } = await all();
  const index = templates.findIndex((item) => item.name === name);
  const { id } = await grace.post<{ id: string }>('/api/workflows', { template: index });
  await grace.put(`/api/workflows/${id}`, { ...templates[index], ...change });
  return id;
};
const goLive = async (id: string, who: Client = grace) => {
  await grace.post(`/api/workflows/${id}/test`, { partyId: samId });
  await who.post(`/api/workflows/${id}/live`);
};
interface Run {
  name: string;
  finishedAt: string | null;
  steps: { id: string; label: string; status: string; owner: string | null; dueOn: string }[];
}
const runsOf = (id: string) => grace.get<Run[]>(`/api/producers/${id}/workflows`);
const partyOf = async (npn: string) =>
  (
    await world.db.system((tx) =>
      tx.query<{ id: string }>('SELECT id FROM party WHERE npn = $1', [npn]),
    )
  )[0]?.id ?? '';

describe('workflows a carrier sets up (FIX-14)', () => {
  it('must be tested before it goes live, and tested again after a change', async () => {
    const id = await fromTemplate('After a move');
    expect((await grace.send('POST', `/api/workflows/${id}/live`)).status).toBe(409);
    const plan = await grace.post<{ steps: { label: string; needed: boolean; why: string }[] }>(
      `/api/workflows/${id}/test`,
      { partyId: samId },
    );
    expect(plan.steps.map((step) => step.needed)).toEqual([true, false]);
    expect(plan.steps[1]?.why).toMatch(/only when others are below them/);
    expect(await runsOf(samId)).toEqual([]);
    const { templates } = await all();
    await grace.put(
      `/api/workflows/${id}`,
      templates.find((item) => item.name === 'After a move') ?? {},
    );
    expect((await all()).workflows.find((item) => item.id === id)?.tested).toBe(false);
  });

  it('refuses steps that wait for each other, and approval stops on other events', async () => {
    const step = (key: string, after: string[]) => ({
      key,
      kind: 'TASK',
      label: `Step ${key}`,
      after,
    });
    const { id } = await grace.post<{ id: string }>('/api/workflows', { template: null });
    const save = (body: object) => grace.send('PUT', `/api/workflows/${id}`, body);
    const base = { name: 'Test', trigger: 'APPROVED' };
    expect((await save({ ...base, steps: [step('a', ['b']), step('b', ['a'])] })).status).toBe(422);
    expect((await save({ ...base, stops: 'APPROVAL', steps: [step('a', [])] })).status).toBe(422);
    expect((await save({ ...base, steps: [step('a', []), step('b', ['a'])] })).status).toBe(200);
  });

  it('runs steps side by side, skips what is not needed, and holds the approval until done', async () => {
    const { people: staff } = await all();
    const owner = staff.find((person) => person.name.startsWith('Alex'));
    const { templates } = await all();
    const review = templates.find((item) => item.name === 'Review before approval');
    const id = await fromTemplate('Review before approval', {
      lines: ['LIFE'],
      steps: review?.steps.map((step, index) =>
        index === 0 ? { ...step, ownerId: owner?.id, dueInDays: 3 } : step,
      ),
    });
    await goLive(id);
    await finishApplication(await applicant(world, { npn: '70000501' }));
    const party = await partyOf('70000501');
    const [run] = await runsOf(party);
    expect(run?.steps.map((step) => step.status)).toEqual(['OPEN', 'SKIPPED', 'WAITING']);
    expect(run?.steps[0]).toMatchObject({ owner: owner?.name, dueOn: '2026-12-27' });
    const [openCase] = (
      await grace.get<{ id: string; partyId: string; status: string }[]>('/api/onboarding')
    ).filter((item) => item.partyId === party);
    const approve = () => grace.send('POST', `/api/onboarding/${openCase?.id}/approve`);
    expect((await approve()).status).toBe(409);
    await grace.post(`/api/workflow-steps/${run?.steps[0]?.id}/finish`, { note: 'Terms match' });
    const [next] = await runsOf(party);
    expect(next?.steps[2]?.status).toBe('OPEN');
    await grace.post(`/api/workflow-steps/${next?.steps[2]?.id}/finish`);
    expect((await runsOf(party))[0]?.finishedAt).not.toBeNull();
    expect((await approve()).status).toBe(200);

    // It is only for life, so a property and casualty application goes straight to review.
    await finishApplication(await applicant(world, { npn: '70000502', lines: ['PC'] }));
    expect(await runsOf(await partyOf('70000502'))).toEqual([]);
  });

  it('stops pay until the step is done, and needs a second person to go live', async () => {
    const id = await fromTemplate('Confirm a bank change by phone');
    await grace.post(`/api/workflows/${id}/test`, { partyId: samId });
    expect((await grace.send('POST', `/api/workflows/${id}/live`)).status).toBe(403);
    await alex.post(`/api/workflows/${id}/live`);
    await grace.put(`/api/producers/${samId}/bank`, {
      bankName: 'New Bank',
      holder: 'Sam Rivera',
      accountType: 'CHECKING',
      routing: '021000021',
      account: '12345678',
    });
    expect((await holdsFor(samId)).join(' ')).toContain('Confirm a bank change by phone');
    const [run] = await runsOf(samId);
    await grace.post(`/api/workflow-steps/${run?.steps[0]?.id}/finish`);
    expect((await holdsFor(samId)).join(' ')).not.toContain('by phone');
  });
});

interface Payment {
  partyId: string;
  paid: string;
  withheld: string;
  activity: string;
  openingBalance: string;
  holdReason: string | null;
}
const prepare = async (work: (run: string, payments: Payment[]) => Promise<void>) => {
  const { id } = await grace.post<{ id: string }>('/api/runs', {
    frequency: 'MONTHLY',
    periodEnd: '2026-12-24',
  });
  const { payments } = await grace.get<{ payments: Payment[] }>(`/api/runs/${id}`);
  await work(id, payments);
  return payments;
};
const holdsFor = async (partyId: string): Promise<string[]> => {
  let found: string[] = [];
  await prepare(async (id, payments) => {
    found = [payments.find((item) => item.partyId === partyId)?.holdReason ?? ''];
    await grace.send('DELETE', `/api/runs/${id}`);
  });
  return found;
};
const change = async (changes: object[]) => {
  const { id } = await grace.post<{ id: string }>('/api/change-sets', {
    title: 'Pay rules',
    prompt: 'Pay rules',
  });
  await grace.post(`/api/change-sets/${id}/changes/many`, { changes });
  await grace.post(`/api/change-sets/${id}/test`);
  await grace.post(`/api/change-sets/${id}/release`);
  return id;
};

describe('the carrier’s own holds and tax (FIX-14)', () => {
  it('holds a payment by a rule, and lets go when the rule is undone', async () => {
    const reason = 'We check large payments by hand. Nothing is needed from you.';
    const id = await change([
      { type: 'SET_HOLD_RULE', code: 'BIG', kind: 'AMOUNT_OVER', value: 0.01, reason },
    ]);
    expect((await holdsFor(samId))[0]).toContain(reason);
    await grace.post(`/api/change-sets/${id}/undo`);
    expect((await holdsFor(samId))[0]).not.toContain(reason);
  });

  it('withholds tax, sends the rest to the bank, and the entries balance', async () => {
    await change([{ type: 'SET_PARAMETER', key: 'withholding_pct', value: 10 }]);
    await world.db.system((tx) =>
      tx.query('UPDATE party SET bank_changed_on = NULL WHERE id = $1', [samId]),
    );
    await grace.put(`/api/producers/${samId}/tax`, {
      treatment: 'WITHHELD',
      reason: 'Notice from the adviser',
    });
    await prepare(async (run, payments) => {
      const mine = payments.find((item) => item.partyId === samId);
      expect(mine?.holdReason).toBeNull();
      expect(Number(mine?.paid)).toBeGreaterThan(0);
      expect(Number(mine?.withheld)).toBeCloseTo(Number(mine?.paid) / 10, 2);
      await alex.post(`/api/runs/${run}/approve`);
      await grace.post(`/api/runs/${run}/pay`);
      const { journal } = await grace.get<{
        journal: { account: string; debit: string; credit: string }[];
      }>(`/api/runs/${run}`);
      expect(journal.map((entry) => entry.account)).toContain('Tax withheld payable');
      const total = (side: 'debit' | 'credit') =>
        journal.reduce((sum, entry) => sum + Math.round(Number(entry[side]) * 100), 0);
      expect(total('debit')).toBe(total('credit'));
      const paid = payments.reduce((sum, row) => sum + Number(row.paid) - Number(row.withheld), 0);
      const { text } = await grace.raw(`/api/runs/${run}/files/payments`);
      const sent = text
        .trim()
        .split(/\r?\n/)
        .slice(1)
        .reduce((sum, line) => sum + Number(line.split(',').at(-2)?.replace(/"/g, '')), 0);
      expect(sent).toBeCloseTo(paid, 2);
    });
  });

  it('lists who to report, by the carrier’s own limit and each treatment', async () => {
    const rows = async () =>
      (
        await grace.get<{ rows: { partyId: string; report: boolean }[] }>('/api/year-end/2026')
      ).rows.find((row) => row.partyId === samId)?.report;
    expect(await rows()).toBe(true);
    await grace.put(`/api/producers/${samId}/tax`, {
      treatment: 'NOT_REPORTED',
      reason: 'Incorporated',
    });
    expect(await rows()).toBe(false);
  });
});
