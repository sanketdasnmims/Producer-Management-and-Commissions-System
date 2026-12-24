import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runDailyForAll } from '../src/daily.js';
import { samplePorts } from '../src/ports/sample.js';
import { type Client, TODAY, type World, createWorld, people } from './helpers.js';

let world: World;
let grace: Client;
let alex: Client;
let sam: Client;
let agency: Client;
let ids: Map<string, string>;
const idOf = (name: string): string => ids.get(name) ?? '';

beforeAll(async () => {
  world = await createWorld();
  [grace, alex, sam, agency] = await Promise.all([
    world.as(people.operations),
    world.as(people.second),
    world.as(people.sam),
    world.as(people.agency),
  ]);
  const producers = await grace.get<{ id: string; name: string }[]>('/api/producers');
  ids = new Map(producers.map((row) => [row.name, row.id]));
}, 120_000);
afterAll(() => world.close());

interface Card {
  teamSize: number;
  premium: { value: string };
  policies: { value: string };
  score: {
    index: string | null;
    parts: { key: string; score: string | null; why: string; improve: string }[];
  };
}
const card = (name: string, team: 0 | 1): Promise<Card> =>
  grace.get(`/api/producers/${idOf(name)}/scorecard?team=${team}`);

describe('agency figures and the score (FIX-15, FIX-16)', () => {
  it('counts what an agency’s team sells', async () => {
    const own = await card('Blue Ridge Partners', 0);
    const team = await card('Blue Ridge Partners', 1);
    expect(own.premium.value).toBe('0.00');
    expect(team.teamSize).toBeGreaterThan(0);
    expect(Number(team.premium.value)).toBeGreaterThan(0);
    // The same amount as each person's own sales, added up.
    const members = await agency.get<{ name: string }[]>('/api/me/team');
    const each = await Promise.all(members.map((row) => card(row.name, 0)));
    const sum = each.reduce((total, row) => total + Number(row.premium.value), 0);
    expect(Number(team.premium.value)).toBeCloseTo(sum, 2);
  });
  it('shows the team in Insights, and filters by it', async () => {
    interface Insights {
      teams: { name: string; own: string; premium: string }[];
      totals: { premium: string };
    }
    const all = await grace.get<Insights>('/api/insights');
    const blue = all.teams.find((row) => row.name === 'Blue Ridge Partners');
    expect(blue?.own).toBe('0.00');
    expect(Number(blue?.premium)).toBeGreaterThan(0);
    const id = idOf('Blue Ridge Partners');
    const alone = await grace.get<Insights>(`/api/insights?partyId=${id}`);
    const team = await grace.get<Insights>(`/api/insights?partyId=${id}&team=1`);
    expect(Number(alone.totals.premium)).toBe(0);
    expect(team.totals.premium).toBe(blue?.premium);
  });
  it('explains every part of the score', async () => {
    const { score } = await card('Sam Rivera', 0);
    expect(Number(score.index)).toBeGreaterThan(0);
    expect(score.parts).toHaveLength(4);
    for (const part of score.parts) {
      expect(part.why.length).toBeGreaterThan(10);
      expect(part.improve.length).toBeGreaterThan(10);
    }
  });
});

describe('goals and ranking (FIX-44)', () => {
  interface Progress {
    goals: { measure: string; target: string; reached: string; setBy: string }[];
    ranking: { place: number; of: number; rows: { name: string | null; isYou: boolean }[] } | null;
    rankingOn: boolean;
  }
  it('lets a producer set, change and remove a goal, and keeps it in History', async () => {
    await sam.put('/api/me/goals', { measure: 'PREMIUM', target: '60000' });
    await sam.put('/api/me/goals', { measure: 'PREMIUM', target: '75000' });
    await sam.put('/api/me/goals', { measure: 'POLICY_COUNT', target: '40' });
    const mine = await sam.get<Progress>('/api/me/progress');
    const premium = mine.goals.find((goal) => goal.measure === 'PREMIUM');
    expect(premium).toMatchObject({ target: '75000.00', setBy: 'Sam Rivera' });
    expect(Number(premium?.reached)).toBeGreaterThan(0);
    await sam.put('/api/me/goals', { measure: 'POLICY_COUNT', target: null });
    expect((await sam.get<Progress>('/api/me/progress')).goals).toHaveLength(1);
    const { timeline } = await grace.get<{ timeline: { summary: string }[] }>(
      `/api/producers/${idOf('Sam Rivera')}`,
    );
    expect(timeline.some((event) => event.summary.startsWith('Premium goal'))).toBe(true);
  });
  it('hides other names until the carrier shows them, and can turn the ranking off', async () => {
    const others = async (): Promise<(string | null)[]> =>
      ((await sam.get<Progress>('/api/me/progress')).ranking?.rows ?? [])
        .filter((row) => !row.isYou)
        .map((row) => row.name);
    expect((await others()).length).toBeGreaterThan(0);
    expect((await others()).every((name) => name === null)).toBe(true);
    const publish = async (progress: object): Promise<void> => {
      const { draft } = await grace.get<{ draft: object }>('/api/portal');
      await grace.put('/api/portal/draft', { ...draft, progress });
      await grace.post('/api/portal/publish');
    };
    await publish({ ranking: true, names: true });
    expect((await others()).every((name) => typeof name === 'string')).toBe(true);
    await publish({ ranking: false, names: false });
    const off = await sam.get<Progress>('/api/me/progress');
    expect(off).toMatchObject({ ranking: null, rankingOn: false });
    // Operations always sees it.
    const seen = await grace.get<Progress>(`/api/producers/${idOf('Sam Rivera')}/progress`);
    expect(seen.ranking?.rows.every((row) => row.name !== null)).toBe(true);
  });
});

describe('earnings calculator (FIX-42)', () => {
  interface Estimate {
    firstYear: string;
    eachMonth: string | null;
    total: string;
    bonuses: { program: string; payNow: string; payAfter: string; more: string }[];
    notes: string[];
  }
  const sale = { productCode: 'WL10', state: 'TX', premium: '1200.00' };
  it('agrees with what the same real sale pays', async () => {
    const { products } = await sam.get<{ products: { code: string }[] }>('/api/me/estimate');
    expect(products.map((row) => row.code)).toContain('WL10');
    const guess = await sam.post<Estimate>('/api/me/estimate', sale);
    const { id } = await grace.post<{ id: string }>('/api/policies', {
      number: 'CALC-1',
      ...sale,
      productCode: 'WL10',
      customer: 'Test family',
      saleDate: TODAY,
      effectiveOn: TODAY,
      termEndsOn: '2036-12-24',
      annualPremium: '1200.00',
      monthlyPremium: '100.00',
      sellers: [{ partyId: idOf('Sam Rivera'), premiumPct: '100' }],
    });
    await grace.post('/api/events', {
      sourceEventId: 'calc-1',
      policyNumber: 'CALC-1',
      kind: 'COLLECTED',
      amount: '1200.00',
      date: TODAY,
    });
    const policy = await grace.get<{
      lines: { partyName: string; kind: string; amount: string }[];
    }>(`/api/policies/${id}`);
    const paid = policy.lines
      .filter((line) => line.partyName === 'Sam Rivera' && line.kind === 'COMMISSION')
      .reduce((total, line) => total + Number(line.amount), 0);
    expect(paid).toBeGreaterThan(0);
    expect(Number(guess.firstYear)).toBeCloseTo(paid, 2);
    // Trying a sale changes nothing. The bonus moves only once the sale is real.
    const bonus = guess.bonuses.find((row) => row.program.startsWith('Life leaders'));
    const after = await sam.post<Estimate>('/api/me/estimate', sale);
    expect(after.bonuses.find((row) => row.program === bonus?.program)?.payNow).toBe(
      bonus?.payAfter,
    );
    expect(Number(guess.total)).toBeCloseTo(
      Number(guess.firstYear) + guess.bonuses.reduce((sum, row) => sum + Number(row.more), 0),
      2,
    );
  });
  it('shows nothing about anyone above them', async () => {
    const [me] = await grace.get<{ upline: string }[]>('/api/producers?search=Sam%20Rivera');
    const text = JSON.stringify(await sam.post('/api/me/estimate', sale));
    expect(me?.upline).toBeTruthy();
    expect(text).not.toContain(me?.upline);
    expect(text).not.toContain('OVERRIDE');
  });
  it('refuses a product they have no plan for', async () => {
    const { status } = await sam.send('POST', '/api/me/estimate', { ...sale, productCode: 'NOPE' });
    expect(status).toBe(422);
  });
});

describe('partner view (FIX-31)', () => {
  interface Ready {
    name: string;
    state: string;
    line: string;
    ready: boolean;
    missing: string[];
  }
  it('lists who in the team can sell by state, and matches clearance', async () => {
    const rows = await agency.get<Ready[]>('/api/me/team/readiness');
    const team = await agency.get<{ name: string }[]>('/api/me/team');
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => team.some((member) => member.name === row.name))).toBe(true);
    const first = rows.find((row) => row.ready);
    const { clearance } = await grace.get<{
      clearance: { state: string; productLine: string; cleared: boolean }[];
    }>(`/api/producers/${idOf(first?.name ?? '')}`);
    expect(
      clearance.find((cell) => cell.state === first?.state && cell.productLine === first?.line)
        ?.cleared,
    ).toBe(true);
    for (const row of rows.filter((item) => !item.ready)) expect(row.missing).not.toHaveLength(0);
  });
  it('never says why a background or sanctions check is open', async () => {
    const name = (await agency.get<Ready[]>('/api/me/team/readiness')).find(
      (row) => row.ready,
    )?.name;
    const set = (result: string) =>
      world.db.system((tx) =>
        tx.query(
          `UPDATE credential_check SET result = $2 WHERE kind = 'BACKGROUND' AND party_id = $1`,
          [idOf(name ?? ''), result],
        ),
      );
    await set('REVIEW');
    const rows = (await agency.get<Ready[]>('/api/me/team/readiness')).filter(
      (row) => row.name === name,
    );
    await set('CLEAR');
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => !row.ready)).toBe(true);
    expect(JSON.stringify(rows)).not.toMatch(/background|sanction/i);
    expect(JSON.stringify(rows)).toContain('We are still checking something with them.');
  });
  it('gives a file, and nothing to someone without a team', async () => {
    const file = await agency.raw('/api/me/team/readiness/file');
    expect(file.status).toBe(200);
    expect(file.text).toContain('Ready to sell');
    expect(await sam.get('/api/me/team/readiness')).toEqual([]);
  });
});

describe('report builder (FIX-37)', () => {
  interface Built {
    columns: { key: string }[];
    rows: Record<string, string | number>[];
    total: Record<string, string | number> | null;
    chart: { rows: { name: string; value: string }[] } | null;
  }
  interface Choices {
    key: string;
    dimensions: { key: string }[];
    measures: { key: string }[];
  }
  const built = (query: string): Promise<Built> => grace.get(`/api/built-report?${query}`);

  it('runs every column of every kind of report, with every filter', async () => {
    for (const source of await grace.get<Choices[]>('/api/report-choices')) {
      const numbers = source.measures.map((item) => item.key).join(',');
      for (const { key } of source.dimensions) {
        const report = await built(`source=${source.key}&columns=${key},${numbers}&chart=BARS`);
        expect(report.columns).toHaveLength(source.measures.length + 1);
        expect(report.rows.length, `${source.key} by ${key}`).toBeGreaterThan(0);
      }
      await built(
        `source=${source.key}&columns=${source.dimensions.map((item) => item.key).join(',')}&from=2026-01-01&to=${TODAY}&line=LIFE&state=TX&level=AGENT&partyId=${idOf('John Carter')}&team=1`,
      );
    }
  });
  it('adds up to its total, and to Insights', async () => {
    const dates = `from=2026-01-01&to=${TODAY}`;
    const report = await built(`source=SALES&columns=line,premium,policies&${dates}`);
    const added = report.rows.reduce((sum, row) => sum + Number(row.premium), 0);
    expect(added).toBeCloseTo(Number(report.total?.premium), 2);
    const insights = await grace.get<{
      totals: { premium: string; policies: number; earned: string };
    }>(`/api/insights?${dates}`);
    expect(report.total).toMatchObject({
      premium: insights.totals.premium,
      policies: insights.totals.policies,
    });
    const pay = await built(`source=COMMISSION&columns=kind,earned&${dates}`);
    expect(pay.total?.earned).toBe(insights.totals.earned);
  });
  it('fills empty months, sorts, and gives a file', async () => {
    const months = await built(
      `source=SALES&columns=month,premium&chart=MONTHS&from=2026-01-01&to=${TODAY}`,
    );
    expect(months.chart?.rows).toHaveLength(12);
    const sorted = await built('source=SALES&columns=producer,policies&sort=policies&descending=0');
    const counts = sorted.rows.map((row) => Number(row.policies));
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
    const file = await grace.raw('/api/built-report/file?source=SALES&columns=producer,premium');
    expect(file.text).toContain('"Producer","Premium"');
  });
  it('takes only names it offers', async () => {
    for (const columns of ['password_hash', 'constructor', 'p.name;drop table party']) {
      const { status } = await grace.send(
        'GET',
        `/api/built-report?source=SALES&columns=${encodeURIComponent(columns)}`,
      );
      expect(status).toBe(422);
    }
    expect((await sam.send('GET', '/api/built-report?source=SALES&columns=producer')).status).toBe(
      403,
    );
  });

  const layout = { source: 'SALES', columns: ['state', 'premium'], chart: 'BARS' };
  const colleague = async (name: string): Promise<string> =>
    (await grace.get<{ id: string; name: string }[]>('/api/colleagues')).find(
      (row) => row.name === name,
    )?.id ?? '';

  it('keeps a private report private, and lets only its owner change it', async () => {
    const { id } = await grace.post<{ id: string }>('/api/reports', {
      name: 'Mine alone',
      report: 'built',
      layout,
      shared: false,
      period: 'THIS_YEAR',
    });
    expect((await alex.send('GET', `/api/saved-reports/${id}`)).status).toBe(404);
    const tiles = [{ reportId: id }];
    const refused = await grace.send('POST', '/api/dashboards', { name: 'Shared', tiles });
    expect(refused.status).toBe(422);
    await grace.put(`/api/reports/${id}`, {
      name: 'For everyone',
      report: 'built',
      layout,
      shared: true,
      period: 'THIS_YEAR',
    });
    expect(await alex.get(`/api/saved-reports/${id}`)).toMatchObject({ isMine: false });
    expect(
      (
        await alex.send('PUT', `/api/reports/${id}`, {
          name: 'Taken over',
          report: 'built',
          layout,
        })
      ).status,
    ).toBe(403);
    expect((await alex.send('DELETE', `/api/reports/${id}`)).status).toBe(403);

    const made = await grace.post<{ id: string }>('/api/dashboards', { name: 'Sales', tiles });
    const open = await alex.get<{ tiles: { report: Built }[] }>(`/api/dashboards/${made.id}`);
    expect(open.tiles[0]?.report.rows.length).toBeGreaterThan(0);
    // It cannot disappear from under a dashboard.
    expect((await grace.send('DELETE', `/api/reports/${id}`)).status).toBe(409);
    expect((await alex.send('DELETE', `/api/dashboards/${made.id}`)).status).toBe(403);
    expect((await grace.send('DELETE', `/api/dashboards/${made.id}`)).status).toBe(200);
    expect((await grace.send('DELETE', `/api/reports/${id}`)).status).toBe(200);
  });
  it('sends a scheduled report once a week, and only to Operations', async () => {
    const report = {
      name: 'Weekly sales',
      report: 'built',
      layout,
      period: 'LAST_12_MONTHS',
      schedule: 'WEEKLY',
    };
    expect((await grace.send('POST', '/api/reports', report)).status).toBe(422);
    const outsider = await world.db.system((tx) =>
      tx.query<{ id: string }>(`SELECT id FROM app_user WHERE email = $1`, [people.sam]),
    );
    expect(
      (await grace.send('POST', '/api/reports', { ...report, sendTo: [outsider[0]?.id] })).status,
    ).toBe(422);
    const { id } = await grace.post<{ id: string }>('/api/reports', {
      ...report,
      sendTo: [await colleague('Alex Morgan')],
    });
    expect(await grace.get(`/api/saved-reports/${id}`)).toMatchObject({ nextSendOn: '2026-12-31' });
    const sent = () =>
      world.db.system((tx) =>
        tx.query<{ recipient: string; body: string }>(
          `SELECT recipient, body FROM message WHERE subject = 'Weekly sales'`,
        ),
      );
    const on = (day: string) =>
      runDailyForAll(
        world.db,
        samplePorts(() => day),
        day,
      );
    await on('2026-12-30');
    expect(await sent()).toHaveLength(0);
    await on('2026-12-31');
    const [email] = await sent();
    expect(email?.recipient).toBe(people.second);
    expect(email?.body).toMatch(/Premium: \$[\d,]+/);
    await on('2027-01-01');
    expect(await sent()).toHaveLength(1);
    await on('2027-01-07');
    expect(await sent()).toHaveLength(2);
  }, 60_000);
});
