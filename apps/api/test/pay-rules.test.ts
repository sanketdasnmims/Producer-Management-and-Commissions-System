import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { nextInstallment, type Program } from '../src/modules/incentives.js';
import { type Client, type World, createWorld, people } from './helpers.js';

let world: World;
let grace: Client;
let alex: Client;
beforeAll(async () => {
  world = await createWorld();
  grace = await world.as(people.operations);
  alex = await world.as(people.second);
});
afterAll(() => world.close());

const query = <T extends object>(sql: string, values: unknown[] = []) =>
  world.db.system((tx) => tx.query<T>(sql, values));
const idOf = async (name: string): Promise<string> =>
  (await query<{ id: string }>('SELECT id FROM party WHERE name = $1', [name]))[0]!.id;
const bank = { bankName: 'Sample Bank', accountType: 'CHECKING', routing: '000000000' };
const live = async (change: object): Promise<number> => {
  const { id } = await grace.post<{ id: string }>('/api/change-sets', { title: 'Test' });
  const added = await grace.send('POST', `/api/change-sets/${id}/changes`, change);
  if (added.status !== 200) return added.status;
  await grace.post(`/api/change-sets/${id}/test`);
  await grace.post(`/api/change-sets/${id}/release`);
  return 200;
};

describe('where pay goes (FIX-10)', () => {
  it('divides a payment between accounts, after the safety hold and a check of the payee', async () => {
    const sam = await world.as(people.sam);
    const id = await idOf('Sam Rivera');
    await sam.put('/api/me/bank', { ...bank, holder: 'Sam Rivera', account: '11112222' });
    const own = await sam.post<{ id: string }>('/api/me/accounts', {
      ...bank,
      holder: 'Sam Rivera',
      account: '33334444',
    });
    const other = await sam.post<{ id: string }>('/api/me/accounts', {
      ...bank,
      holder: 'Rivera Family LLC',
      account: '55556666',
    });
    const rules = [
      { line: null, upTo: '50', shares: [{ accountId: own.id, pct: '100' }] },
      {
        line: null,
        upTo: null,
        shares: [
          { accountId: 'MAIN', pct: '70' },
          { accountId: other.id, pct: '30' },
        ],
      },
    ];
    const short = [{ ...rules[1]!, shares: [{ accountId: 'MAIN', pct: '90' }] }];
    const start = '2026-12-24';
    expect(
      (await sam.send('PUT', '/api/me/pay-split', { effectiveFrom: start, rules: short })).status,
    ).toBe(422);
    const preview = await sam.post<{ amount: string; parts: { amount: string }[] }>(
      '/api/me/pay-split/preview',
      { rules },
    );
    const total = preview.parts.reduce((sum, part) => sum + Number(part.amount), 0);
    expect(total).toBeCloseTo(Number(preview.amount), 6);
    await sam.put('/api/me/pay-split', { effectiveFrom: start, rules });

    const john = await world.as(people.john);
    expect(
      (await john.send('PUT', '/api/me/pay-split', { effectiveFrom: start, rules })).status,
    ).toBe(404);
    expect((await sam.send('DELETE', `/api/me/accounts/${own.id}`)).status).toBe(409);

    const frequency = 'MONTHLY';
    const prepare = async () => {
      const { id: run } = await grace.post<{ id: string }>('/api/runs', {
        frequency,
        periodEnd: '2026-12-31',
      });
      const { payments } = await grace.get<{
        payments: {
          partyId: string;
          paid: string;
          holdReason: string | null;
          parts: { ending: string; amount: string }[];
        }[];
      }>(`/api/runs/${run}`);
      return { run, payment: payments.find((row) => row.partyId === id)! };
    };
    const held = await prepare();
    expect(held.payment.holdReason).toContain('How pay is divided changed');
    expect(held.payment.holdReason).toContain('Nobody has checked Rivera Family LLC');
    await grace.send('DELETE', `/api/runs/${held.run}`);

    await grace.post(`/api/payees/${other.id}/confirm`);
    await query("UPDATE payment_method SET added_at = '2026-10-01'");
    await query("UPDATE pay_split SET made_on = '2026-10-01'");
    await query("UPDATE party SET bank_changed_on = '2026-10-01' WHERE id = $1", [id]);
    const paid = await prepare();
    expect(paid.payment.holdReason).toBeNull();
    expect(paid.payment.parts).toHaveLength(3);
    const parts = paid.payment.parts.reduce((sum, part) => sum + Number(part.amount), 0);
    expect(parts).toBeCloseTo(Number(paid.payment.paid), 6);
    expect(paid.payment.parts.find((part) => part.ending === '4444')?.amount).toBe('50.00');
    await alex.post(`/api/runs/${paid.run}/approve`);
    await grace.post(`/api/runs/${paid.run}/pay`);
    const file = await grace.raw(`/api/runs/${paid.run}/files/payments`);
    expect(file.text).toContain('Rivera Family LLC');
    // The simple case has one line to one account and needs no rules.
    const lines = file.text.split('\n').filter((line) => line.includes('Priya Natarajan'));
    expect(lines).toHaveLength(1);
  });
});

describe('bonus programs (FIX-17)', () => {
  const program = {
    paySchedule: 'MONTHLY',
    periodStart: '2026-01-01',
    periodEnd: '2026-06-30',
    paidThrough: null,
    finalizedOn: null,
  } as unknown as Program;

  it('knows which month or quarter is due, and leaves the last one for the final result', () => {
    expect(nextInstallment(program, '2026-01-31')).toBeNull();
    expect(nextInstallment(program, '2026-02-01')).toBe('2026-01-31');
    expect(nextInstallment(program, '2026-07-15')).toBe('2026-05-31');
    expect(nextInstallment({ ...program, paidThrough: '2026-05-31' }, '2026-07-15')).toBeNull();
    expect(nextInstallment({ ...program, paySchedule: 'QUARTERLY' }, '2026-04-02')).toBe(
      '2026-03-31',
    );
    expect(nextInstallment({ ...program, paySchedule: 'ONCE' }, '2026-04-02')).toBeNull();
  });

  it('pays flat amounts by schedule to the chosen producers, with an agreed exception', async () => {
    const gate = { measure: 'PREMIUM', atLeast: '1' };
    expect(
      await live({
        type: 'CREATE_INCENTIVE',
        name: 'Autumn push',
        productLine: 'LIFE',
        periodStart: '2026-01-01',
        periodEnd: '2026-12-20',
        levels: [
          { name: 'Start', bonusPct: '0', flatAmount: '250', gates: [gate] },
          {
            name: 'Top',
            bonusPct: '0',
            flatAmount: '1000',
            gates: [{ measure: 'PREMIUM', atLeast: '99999999' }],
          },
        ],
        paySchedule: 'QUARTERLY',
        finalAfterDays: 2,
        filters: { levels: [], states: [], productCodes: [], npns: ['10020054', '10020076'] },
      }),
    ).toBe(200);
    const [row] = (await grace.get<{ id: string; name: string }[]>('/api/programs')).filter(
      (item) => item.name === 'Autumn push',
    );
    const id = row!.id;
    type Standing = { partyName: string; payout: string; paidSoFar: string };
    const standings = () => grace.get<Standing[]>(`/api/programs/${id}`);
    expect((await standings()).map((item) => item.partyName).sort()).toEqual([
      'Priya Natarajan',
      'Sam Rivera',
    ]);
    await grace.post('/api/daily');
    const after = await standings();
    expect(Number(after[0]!.paidSoFar)).toBe(250);
    const lines = await query<{ amount: string; status: string }>(
      "SELECT amount::text, status FROM commission_line WHERE kind = 'BONUS' AND party_id = $1",
      [await idOf('Sam Rivera')],
    );
    expect(lines).toContainEqual({ amount: '250.00', status: 'READY' });

    const ask = {
      partyId: await idOf('Priya Natarajan'),
      kind: 'LEVEL',
      value: 'Top',
      reason: 'A late policy was our mistake',
    };
    await grace.post(`/api/programs/${id}/exceptions`, ask);
    const refused = await grace.send('POST', `/api/programs/${id}/finalize`);
    expect(refused.status).toBe(409);
    const [exception] = await query<{ id: string }>('SELECT id FROM incentive_exception');
    const url = `/api/program-exceptions/${exception!.id}/decide`;
    expect((await grace.send('POST', url, { approve: true })).status).toBe(403);
    await alex.post(url, { approve: true });
    await grace.post(`/api/programs/${id}/finalize`);
    const final = await query<{ total: string }>(
      `SELECT sum(amount)::text AS total FROM incentive_payout WHERE program_id = $1 AND party_id = $2`,
      [id, ask.partyId],
    );
    expect(final).toEqual([{ total: '1000.00' }]);
  });
});

describe('rates by age and face amount (FIX-12)', () => {
  const sale = async (insuredAge: number | null, faceAmount = '') => {
    const id = await idOf('Sam Rivera');
    const result = await grace.post<{
      now: { lines: { rate: string; holdReason: string | null; trace: { detail: string }[] }[] };
    }>('/api/what-if', {
      productCode: 'TERM20',
      state: 'OH',
      premium: '1000',
      insuredAge,
      faceAmount,
      sellers: [{ partyId: id, planCode: 'LIFE_HEAPED', pct: '100' }],
    });
    return result.now.lines[0]!;
  };
  const rate = {
    type: 'SET_RATE',
    planCode: 'LIFE_HEAPED',
    productCode: null,
    state: null,
    level: 'STREET',
    yearFrom: 1,
    yearTo: 1,
    effectiveFrom: '2026-12-24',
  };

  it('uses the most exact rate and says which rule it was', async () => {
    const usual = (await sale(70)).rate;
    expect(await live({ ...rate, ageFrom: 66, ageTo: 80, value: 33 })).toBe(200);
    const senior = await sale(70);
    expect(Number(senior.rate)).toBe(33);
    expect(senior.trace.map((step) => step.detail).join(' ')).toContain('ages 66 to 80');
    expect((await sale(40)).rate).toBe(usual);
    expect((await sale(null)).rate).toBe(usual);
    expect(
      await live({ ...rate, ageFrom: 66, ageTo: 80, amountFrom: 0, amountTo: 25_000, value: 21 }),
    ).toBe(200);
    expect(Number((await sale(70, '10000')).rate)).toBe(21);
    expect(Number((await sale(70, '50000')).rate)).toBe(33);
  });

  it('refuses half a band and bands that overlap', async () => {
    const tryIt = async (more: object) => {
      const { id } = await grace.post<{ id: string }>('/api/change-sets', { title: 'Bands' });
      const change = { ...rate, value: 10, ...more };
      const added = await grace.send('POST', `/api/change-sets/${id}/changes`, change);
      await grace.send('DELETE', `/api/change-sets/${id}`);
      return JSON.stringify(added.body);
    };
    expect(await tryIt({ ageFrom: 20 })).toContain('ages');
    expect(await tryIt({ ageFrom: 60, ageTo: 70, effectiveFrom: '2027-02-01' })).toContain(
      'covers part',
    );
  });

  it('reads the new columns from a spreadsheet', async () => {
    const csv =
      'plan,level,year,rate,product,age,face amount\nLIFE_HEAPED,STREET,1,40%,TERM20,18-45,"0"\nLIFE_HEAPED,STREET,1,41,,46+,\n';
    const read = await grace.post<{ result: { changes: object[]; rejected: string[] } }>(
      '/api/configuration/read-schedule',
      { name: 'rates.csv', mediaType: 'text/csv', base64: Buffer.from(csv).toString('base64') },
    );
    expect(read.result.rejected).toHaveLength(1);
    expect(read.result.changes[0]).toMatchObject({ ageFrom: 46, ageTo: 120, value: 41 });
  });
});

describe('legal entities (FIX-40)', () => {
  it('appoints for each company, and a sale needs the company that issues it', async () => {
    const products = (
      await grace.get<{ products: { code: string; productLine: string }[] }>('/api/configuration')
    ).products.filter((item) => item.productLine === 'LIFE');
    expect(
      await live({
        type: 'SET_ENTITY',
        code: 'NLIC',
        name: 'Northfield Life Insurance Company',
        naic: '99999',
        productCodes: products.slice(0, 1).map((item) => item.code),
      }),
    ).toBe(200);
    const { entities } = await grace.get<{ entities: { id: string }[] }>('/api/configuration');
    expect(entities).toHaveLength(1);
    const sam = await idOf('Sam Rivera');
    await query(
      "UPDATE appointment SET status = 'TERMINATED' WHERE party_id = $1 AND state = 'TX'",
      [sam],
    );
    const body = { partyIds: [sam], states: ['TX'], lines: ['LIFE'] };
    const plan = await grace.post<{ group: string; company: string }[]>(
      '/api/appointments/plan',
      body,
    );
    expect(plan).toEqual([
      expect.objectContaining({ group: 'WAIT', company: 'Northfield Life Insurance Company' }),
    ]);
    const arrived = { npn: '10020054', state: 'TX', productLine: 'LIFE' };
    await grace.post('/api/appointments/arrived', arrived);
    const [made] = await query<{ entity_id: string }>(
      "SELECT entity_id FROM appointment WHERE party_id = $1 AND state = 'TX' AND status = 'ACTIVE'",
      [sam],
    );
    expect(made?.entity_id).toBe(entities[0]!.id);
    const { avoided } = await grace.get<{ avoided: { month: string }[] }>(
      '/api/appointments/waiting',
    );
    expect(avoided).toHaveLength(12);
  });
});
