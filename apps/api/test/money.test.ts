import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, type World, TODAY, createWorld, people } from './helpers.js';

interface Line {
  id: string;
  partyId: string;
  partyName: string;
  policyId: string;
  policyNumber: string;
  kind: string;
  status: string;
  amount: string;
}
interface Policy {
  id: string;
  number: string;
}

let world: World;
let analyst: Client;
let manager: Client;
let finance: Client;
beforeAll(async () => {
  world = await createWorld();
  analyst = await world.as(people.second);
  manager = await world.as(people.operations);
  finance = await world.as(people.second);
});
afterAll(() => world.close());

const linesOn = async (number: string): Promise<Line[]> => {
  const [policy] = await analyst.get<Policy[]>(`/api/policies?search=${number}`);
  return analyst.get<Line[]>(`/api/lines?policyId=${policy!.id}`);
};
const total = (lines: { amount: string }[]): number =>
  Math.round(lines.reduce((sum, line) => sum + Number(line.amount) * 100, 0)) / 100;

describe('one policy, two sellers, two methods (SPL-1, RAT-1)', () => {
  it('pays John 20% of his 60% and Sam 80% of his 40% of $12,000', async () => {
    const lines = await linesOn('NL-100200');
    const commission = (name: string): string | undefined =>
      lines.find((line) => line.partyName === name && line.kind === 'COMMISSION')?.amount;
    expect(commission('John Carter')).toBe('1440.00');
    expect(commission('Sam Rivera')).toBe('3840.00');
  });

  it('refuses a split that is not exactly 100%', async () => {
    const [john] = await analyst.get<{ id: string }[]>('/api/producers?search=John');
    const response = await analyst.send('POST', '/api/policies', {
      number: 'NL-TEST-SPLIT',
      productCode: 'WL10',
      state: 'TX',
      customer: 'Test',
      saleDate: TODAY,
      effectiveOn: TODAY,
      termEndsOn: '2036-12-24',
      annualPremium: '1200',
      monthlyPremium: '100',
      sellers: [{ partyId: john!.id, planCode: 'LIFE_LEVEL', premiumPct: '99.99' }],
    });
    expect(response).toMatchObject({ status: 422, body: { message: /100%/ } });
  });
});

describe('premium events', () => {
  it('pays once when the same event arrives twice (TXN-3)', async () => {
    const event = {
      sourceEventId: 'dup-1',
      policyNumber: 'NL-100200',
      kind: 'COLLECTED',
      amount: '500.00',
      date: TODAY,
    };
    const before = (await linesOn('NL-100200')).length;
    expect(await analyst.post('/api/events', event)).toEqual({ outcome: 'POSTED' });
    const after = (await linesOn('NL-100200')).length;
    expect(await analyst.post('/api/events', event)).toEqual({ outcome: 'ALREADY_RECORDED' });
    expect((await linesOn('NL-100200')).length).toBe(after);
    expect(after).toBeGreaterThan(before);
  });

  it('parks an event for an unknown policy instead of losing it (TXN-7)', async () => {
    const answer = await analyst.post('/api/events', {
      sourceEventId: 'lost-1',
      policyNumber: 'NOPE-1',
      kind: 'COLLECTED',
      amount: '10.00',
      date: TODAY,
    });
    expect(answer).toEqual({ outcome: 'SUSPENSE' });
    const items = await analyst.get<{ title: string }[]>('/api/work-items');
    expect(items.map((item) => item.title)).toContain('Unmatched event for NOPE-1');
  });
});

describe('held commission (CON-6, TXN-8)', () => {
  it('waits for the missing training, then releases itself on a retry', async () => {
    const held = await linesOn('NL-100400');
    expect(held.every((line) => line.status === 'HELD')).toBe(true);
    const own = held.find((line) => line.partyName === 'Tom Becker')!;
    await world.db.system((tx) =>
      tx.query(
        `INSERT INTO training_record (tenant_id, party_id, course, provider, completed_on, verified)
         SELECT tenant_id, id, 'Annuity best interest', 'Test', '2026-01-01', true FROM party WHERE id = $1`,
        [own.partyId],
      ),
    );
    const { released } = await analyst.post<{ released: number }>(
      `/api/policies/${own.policyId}/retry`,
    );
    expect(released).toBe(held.length);
    const now = await linesOn('NL-100400');
    expect(now.every((line) => line.status === 'READY')).toBe(true);
    expect(total(now)).toBe(total(held));
  });
});

describe('a payment run (PAY)', () => {
  let runId: string;

  it('holds a payee whose bank details just changed, and carries the money forward', async () => {
    ({ id: runId } = await analyst.post<{ id: string }>('/api/runs', {
      frequency: 'MONTHLY',
      periodEnd: TODAY,
    }));
    const run = await analyst.get<{
      payments: {
        partyName: string;
        paid: string;
        holdReason: string | null;
        openingBalance: string;
        activity: string;
        closingBalance: string;
      }[];
    }>(`/api/runs/${runId}`);
    const maya = run.payments.find((payment) => payment.partyName === 'Maya Chen')!;
    expect(maya.paid).toBe('0.00');
    expect(maya.holdReason).toMatch(/Bank details changed/);
    for (const row of run.payments) {
      expect(Number(row.openingBalance) + Number(row.activity) - Number(row.paid)).toBeCloseTo(
        Number(row.closingBalance),
        2,
      );
    }
  });

  it('can be discarded and prepared again with the same result', async () => {
    const owed = (): Promise<{ balance: string }[]> => analyst.get('/api/advances');
    const paid = async (): Promise<string> =>
      (await analyst.get<{ run: { paid: string } }>(`/api/runs/${runId}`)).run.paid;
    const first = await paid();
    const during = total((await owed()).map((row) => ({ amount: row.balance })));
    expect((await analyst.send('DELETE', `/api/runs/${runId}`)).status).toBe(200);
    const after = total((await owed()).map((row) => ({ amount: row.balance })));
    expect(after).toBeGreaterThan(during);
    ({ id: runId } = await analyst.post<{ id: string }>('/api/runs', {
      frequency: 'MONTHLY',
      periodEnd: TODAY,
    }));
    expect(await paid()).toBe(first);
  });

  it('recovers no more than half of other pay for an advance on a lapsed policy (ADV-4)', async () => {
    const lines = await analyst.get<Line[]>(`/api/lines?runId=${runId}`);
    const recovery = lines.find(
      (line) => line.kind === 'RECOVERY' && line.policyNumber === 'NL-100300',
    )!;
    const other = lines.filter(
      (line) => line.partyId === recovery.partyId && line.policyNumber !== 'NL-100300',
    );
    expect(Number(recovery.amount)).toBeLessThan(0);
    expect(-Number(recovery.amount)).toBeLessThanOrEqual(total(other) / 2 + 0.01);
  });

  it('cannot be paid before approval, or approved by someone without the right', async () => {
    expect((await finance.send('POST', `/api/runs/${runId}/pay`)).status).toBe(409);
    const sam = await world.as(people.sam);
    expect((await sam.send('POST', `/api/runs/${runId}/approve`)).status).toBe(403);
  });

  it('cannot be approved by the person who prepared it, (PAY-4)', async () => {
    await analyst.send('DELETE', `/api/runs/${runId}`);
    const { id } = await manager.post<{ id: string }>('/api/runs', {
      frequency: 'MONTHLY',
      periodEnd: TODAY,
    });
    expect(await manager.send('POST', `/api/runs/${id}/approve`)).toMatchObject({
      status: 403,
      body: { message: /someone else/ },
    });
    await analyst.send('DELETE', `/api/runs/${id}`);
    ({ id: runId } = await analyst.post<{ id: string }>('/api/runs', {
      frequency: 'MONTHLY',
      periodEnd: TODAY,
    }));
  });

  it('is never released by the agent, and its entries balance (PAY-11)', async () => {
    await manager.post(`/api/runs/${runId}/approve`);
    const byAgent = await finance.send('POST', `/api/runs/${runId}/pay`, undefined, {
      'x-acted-by': 'agent',
    });
    expect(byAgent.status).toBe(403);
    // Pressed twice at the same moment, it still pays once.
    const both = await Promise.all([
      finance.send('POST', `/api/runs/${runId}/pay`),
      finance.send('POST', `/api/runs/${runId}/pay`),
    ]);
    expect(both.map((answer) => answer.status).sort()).toEqual([200, 409]);
    const { journal, run } = await finance.get<{
      journal: { debit: string; credit: string }[];
      run: { status: string };
    }>(`/api/runs/${runId}`);
    expect(run.status).toBe('PAID');
    const debits = total(journal.map((row) => ({ amount: row.debit })));
    expect(debits).toBe(total(journal.map((row) => ({ amount: row.credit }))));
    expect(debits).toBeGreaterThan(0);
  });

  it('shows the producer the same payment on their statement', async () => {
    const sam = await world.as(people.sam);
    const [latest] = await sam.get<{ periodEnd: string; paid: string }[]>('/api/me/statements');
    const run = await analyst.get<{ payments: { partyName: string; paid: string }[] }>(
      `/api/runs/${runId}`,
    );
    expect(latest!.periodEnd).toBe(TODAY);
    expect(latest!.paid).toBe(run.payments.find((row) => row.partyName === 'Sam Rivera')!.paid);
  });
});

describe('policy endings (CHB)', () => {
  it('takes back everything on a free look, for sellers and uplines', async () => {
    const [john] = await analyst.get<{ id: string }[]>('/api/producers?search=John');
    await analyst.post('/api/policies', {
      number: 'NL-FREE',
      productCode: 'WL10',
      state: 'TX',
      customer: 'Test',
      saleDate: TODAY,
      effectiveOn: TODAY,
      termEndsOn: '2036-12-24',
      annualPremium: '2000',
      monthlyPremium: '166.67',
      sellers: [{ partyId: john!.id, planCode: 'LIFE_LEVEL', premiumPct: '100' }],
    });
    await analyst.post('/api/events', {
      sourceEventId: 'free-1',
      policyNumber: 'NL-FREE',
      kind: 'COLLECTED',
      amount: '2000.00',
      date: TODAY,
    });
    expect(total(await linesOn('NL-FREE'))).toBe(520);
    await analyst.post('/api/events', {
      sourceEventId: 'free-2',
      policyNumber: 'NL-FREE',
      kind: 'ENDED',
      reason: 'FREE_LOOK',
      date: TODAY,
    });
    expect(total(await linesOn('NL-FREE'))).toBe(0);
  });
});

describe('a sale without a named plan', () => {
  it('uses the plan assigned to the producer for that product line', async () => {
    const [sam] = await analyst.get<{ id: string }[]>('/api/producers?search=Sam');
    const sale = {
      number: 'NL-ASSIGNED',
      productCode: 'WL10',
      state: 'TX',
      customer: 'Test',
      saleDate: TODAY,
      effectiveOn: TODAY,
      termEndsOn: '2036-12-24',
      annualPremium: '1000',
      monthlyPremium: '83.33',
      sellers: [{ partyId: sam!.id, premiumPct: '100' }],
    };
    await analyst.post('/api/policies', sale);
    const [policy] = await analyst.get<{ sellers: { plan: string }[] }[]>(
      '/api/policies?search=NL-ASSIGNED',
    );
    expect(policy!.sellers[0]!.plan).toBe('LIFE_HEAPED');
    const group = await analyst.send('POST', '/api/policies', {
      ...sale,
      number: 'NL-NONE',
      productCode: 'GDENT',
    });
    expect(group).toMatchObject({ status: 422, body: { message: /has no plan/ } });
  });
});
