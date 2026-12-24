import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, type World, createWorld, people } from './helpers.js';

let world: World;
let grace: Client;
let alex: Client;
let tomId: string;
let samId: string;
beforeAll(async () => {
  world = await createWorld();
  grace = await world.as(people.operations);
  alex = await world.as(people.second);
  const all = await grace.get<{ id: string; name: string }[]>('/api/producers');
  samId = all.find((item) => item.name === 'Sam Rivera')?.id ?? '';
  tomId = all.find((item) => item.name === 'Tom Becker')?.id ?? '';
  // Nothing but the agreement should decide these payments.
  await world.db.system((tx) =>
    tx.query("UPDATE party SET bank_changed_on = NULL, bank_last4 = coalesce(bank_last4, '1111')"),
  );
});
afterAll(() => world.close());

interface Agreement {
  id: string;
  balance: string;
  status: string;
}
const agreements = (id: string) => grace.get<Agreement[]>(`/api/producers/${id}/agreements`);
const agree = async (id: string, body: object) => {
  const { id: made } = await grace.post<{ id: string }>(`/api/producers/${id}/agreements`, {
    startsOn: '2026-12-01',
    reason: 'Getting started',
    ...body,
  });
  expect(
    (await grace.send('POST', `/api/agreements/${made}/decide`, { approve: true })).status,
  ).toBe(403);
  await alex.post(`/api/agreements/${made}/decide`, { approve: true });
  return made;
};
interface Payment {
  partyId: string;
  paid: string;
  activity: string;
  breakdown: Record<string, number>;
}
const run = async (periodEnd: string, pay = true) => {
  const { id } = await grace.post<{ id: string }>('/api/runs', { frequency: 'MONTHLY', periodEnd });
  const { payments } = await grace.get<{ payments: Payment[] }>(`/api/runs/${id}`);
  if (!pay) {
    await grace.send('DELETE', `/api/runs/${id}`);
    return { payments, journal: [] };
  }
  await alex.post(`/api/runs/${id}/approve`);
  await grace.post(`/api/runs/${id}/pay`);
  const { journal } = await grace.get<{
    journal: { account: string; debit: string; credit: string }[];
  }>(`/api/runs/${id}`);
  return { payments, journal };
};
const of = (payments: Payment[], id: string) => payments.find((item) => item.partyId === id);

describe('loans and guaranteed pay in a run (FIX-28)', () => {
  it('pays a loan out, takes it back later, and shows the same figure in the portal first', async () => {
    const loan = await agree(samId, { kind: 'LOAN', amount: '1000', perRun: '300' });
    const sam = await world.as(people.sam);
    const { pay } = await sam.get<{ pay: { amount: string } }>('/api/me/home');
    const draft = await run('2026-12-24', false);
    expect(of(draft.payments, samId)?.paid).toBe(pay.amount);
    // Throwing the run away leaves the loan as it was.
    expect((await agreements(samId))[0]).toMatchObject({ id: loan, balance: '1000.00' });
    const first = await run('2026-12-24');
    expect(of(first.payments, samId)?.breakdown).toMatchObject({ LOAN: 1000 });
    expect(of(first.payments, samId)?.breakdown.LOAN_REPAID).toBeUndefined();
    const lent = first.journal.find((entry) => entry.account === 'Loans and draws receivable');
    expect(lent?.debit).toBe('1000.00');

    await grace.post('/api/adjustments', {
      partyId: samId,
      amount: '900.00',
      reason: 'Work since then',
    });
    const second = await run('2026-12-31');
    expect(of(second.payments, samId)?.breakdown).toMatchObject({ LOAN_REPAID: -300 });
    expect((await agreements(samId))[0]?.balance).toBe('700.00');
    const cents = (side: 'debit' | 'credit') =>
      second.journal.reduce((sum, entry) => sum + Math.round(Number(entry[side]) * 100), 0);
    expect(cents('debit')).toBe(cents('credit'));
  });

  it('never counts a loan as something earned', async () => {
    const { rows, ties } = await grace.get<{
      rows: Record<string, string>[];
      ties: { ok: boolean | null }[];
    }>('/api/reports/commission-by-line');
    expect(rows.find((row) => row.line === 'No policy')).toBeDefined();
    expect(ties.every((tie) => tie.ok !== false)).toBe(true);
    const { earned } = await grace.get<{ earned: { value: string } }>(
      `/api/producers/${samId}/scorecard`,
    );
    const lines = await grace.get<{ kind: string; amount: string; status: string }[]>(
      `/api/lines?partyId=${samId}`,
    );
    expect(lines.some((line) => line.kind === 'LOAN')).toBe(true);
    expect(Number(earned.value)).toBeGreaterThan(0);
  });

  it('refuses a second guarantee for the same dates, and the agent', async () => {
    await agree(tomId, { kind: 'DRAW', perRun: '500', recoverable: true });
    const again = await grace.send('POST', `/api/producers/${tomId}/agreements`, {
      kind: 'DRAW',
      perRun: '100',
      startsOn: '2026-12-05',
      reason: 'Again',
    });
    expect(again.status).toBe(409);
    const byAgent = await grace.send(
      'POST',
      `/api/producers/${tomId}/agreements`,
      { kind: 'LOAN', amount: '1', perRun: '1', startsOn: '2026-12-05', reason: 'Agent' },
      { 'x-acted-by': 'agent' },
    );
    expect(byAgent.status).toBe(403);
  });
});

describe('vesting when a contract ends (FIX-28)', () => {
  it('pays the vested share of later commission, and says so', async () => {
    await grace.post(`/api/producers/${samId}/contract`, {
      level: 'STREET',
      advanceMonths: 0,
      recoveryPct: 50,
      vesting: [
        { years: 0, pct: 40 },
        { years: 20, pct: 100 },
      ],
      effectiveFrom: '2026-12-24',
    });
    const [policy] = (
      await grace.get<{ id: string; number: string; status: string }[]>(
        `/api/policies?partyId=${samId}`,
      )
    ).filter((item) => item.status === 'IN_FORCE');
    await grace.post(`/api/producers/${samId}/ending`, {
      endsOn: '2026-12-24',
      reason: 'Retiring',
      renewals: 'KEEP',
    });
    const send = (id: string, date: string) =>
      grace.post('/api/events', {
        sourceEventId: id,
        policyNumber: policy?.number,
        kind: 'COLLECTED',
        amount: '1000',
        date,
      });
    await send('vest-before', '2026-12-24');
    await send('vest-after', '2026-12-25');
    const lines = (
      await grace.get<
        {
          earnedOn: string;
          partyName: string;
          kind: string;
          amount: string;
          trace: { label: string }[];
        }[]
      >(`/api/lines?policyId=${policy?.id}`)
    ).filter((line) => line.partyName === 'Sam Rivera' && line.kind === 'COMMISSION');
    const on = (day: string) =>
      lines.find((line) => line.earnedOn === day && line.trace.length > 0);
    const [whole, part] = [on('2026-12-24'), on('2026-12-25')];
    expect(Number(whole?.amount)).toBeGreaterThan(0);
    expect(Number(part?.amount)).toBeCloseTo(Number(whole?.amount) * 0.4, 1);
    expect(part?.trace.map((step) => step.label)).toContain('Vested share');
  });
});

describe('a profit program (FIX-27)', () => {
  it('goes live as a tested change, and pays only after a second person agrees', async () => {
    const { id } = await grace.post<{ id: string }>('/api/change-sets', {
      title: 'Profit program',
      prompt: '',
    });
    await grace.post(`/api/change-sets/${id}/changes/many`, {
      changes: [
        {
          type: 'CREATE_PROFIT_PROGRAM',
          name: 'Agency profit',
          periodStart: '2025-01-01',
          periodEnd: '2025-12-31',
          rules: {
            method: 'LOSS_RATIO',
            minimumPremium: '50000',
            bands: [{ lossRatioUpTo: '45', pct: '2' }],
          },
        },
      ],
    });
    await grace.post(`/api/change-sets/${id}/test`);
    await grace.post(`/api/change-sets/${id}/release`);
    const { profitPrograms } = await grace.get<{ profitPrograms: { id: string }[] }>(
      '/api/configuration',
    );
    const program = profitPrograms[0]?.id;
    const result = await grace.post<{ id: string; amount: string; lossRatio: string }>(
      `/api/profit-programs/${program}`,
      { partyId: tomId, earnedPremium: '100000', incurredLosses: '40000' },
    );
    expect(result).toMatchObject({ amount: '2000.00', lossRatio: '40.0' });
    const approve = (who: Client) => who.send('POST', `/api/profit-results/${result.id}/approve`);
    expect((await approve(grace)).status).toBe(403);
    expect((await approve(alex)).status).toBe(200);
    expect((await approve(alex)).status).toBe(409);
    const lines = await grace.get<{ kind: string; amount: string; trace: { label: string }[] }[]>(
      `/api/lines?partyId=${tomId}`,
    );
    const bonus = lines.find((line) => line.kind === 'BONUS' && line.amount === '2000.00');
    expect(bonus?.trace.map((step) => step.label)).toContain('Loss ratio');
    // Once something was paid under it, the program cannot be taken away.
    expect((await grace.send('POST', `/api/change-sets/${id}/undo`)).status).toBe(409);
  });
});
