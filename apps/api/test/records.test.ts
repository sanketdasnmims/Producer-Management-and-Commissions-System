import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runDailyForAll } from '../src/daily.js';
import { samplePorts } from '../src/ports/sample.js';
import {
  type Client,
  TODAY,
  type World,
  applicant,
  base64,
  createWorld,
  finishApplication,
  people,
} from './helpers.js';

let world: World;
let grace: Client;
let sam: Client;
let ids: Map<string, string>;
const idOf = (name: string): string => ids.get(name) ?? '';

beforeAll(async () => {
  world = await createWorld();
  grace = await world.as(people.operations);
  sam = await world.as(people.sam);
  const producers = await grace.get<{ id: string; name: string }[]>('/api/producers');
  ids = new Map(producers.map((row) => [row.name, row.id]));
}, 120_000);
afterAll(() => world.close());

interface Task {
  type: string;
  title: string;
  detail: string;
  subjectId: string;
}
const tasks = (): Promise<Task[]> => grace.get<Task[]>('/api/work-items');
interface Detail {
  clearance: { state: string; productLine: string; cleared: boolean }[];
  timeline: { action: string; summary: string; before: unknown; after: unknown }[];
  syncedAt: string;
  syncSource: string;
  syncProblem: string | null;
}
const detail = (name: string): Promise<Detail> => grace.get(`/api/producers/${idOf(name)}`);

const sell = (number: string, seller: string, state = 'TX') =>
  grace.post('/api/policies', {
    number,
    productCode: 'WL10',
    state,
    customer: 'Test family',
    saleDate: TODAY,
    effectiveOn: TODAY,
    termEndsOn: '2036-12-24',
    annualPremium: '1200.00',
    monthlyPremium: '100.00',
    sellers: [{ partyId: idOf(seller), premiumPct: '100' }],
  });
const collect = (id: string, policyNumber: string, amount = '100.00') =>
  grace.post<{ outcome: string }>('/api/events', {
    sourceEventId: id,
    policyNumber,
    kind: 'COLLECTED',
    amount,
    date: TODAY,
  });
/** Every balance that could move if something were paid twice. */
const balances = async (): Promise<unknown> =>
  world.db.system((tx) =>
    tx.query(
      `SELECT (SELECT count(*) || ':' || sum(amount) FROM commission_line) AS lines,
              (SELECT sum(advanced) || ':' || sum(repaid) FROM advance_account) AS advances,
              (SELECT count(*) || ':' || sum(debit) FROM journal_entry) AS ledger,
              (SELECT count(*) || ':' || sum(paid) FROM payment) AS payments`,
    ),
  );

describe('license sync (LIC-8 to LIC-10, E2E-23)', () => {
  it('changes nothing when nothing changed, and says where the data came from', async () => {
    const result = await grace.post<{ ok: boolean; changes: string[] }>(
      `/api/producers/${idOf('John Carter')}/sync`,
    );
    expect(result).toMatchObject({ ok: true, changes: [] });
    expect((await detail('John Carter')).syncSource).toBe('NIPR simulator');
  });

  it('closes the state, opens one task and holds new commission when a license is lost', async () => {
    const john = idOf('John Carter');
    await grace.post(`/api/producers/${john}/simulate`, { action: 'EXPIRE', state: 'TX' });
    const ports = samplePorts(() => TODAY);
    const [, northfield] = await runDailyForAll(world.db, ports, TODAY);
    expect(northfield?.summary).toContain('1 changed');
    const after = await detail('John Carter');
    expect(after.clearance.filter((cell) => cell.state === 'TX' && cell.cleared)).toEqual([]);
    const change = after.timeline.find((item) => item.action === 'LICENSE_CHANGED');
    expect(change?.before).toMatchObject({ status: 'ACTIVE' });
    expect(change?.after).toMatchObject({ status: 'LAPSED' });
    const lost = (await tasks()).filter((item) => item.type === 'LICENSE_LOST');
    expect(lost).toHaveLength(1);

    await grace.post(`/api/producers/${john}/sync`);
    expect((await tasks()).filter((item) => item.type === 'LICENSE_LOST')).toHaveLength(1);

    const { id } = await sell('T-LOST', 'John Carter');
    await collect('T-LOST-1', 'T-LOST');
    const policy = await grace.get<{ lines: { status: string }[] }>(`/api/policies/${String(id)}`);
    expect(new Set(policy.lines.map((line) => line.status))).toEqual(new Set(['HELD']));

    await grace.post(`/api/producers/${john}/simulate`, { action: 'RESTORE' });
    await grace.post(`/api/producers/${john}/sync`);
    expect((await tasks()).filter((item) => item.type === 'LICENSE_LOST')).toEqual([]);
  });

  it('runs once a day, however often it is asked', async () => {
    const [first] = await runDailyForAll(
      world.db,
      samplePorts(() => TODAY),
      TODAY,
    );
    expect(first?.summary).toBe('Already done today.');
  });

  it('keeps the last known licenses and opens a task when the source does not answer', async () => {
    const maya = idOf('Maya Chen');
    await grace.post(`/api/producers/${maya}/simulate`, { action: 'FAIL_SYNC', on: true });
    const failed = await grace.post<{ ok: boolean }>(`/api/producers/${maya}/sync`);
    expect(failed.ok).toBe(false);
    const after = await detail('Maya Chen');
    expect(after.syncProblem).toContain('did not answer');
    expect(after.clearance.some((cell) => cell.cleared)).toBe(true);
    const failing = async (): Promise<boolean> =>
      (await tasks()).some((item) => item.type === 'SYNC_FAILED' && item.subjectId === maya);
    expect(await failing()).toBe(true);
    await grace.post(`/api/producers/${maya}/simulate`, { action: 'FAIL_SYNC', on: false });
    await grace.post(`/api/producers/${maya}/sync`);
    expect(await failing()).toBe(false);
  });

  it('lists what ends soon, using the warning days in Limits, for staff and producers alike', async () => {
    const expiries = await grace.get<{ kind: string; partyName: string }[]>('/api/expiries');
    expect(
      expiries.some((item) => item.kind === 'INSURANCE' && item.partyName === 'Tom Becker'),
    ).toBe(true);
    const set = await grace.post<{ id: string }>('/api/change-sets', { title: 'Shorter warning' });
    await grace.post(`/api/change-sets/${set.id}/changes`, {
      type: 'SET_PARAMETER',
      key: 'license_warning_days',
      value: [10],
    });
    await grace.post(`/api/change-sets/${set.id}/test`);
    await grace.post(`/api/change-sets/${set.id}/release`);
    expect(await grace.get('/api/expiries')).toEqual([]);
    await grace.post(`/api/change-sets/${set.id}/undo`);
  });
});

describe('filings (APT-11, APT-12, E2E-24)', () => {
  interface Filing {
    id: string;
    status: string;
    state: string;
    dueOn: string;
    fee: string | null;
    tries: number;
  }
  const filings = (name: string): Promise<Filing[]> =>
    grace.get(`/api/filings?partyId=${idOf(name)}`);
  const clearTexas = (name: string): Promise<unknown> =>
    world.db.system((tx) =>
      tx.query("DELETE FROM appointment WHERE party_id = $1 AND state = 'TX'", [idOf(name)]),
    );

  it('files once with the first Texas sale, with the due date and fee', async () => {
    await clearTexas('Sam Rivera');
    await sell('T-TX-1', 'Sam Rivera');
    await sell('T-TX-2', 'Sam Rivera');
    const sent = await filings('Sam Rivera');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      status: 'ACCEPTED',
      state: 'TX',
      dueOn: '2027-01-23',
      fee: '11.00',
    });
  });

  it('keeps one history when a rejected request is corrected and sent again', async () => {
    const priya = idOf('Priya Natarajan');
    await clearTexas('Priya Natarajan');
    await grace.post(`/api/producers/${priya}/simulate`, { action: 'FILING', answer: 'REJECT' });
    await sell('T-TX-3', 'Priya Natarajan');
    const [rejected] = await filings('Priya Natarajan');
    expect(rejected?.status).toBe('REJECTED');
    expect((await tasks()).some((item) => item.subjectId === rejected?.id)).toBe(true);
    await grace.post(`/api/producers/${priya}/simulate`, { action: 'FILING', answer: 'ACCEPT' });
    await grace.post(`/api/filings/${rejected?.id}/submit`);
    expect(await filings('Priya Natarajan')).toEqual([
      expect.objectContaining({ id: rejected?.id, status: 'ACCEPTED', tries: 2 }),
    ]);
    expect((await tasks()).some((item) => item.subjectId === rejected?.id)).toBe(false);
  });

  it('previews many without sending any, then does each and reports each', async () => {
    const { rows } = await world.db.system(async (tx) => ({
      rows: await tx.query<{ id: string }>(
        "SELECT a.id FROM appointment a JOIN party p ON p.id = a.party_id WHERE a.status = 'ACTIVE' AND a.state = 'OH' AND p.name <> 'Pier Nine Agency' LIMIT 5",
      ),
    }));
    const request = { action: 'RENEW', appointmentIds: rows.map((row) => row.id) };
    const before = (await grace.get<unknown[]>('/api/filings')).length;
    const preview = await grace.post<{ ok: boolean; fee: string }[]>('/api/filings/bulk', request);
    expect(preview).toHaveLength(5);
    expect(preview.every((row) => row.ok && row.fee === '21.00')).toBe(true);
    expect((await grace.get<unknown[]>('/api/filings')).length).toBe(before);
    const sent = await grace.post<{ ok: boolean }[]>('/api/filings/bulk', {
      ...request,
      preview: false,
    });
    expect(sent.filter((row) => row.ok)).toHaveLength(5);
    expect((await grace.get<unknown[]>('/api/filings')).length).toBe(before + 5);
  });

  it('says a fee is not set, and never shows it as zero', async () => {
    await world.db.system((tx) =>
      tx.query("UPDATE state_rule SET appointment_fee = NULL WHERE state = 'OH'"),
    );
    await world.db.system((tx) =>
      tx.query("DELETE FROM appointment_filing WHERE state = 'OH' AND party_id = $1", [
        idOf('Tom Becker'),
      ]),
    );
    await world.db.system((tx) =>
      tx.query('DELETE FROM appointment WHERE party_id = $1', [idOf('Tom Becker')]),
    );
    const [row] = await grace.post<{ ok: boolean; fee: string | null }[]>('/api/filings/bulk', {
      action: 'APPOINT',
      partyIds: [idOf('Tom Becker')],
      state: 'OH',
      lineOfAuthority: 'LIFE',
    });
    expect(row).toMatchObject({ ok: true, fee: null });
  });
});

describe('invitation to active (ONB-15 to ONB-17, E2E-25)', () => {
  const NPN = '81110012';
  const call = async (method: 'GET' | 'POST', path: string, token: string, body?: object) => {
    const response = await world.app.inject({
      method,
      url: `/api/public/northfield${path}`,
      headers: { 'x-application-token': token, 'x-invitation': token },
      ...(body ? { payload: body } : {}),
    });
    return { status: response.statusCode, body: response.json() };
  };

  it('goes from invitation to active with each stage dated, and not before every step is done', async () => {
    const { path } = await grace.post<{ path: string }>('/api/invitations', {
      email: 'new.person@example.com',
      name: 'New Person',
    });
    const secret = path.split('invite=')[1] ?? '';
    expect((await call('GET', '/invitation', secret)).body).toMatchObject({
      email: 'new.person@example.com',
    });
    const person = await applicant(world, {
      npn: NPN,
      name: 'New Person',
      email: 'new.person@example.com',
      invitation: secret,
    });
    const { id } = person;
    // The link works once.
    expect((await call('GET', '/invitation', secret)).status).toBe(409);

    const refused = await grace.send('POST', `/api/onboarding/${id}/approve`);
    expect(refused.status).toBe(409);
    expect((await grace.get<{ nextAction: string }>(`/api/applications/${id}`)).nextAction).toBe(
      'Your details',
    );

    const colleagues = await grace.get<{ id: string; name: string }[]>('/api/colleagues');
    await grace.post(`/api/applications/${id}/owner`, { ownerId: colleagues[0]?.id });
    await finishApplication(person);
    // Nobody is approved without a person unless the carrier turned that on (FIX-02).
    await grace.post(`/api/onboarding/${id}/approve`);
    const done = await grace.get<{
      status: string;
      owner: string;
      partyId: string;
      stages: { key: string; at: string | null }[];
    }>(`/api/applications/${id}`);
    expect(done.status).toBe('APPROVED');
    expect(done.owner).toBe(colleagues[0]?.name);
    expect(done.stages.map((stage) => stage.key)).toEqual([
      'invited',
      'started',
      'licenses',
      'submitted',
      'checks',
      'decided',
      'active',
    ]);
    expect(done.stages.every((stage) => stage.at)).toBe(true);
    const files = await grace.get<{ kind: string }[]>(`/api/documents?partyId=${done.partyId}`);
    expect(files.map((file) => file.kind).sort()).toEqual(['INSURANCE', 'SIGNED_CONTRACT', 'W9']);
  });

  it('lists each bad row of a file and still sends the good ones', async () => {
    const rows = await grace.post<{ line: number; problem: string | null }[]>(
      '/api/invitations/file',
      {
        name: 'people.csv',
        mediaType: 'text/csv',
        base64: base64(
          'Name,Email\nA One,a.one@example.com\nBad,not-an-email\nB Two,b.two@example.com',
        ),
      },
    );
    expect(rows.map((row) => row.problem === null)).toEqual([true, false, true]);
    expect(rows[1]?.line).toBe(3);
  });

  it('opens a sensitive file only for people with the right, and records every opening', async () => {
    const files = await grace.get<{ id: string; kind: string }[]>(
      `/api/documents?partyId=${idOf('Sam Rivera')}`,
    );
    const w9 = files.find((file) => file.kind === 'W9')?.id ?? '';
    const alex = await world.as(people.second);
    expect((await alex.send('GET', `/api/producers/${idOf('Sam Rivera')}`)).status).toBe(200);
    const open = (client: string) =>
      world.as(client).then((who) => who.raw(`/api/documents/${w9}/file`));
    expect((await open(people.second)).status).toBe(403);
    const opened = await open(people.operations);
    expect(opened.status).toBe(200);
    expect(opened.text).toContain('FORM W-9');
    const views = (await detail('Sam Rivera')).timeline.filter(
      (item) => item.action === 'DOCUMENT_VIEWED',
    );
    expect(views).toHaveLength(1);
    // Nobody reaches it by looking at the portal as the producer.
    const preview = await alex.raw(`/api/me/documents/${w9}/file`, {
      'x-view-as': idOf('Sam Rivera'),
    });
    expect(preview.status).toBe(403);
  });

  it('stores files encrypted', async () => {
    const [row] = await world.db.system((tx) =>
      tx.query<{ sealed: Buffer }>("SELECT sealed FROM document WHERE kind = 'W9' LIMIT 1"),
    );
    expect(row?.sealed.toString('latin1')).not.toContain('W-9');
  });

  it('refuses a file that is not what its name says, and keeps the first of two versions', async () => {
    const tom = idOf('Tom Becker');
    const send = (contents: string, mediaType = 'text/plain') =>
      grace.send('POST', `/api/producers/${tom}/documents`, {
        kind: 'VOIDED_CHECK',
        name: 'check.pdf',
        mediaType,
        base64: base64(contents),
      });
    expect((await send('hello', 'application/pdf')).status).toBe(422);
    expect((await send('first')).status).toBe(200);
    expect((await send('second')).status).toBe(200);
    const checks = (
      await grace.get<{ id: string; kind: string; status: string }[]>(
        `/api/documents?partyId=${tom}`,
      )
    ).filter((file) => file.kind === 'VOIDED_CHECK');
    expect(checks.map((file) => file.status)).toEqual(['WAITING', 'REPLACED']);
    expect(
      (await grace.send('POST', `/api/documents/${checks[0]?.id}/review`, { accept: false }))
        .status,
    ).toBe(422);
    await grace.post(`/api/documents/${checks[0]?.id}/review`, {
      accept: false,
      reason: 'The number is cut off.',
    });
    const messages = await grace.get<{ subject: string }[]>(`/api/producers/${tom}/messages`);
    expect(messages[0]?.subject).toBe('We need a new Voided check');
  });

  it('gives access only from someone who has it, and never to yourself', async () => {
    const people_ = await grace.get<{ id: string; name: string }[]>('/api/colleagues');
    const id = (name: string) => people_.find((row) => row.name === name)?.id;
    const alex = await world.as(people.second);
    expect(
      (await alex.send('PUT', `/api/colleagues/${id('Alex Morgan')}/sensitive`, { allow: true }))
        .status,
    ).toBe(403);
    expect(
      (await grace.send('PUT', `/api/colleagues/${id('Grace Kim')}/sensitive`, { allow: false }))
        .status,
    ).toBe(403);
    expect(
      (await grace.send('PUT', `/api/colleagues/${id('Alex Morgan')}/sensitive`, { allow: true }))
        .status,
    ).toBe(200);
    await grace.send('PUT', `/api/colleagues/${id('Alex Morgan')}/sensitive`, { allow: false });
  });

  it('counts education hours in the renewal period (TRN-8)', async () => {
    const john = await grace.get<{
      education: { state: string; needed: number; done: number; short: number }[];
    }>(`/api/producers/${idOf('John Carter')}`);
    expect(john.education.find((row) => row.state === 'OH')).toMatchObject({
      needed: 24,
      done: 24,
      short: 0,
    });
  });
});

describe('statements and own details (PAY-14, POR-10, POR-11, E2E-26)', () => {
  it('opens to lines that add up to the run to the cent, on screen, in CSV and in PDF', async () => {
    const [latest] =
      await sam.get<{ id: string; activity: string; paid: string }[]>('/api/me/statements');
    const statement = await sam.get<{
      payment: { openingBalance: string; activity: string; paid: string; closingBalance: string };
      lines: { amount: string }[];
    }>(`/api/me/statements/${latest?.id}`);
    const cents = (value: string): number => Math.round(Number(value) * 100);
    const total = statement.lines.reduce((sum, line) => sum + cents(line.amount), 0);
    expect(total).toBe(cents(statement.payment.activity));
    expect(cents(statement.payment.openingBalance) + total - cents(statement.payment.paid)).toBe(
      cents(statement.payment.closingBalance),
    );
    const csv = await sam.raw(`/api/me/statements/${latest?.id}/file/csv`);
    expect(csv.text).toContain(`"Net pay","","","","${latest?.paid}"`);
    const pdf = await sam.raw(`/api/me/statements/${latest?.id}/file/pdf`);
    expect(pdf.text.startsWith('%PDF-')).toBe(true);
  });

  it("never gives one producer another's data, by any address or API call", async () => {
    const maya = idOf('Maya Chen');
    const [statement, line, document, advance] = await world.db.system(async (tx) => [
      (
        await tx.query<{ id: string }>('SELECT id FROM payment WHERE party_id = $1 LIMIT 1', [maya])
      )[0]?.id,
      (
        await tx.query<{ id: string }>(
          'SELECT id FROM commission_line WHERE party_id = $1 LIMIT 1',
          [maya],
        )
      )[0]?.id,
      (
        await tx.query<{ id: string }>('SELECT id FROM document WHERE party_id = $1 LIMIT 1', [
          maya,
        ])
      )[0]?.id,
      (
        await tx.query<{ id: string }>(
          'SELECT id FROM advance_account WHERE party_id <> $1 LIMIT 1',
          [idOf('Sam Rivera')],
        )
      )[0]?.id,
    ]);
    for (const url of [
      `/api/me/statements/${statement}`,
      `/api/me/statements/${statement}/file/pdf`,
      `/api/me/statements/${statement}/file/csv`,
      `/api/me/documents/${document}/file`,
      `/api/me/advances/${advance}/history`,
    ]) {
      expect((await sam.raw(url)).status, url).toBe(404);
    }
    expect(
      (await sam.send('POST', '/api/me/disputes', { lineId: line, question: 'What is this?' }))
        .status,
    ).toBe(404);
    // The carrier's own addresses are closed, whatever ID is tried.
    const carrierOnly = world.app
      .printRoutes({ commonPrefix: false })
      .split('\n')
      .flatMap((row) => {
        const found = /(\/api\/\S*) \(([^)]*)\)/.exec(row);
        return found?.[1] ? [found[1]] : [];
      })
      .filter((url) => !/^\/api\/(me|public|session|health|v1|assistant)/.test(url));
    for (const url of [
      '/api/home',
      '/api/search?q=maya',
      '/api/payees',
      '/api/held',
      '/api/debts',
      '/api/expiries',
      '/api/filings',
      '/api/applications',
      '/api/documents',
      '/api/reports/year-end',
      '/api/ledger',
      '/api/keys',
      '/api/unmatched',
      '/api/export/producers',
      '/api/insights',
      `/api/producers/${maya}`,
      `/api/producers/${maya}/scorecard`,
      `/api/producers/${maya}/hierarchies`,
      `/api/producers/${maya}/messages`,
      `/api/statements/${statement}`,
      `/api/documents/${document}/file`,
      `/api/notes?type=party&id=${maya}`,
      ...carrierOnly.filter((url) => !url.includes(':')),
    ]) {
      expect([403, 404, 422], url).toContain((await sam.raw(url)).status);
      expect((await sam.raw(url)).text, url).not.toContain('Maya');
    }
  });

  it('hides customer names from an agency looking at its team', async () => {
    const agency = await world.as(people.agency);
    const team = await agency.get<{ customer: string; number: string }[]>(
      '/api/me/policies?team=true',
    );
    expect(team.length).toBeGreaterThan(0);
    expect(team.every((policy) => policy.customer === '')).toBe(true);
    expect(await agency.get('/api/me/policies?team=true&search=Avery')).toEqual([]);
  });

  it('keeps old and new contact details, and never keeps a full bank number', async () => {
    await sam.put('/api/me/contact', {
      email: 'sam.rivera@example.com',
      phone: '555-0100',
      contactBy: 'TEXT',
    });
    const change = (await detail('Sam Rivera')).timeline.find(
      (item) => item.action === 'CONTACT_CHANGED',
    );
    expect(change?.after).toMatchObject({ phone: '555-0100' });
    expect(change?.before).toHaveProperty('phone');
    await sam.put('/api/me/bank', {
      bankName: 'Sample Bank',
      holder: 'Sam Rivera',
      accountType: 'CHECKING',
      routing: '123456780',
      account: '9988776655',
    });
    const found = await world.db.system(async (tx) => {
      const tables = await tx.query<{ name: string }>(
        `SELECT format('%I.%I', table_schema, table_name) AS name FROM information_schema.tables
         WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema')`,
      );
      const hits: string[] = [];
      for (const { name } of tables) {
        const [hit] = await tx.query(
          `SELECT 1 FROM ${name} t WHERE t::text LIKE '%9988776655%' OR t::text LIKE '%123456780%' LIMIT 1`,
        );
        if (hit) hits.push(name);
      }
      return hits;
    });
    expect(found).toEqual([]);
    const run = await grace.post<{ id: string }>('/api/runs', {
      frequency: 'MONTHLY',
      periodEnd: TODAY,
    });
    const { payments } = await grace.get<{
      payments: { partyName: string; holdReason: string | null; paid: string }[];
    }>(`/api/runs/${run.id}`);
    expect(payments.find((row) => row.partyName === 'Sam Rivera')).toMatchObject({
      paid: '0.00',
      holdReason: expect.stringContaining('Bank details changed'),
    });
    await grace.send('DELETE', `/api/runs/${run.id}`);
  });
});

describe('events and exports (TXN-9 to TXN-11, PAY-15, PAY-16, E2E-27)', () => {
  it('fixes NL-999999 inside the app, and replaying the original changes no balance', async () => {
    const [event] = (
      await grace.get<{ id: string; policyNumber: string; status: string }[]>('/api/unmatched')
    ).filter((row) => row.policyNumber === 'NL-999999');
    expect(
      (
        await grace.send('POST', `/api/unmatched/${event?.id}`, {
          action: 'MATCH',
          policyNumber: 'NL-000000',
        })
      ).status,
    ).toBe(404);
    const before = await balances();
    await grace.post(`/api/unmatched/${event?.id}`, { action: 'MATCH', policyNumber: 'T-TX-1' });
    const after = await balances();
    expect(after).not.toEqual(before);
    expect(
      await grace.post('/api/events', {
        sourceEventId: 'NL-999999-collected',
        policyNumber: 'NL-999999',
        kind: 'COLLECTED',
        amount: '640.00',
        date: TODAY,
      }),
    ).toEqual({ outcome: 'ALREADY_RECORDED' });
    expect(await balances()).toEqual(after);
    expect(
      (
        await grace.send('POST', `/api/unmatched/${event?.id}`, {
          action: 'MATCH',
          policyNumber: 'T-TX-1',
        })
      ).status,
    ).toBe(409);
    expect((await tasks()).some((item) => item.type === 'SUSPENSE')).toBe(false);
    const kept = (
      await grace.get<{ policyNumber: string; status: string; resolvedBy: string }[]>(
        '/api/unmatched',
      )
    )[0];
    expect(kept).toMatchObject({
      policyNumber: 'NL-999999',
      status: 'CORRECTED',
      resolvedBy: 'Grace Kim',
    });
  });

  it('dismisses an event with a reason, and never pays it', async () => {
    await collect('GHOST-1', 'GHOST');
    const before = await balances();
    const [event] = (
      await grace.get<{ id: string; policyNumber: string }[]>('/api/unmatched')
    ).filter((row) => row.policyNumber === 'GHOST');
    await grace.post(`/api/unmatched/${event?.id}`, {
      action: 'DISMISS',
      reason: 'Sent by a test system',
    });
    expect(await balances()).toEqual(before);
  });

  it('reports an ID that comes back with other contents, and pays only the first', async () => {
    await collect('SAME-ID', 'T-TX-2', '100.00');
    const before = await balances();
    expect((await collect('SAME-ID', 'T-TX-2', '900.00')).outcome).toBe('DIFFERENT');
    expect((await collect('SAME-ID', 'T-TX-2', '100.00')).outcome).toBe('ALREADY_RECORDED');
    expect(await balances()).toEqual(before);
    expect((await tasks()).filter((item) => item.type === 'EVENT_CONFLICT')).toHaveLength(1);
  });

  it('previews a file row by row and saves nothing until told to', async () => {
    const file = {
      name: 'events.csv',
      mediaType: 'text/csv',
      base64: base64(
        `event_id,policy_number,kind,amount,date\nF-1,T-TX-2,collected,50.00,${TODAY}\nF-2,T-TX-2,collected,fifty,${TODAY}\nF-3,NOPE,collected,10.00,${TODAY}\nF-1,T-TX-2,collected,50.00,${TODAY}`,
      ),
    };
    const before = await balances();
    const preview = await grace.post<{
      saved: boolean;
      good: number;
      rows: { line: number; ok: boolean; result: string }[];
    }>('/api/import/events', file);
    expect(preview.saved).toBe(false);
    expect(preview.rows.map((row) => row.ok)).toEqual([true, false, true, true]);
    expect(preview.rows[1]).toMatchObject({ line: 3, result: expect.stringContaining('amount') });
    expect(preview.rows[3]?.result).toContain('Already recorded');
    expect(await balances()).toEqual(before);
    await grace.post('/api/import/events', { ...file, save: true });
    const saved = await balances();
    expect(saved).not.toEqual(before);
    await grace.post('/api/import/events', { ...file, save: true });
    expect(await balances()).toEqual(saved);
  });

  it('lets another system in with a key, for its own carrier only, until the key ends', async () => {
    const { key } = await grace.post<{ key: string }>('/api/keys', { name: 'Billing' });
    const send = (authorization: string, policyNumber = 'T-TX-2') =>
      world.app.inject({
        method: 'POST',
        url: '/api/v1/events',
        headers: { authorization },
        payload: {
          sourceEventId: `API-${policyNumber}`,
          policyNumber,
          kind: 'COLLECTED',
          amount: '10.00',
          date: TODAY,
        },
      });
    expect((await send('Bearer wrong')).statusCode).toBe(401);
    expect((await send(`Bearer ${key}`)).json()).toEqual({ outcome: 'POSTED' });
    expect((await send(`Bearer ${key}`, 'HB-5001')).json()).toEqual({ outcome: 'SUSPENSE' });
    const [stored] = await grace.get<{ id: string; ending: string }[]>('/api/keys');
    expect(stored?.ending).toBe(key.slice(-4));
    await grace.send('DELETE', `/api/keys/${stored?.id}`);
    expect((await send(`Bearer ${key}`)).statusCode).toBe(401);
  });

  it('exports a paid run whose totals match, with a year-end list that decides no tax', async () => {
    const runs = await grace.get<{ id: string; status: string; paid: string }[]>('/api/runs');
    const paid = runs.find((run) => run.status === 'PAID');
    const file = await grace.raw(`/api/runs/${paid?.id}/files/payments`);
    const total = file.text
      .split('\r\n')
      .slice(1)
      .reduce(
        (sum, row) => sum + Math.round(Number(row.split(',').at(-2)?.replaceAll('"', '')) * 100),
        0,
      );
    expect(total).toBe(Math.round(Number(paid?.paid) * 100));
    const ledger = await grace.raw(`/api/runs/${paid?.id}/files/ledger`);
    expect(ledger.text).toContain('Cash clearing');
    const year = await grace.get<{ rows: { paid: string }[]; questions: string[] }>(
      '/api/year-end/2026',
    );
    const [sum] = await world.db.system((tx) =>
      tx.query<{ total: string }>(
        "SELECT sum(p.paid)::text AS total FROM payment p JOIN commission_run r ON r.id = p.run_id JOIN tenant t ON t.id = p.tenant_id WHERE r.paid_on >= '2026-01-01' AND t.slug = 'northfield'",
      ),
    );
    expect(year.rows.reduce((all, row) => all + Math.round(Number(row.paid) * 100), 0)).toBe(
      Math.round(Number(sum?.total) * 100),
    );
    expect(year.questions.length).toBeGreaterThan(3);
  });
});

describe('scenarios and bonuses (RAT-10, RAT-11, INC-7, E2E-28)', () => {
  interface Result {
    changes: unknown[];
    result: {
      reproduces: boolean;
      posted: string;
      commission: { actual: string; scenario: string; difference: string };
      total: { actual: string; scenario: string; difference: string };
      byLine: { scenario: string }[];
      byLevel: { scenario: string }[];
      producers: { name: string; difference: string }[];
      forecast: { scenario: string; how: string };
    };
  }
  const assumptions = { months: 12, growthPct: 0, lapsePct: 0 };

  it('reproduces a past quarter exactly when nothing changes, and touches nothing live', async () => {
    const before = await balances();
    const { id } = await grace.post<{ id: string }>('/api/scenarios', {
      name: 'Same as live',
      periodFrom: '2026-04-01',
      periodTo: '2026-06-30',
    });
    const { result } = await grace.post<Result>(`/api/scenarios/${id}/run`);
    expect(Number(result.posted)).toBeGreaterThan(0);
    expect(result.commission.actual).toBe(result.posted);
    expect(result.reproduces).toBe(true);
    expect(result.total.difference).toBe('0.00');
    expect(await balances()).toEqual(before);
  });

  it('adds up by line and by level, and names who gains', async () => {
    const before = await balances();
    const { id } = await grace.post<{ id: string }>('/api/scenarios', {
      name: 'Higher level pay',
      periodFrom: '2026-04-01',
      periodTo: '2026-06-30',
    });
    await grace.put(`/api/scenarios/${id}`, {
      changes: [
        {
          type: 'RATE',
          planCode: 'LIFE_LEVEL',
          level: 'STREET',
          yearFrom: 1,
          yearTo: 99,
          value: 22,
        },
      ],
      assumptions: { ...assumptions, growthPct: 10 },
    });
    const { result } = await grace.post<Result>(`/api/scenarios/${id}/run`);
    const sum = (rows: { scenario: string }[]): number =>
      rows.reduce((all, row) => all + Math.round(Number(row.scenario) * 100), 0);
    expect(sum(result.byLine)).toBe(Math.round(Number(result.total.scenario) * 100));
    expect(sum(result.byLevel)).toBe(sum(result.byLine));
    expect(result.producers.some((row) => Number(row.difference) > 0)).toBe(true);
    expect(result.forecast.how).toContain('10% growth');
    expect(await balances()).toEqual(before);
  });

  it('creates Life leaders with three levels and every condition, as the form sends it', async () => {
    const { programs } = await grace.get<{
      programs: {
        name: string;
        levels: unknown;
        periodStart: string;
        periodEnd: string;
        productLine: string;
      }[];
    }>('/api/configuration');
    const live = programs.find((program) => program.name === 'Life leaders 2026');
    const set = await grace.post<{ id: string }>('/api/change-sets', { title: 'Bonus copy' });
    await grace.post(`/api/change-sets/${set.id}/changes`, {
      type: 'CREATE_INCENTIVE',
      name: 'Life leaders copy',
      productLine: live?.productLine,
      periodStart: live?.periodStart,
      periodEnd: live?.periodEnd,
      levels: live?.levels,
    });
    await grace.post(`/api/change-sets/${set.id}/test`);
    await grace.post(`/api/change-sets/${set.id}/release`);
    const again = await grace.get<{ programs: { name: string; levels: unknown }[] }>(
      '/api/configuration',
    );
    expect(again.programs.find((program) => program.name === 'Life leaders copy')?.levels).toEqual(
      live?.levels,
    );
  });
});

describe('reports (REP-6, REP-7, E2E-29)', () => {
  interface Report {
    columns: { key: string }[];
    rows: Record<string, string>[];
    total: Record<string, string>;
    ties: { label: string; ok: boolean | null }[];
  }
  const period = 'from=2020-01-01&to=2027-03-31';

  it('ties to payment runs and the ledger, also after a write-off', async () => {
    const [advance] = await grace.get<{ id: string; balance: string }[]>('/api/advances');
    await grace.post(`/api/advances/${advance?.id}`, {
      action: 'WRITE_OFF',
      amount: '25.00',
      reason: 'Too small to chase',
    });
    for (const key of ['commission-by-line', 'advances-owed']) {
      const report = await grace.get<Report>(`/api/reports/${key}?${period}`);
      expect(report.ties.filter((tie) => tie.ok !== null).length).toBeGreaterThan(0);
      expect(
        report.ties.filter((tie) => tie.ok === false),
        key,
      ).toEqual([]);
    }
  });

  it('filters rows and exports exactly those rows', async () => {
    const all = await grace.get<Report>(`/api/reports/commission-by-line?${period}`);
    const life = await grace.get<Report>(`/api/reports/commission-by-line?${period}&line=LIFE`);
    expect(life.rows).toHaveLength(1);
    expect(all.rows.length).toBeGreaterThan(1);
    expect(life.rows[0]?.total).toBe(all.rows.find((row) => row.line === 'Life')?.total);
    const file = await grace.raw(`/api/reports/commission-by-line/file?${period}&line=LIFE`);
    expect(file.text.split('\r\n')).toHaveLength(3);
    for (const key of [
      'persistency',
      'chargebacks',
      'expiring-licenses',
      'time-to-onboard',
      'year-end',
    ]) {
      const report = await grace.get<Report>(
        `/api/reports/${key}?${key === 'year-end' ? 'to=2026-12-24' : period}`,
      );
      expect(report.rows.length, key).toBeGreaterThan(0);
    }
  });

  it('keeps a formula out of a spreadsheet', async () => {
    await world.db.system((tx) =>
      tx.query("UPDATE party SET name = '=1+1' WHERE name = 'Harmon Insurance Agency'"),
    );
    const file = await grace.raw('/api/export/producers');
    expect(file.text).toContain(`"'=1+1"`);
  });

  it('answers the home page, search, scorecard and policy pages', async () => {
    expect(await grace.get('/api/home')).toHaveProperty('momentum');
    const found = await grace.get<{ kind: string; title: string }[]>('/api/search?q=sam');
    expect(found.some((item) => item.kind === 'PRODUCER' && item.title === 'Sam Rivera')).toBe(
      true,
    );
    expect(await grace.get('/api/search?q=%25%25')).toEqual([]);
    expect(await grace.get(`/api/producers/${idOf('Sam Rivera')}/scorecard`)).toHaveProperty(
      'persistency',
    );
    const cards = await grace.get<{ chain: { name: string }[] }[]>(
      `/api/producers/${idOf('Sam Rivera')}/hierarchies`,
    );
    expect(cards[0]?.chain.map((step) => step.name)).toEqual([
      'Summit Marketing',
      'Blue Ridge Partners',
      'Lakeside Agency',
      'Sam Rivera',
    ]);
  });
});

describe('just-in-time appointments (FIX-40)', () => {
  interface Row {
    partyName: string;
    state: string;
    productLine: string;
    group: string;
    fee: string | null;
  }
  it('tells send now, wait and cannot apart, and sends only the first', async () => {
    const maya = idOf('Maya Chen');
    const request = { partyIds: [maya], states: ['OH', 'CO'], lines: ['LIFE', 'ANNUITY', 'PC'] };
    const plan = await grace.post<Row[]>('/api/appointments/plan', request);
    expect(plan).toHaveLength(6);
    expect(plan.find((row) => row.state === 'CO')?.group).toBe('NO');
    expect(plan.every((row) => ['NOW', 'WAIT', 'NO'].includes(row.group))).toBe(true);
  });

  it('holds the request, then sends it when the policy system reports an application', async () => {
    const person = await applicant(world, { npn: '81110030', name: 'Waits Here' });
    await finishApplication(person);
    await grace.post(`/api/onboarding/${person.id}/approve`);
    await world.db.system((tx) =>
      tx.query("UPDATE state_rule SET appointment_fee = 16 WHERE state = 'OH'"),
    );
    const waiting = () =>
      grace.get<{ rows: (Row & { partyId: string })[]; feesHeld: string }>(
        '/api/appointments/waiting',
      );
    const before = await waiting();
    const row = before.rows.find((item) => item.partyName === 'Waits Here');
    expect(row).toMatchObject({ state: 'OH', productLine: 'LIFE', fee: '16.00' });
    const plan = await grace.post<Row[]>('/api/appointments/plan', {
      partyIds: [row?.partyId],
      states: ['OH', 'TX'],
      lines: ['LIFE'],
    });
    expect(plan.map((item) => item.group)).toEqual(['WAIT', 'NO']);
    const { key } = await grace.post<{ key: string }>('/api/keys', { name: 'Policy system' });
    const report = () =>
      world.app.inject({
        method: 'POST',
        url: '/api/v1/applications',
        headers: { authorization: `Bearer ${key}` },
        payload: { npn: '81110030', state: 'OH', productLine: 'LIFE' },
      });
    expect((await report()).json()).toMatchObject({ filed: true });
    expect((await report()).json()).toMatchObject({ filed: false });
    const after = await waiting();
    expect(after.rows.map((item) => item.partyName)).not.toContain('Waits Here');
    expect(Number(before.feesHeld) - Number(after.feesHeld)).toBe(16);
  });
});

describe('my contract (FIX-41)', () => {
  it("shows a producer their own rates and terms, and nobody else's", async () => {
    const own = await sam.get<{
      level: string;
      uplines: { name: string }[];
      plans: { rates: unknown[]; bands: unknown[] }[];
      words: string[];
      signed: { id: string } | null;
    }>('/api/me/contract');
    expect(own.level).toBe('Producer');
    expect(own.uplines.map((row) => row.name)).toContain('Lakeside Agency');
    expect(own.plans.some((plan) => plan.rates.length > 0)).toBe(true);
    expect(own.words.length).toBeGreaterThan(0);
    expect(own.signed).not.toBeNull();
  });
});

describe('undoing the database change', () => {
  it('stops when accounting records would be lost', async () => {
    const { readFileSync } = await import('node:fs');
    const script = readFileSync(
      new URL('../src/db/migrations/undo/008_record_workspace.sql', import.meta.url),
      'utf8',
    );
    await expect(world.db.system((tx) => tx.query(script))).rejects.toThrow(
      'would lose accounting records',
    );
  });

  it('goes back and forward again when nothing would be lost', async () => {
    const { readFileSync } = await import('node:fs');
    const fresh = await createWorld();
    const read = (name: string): string =>
      readFileSync(new URL(`../src/db/migrations/${name}`, import.meta.url), 'utf8');
    try {
      await fresh.db.system((tx) => tx.query(read('undo/010_signing_and_names.sql')));
      await fresh.db.system((tx) => tx.query(read('undo/009_safe_approval_and_changes.sql')));
      await fresh.db.system((tx) => tx.query(read('undo/008_record_workspace.sql')));
      const licenses = (): Promise<unknown> =>
        fresh.db.system((tx) => tx.query('SELECT count(*) FROM license'));
      const before = await licenses();
      await fresh.db.system((tx) => tx.query(read('008_record_workspace.sql')));
      await fresh.db.system((tx) => tx.query(read('009_safe_approval_and_changes.sql')));
      await fresh.db.system((tx) => tx.query(read('010_signing_and_names.sql')));
      expect(await licenses()).toEqual(before);
      const [known] = await fresh.db.system((tx) =>
        tx.query<{ n: string }>('SELECT count(*) AS n FROM simulated_registry'),
      );
      expect(Number(known?.n)).toBeGreaterThan(5);
    } finally {
      await fresh.close();
    }
  }, 60_000);
});

describe('what the record pages read (UX-16, INB-3)', () => {
  it('closes a task that only needs a look, with a reason, and no other kind', async () => {
    const conflict = (await grace.get<(Task & { id: string })[]>('/api/work-items')).find(
      (item) => item.type === 'EVENT_CONFLICT',
    );
    expect(conflict).toBeDefined();
    await grace.post(`/api/work-items/${conflict?.id}/done`, { reason: 'The source fixed it' });
    const left = await grace.get<(Task & { id: string })[]>('/api/work-items');
    expect(left.some((item) => item.id === conflict?.id)).toBe(false);
    const held = left.find((item) => item.type !== 'LICENSE_LOST');
    const refused = await grace.send('POST', `/api/work-items/${held?.id}/done`, { reason: 'No' });
    expect(refused.status).toBeGreaterThanOrEqual(400);
  });

  it('gives one producer their next payment, statements and bonus standing', async () => {
    const pay = await grace.get<{ next: { amount: string }; payments: { partyId: string }[] }>(
      `/api/producers/${idOf('Maya Chen')}/pay`,
    );
    expect(pay.payments.length).toBeGreaterThan(0);
    expect(pay.payments.every((row) => row.partyId === idOf('Maya Chen'))).toBe(true);
    const refused = await sam.raw(`/api/producers/${idOf('Maya Chen')}/pay`);
    expect(refused.status).toBe(403);
  });

  it('lists policies of one product line', async () => {
    const rows = await grace.get<{ productLine: string }[]>('/api/policies?line=ANNUITY');
    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map((row) => row.productLine))).toEqual(new Set(['ANNUITY']));
  });

  it('gives portal settings saved before a page existed that page at the end', async () => {
    const { live } = await grace.get<{ live: object }>('/api/portal');
    await world.db.system((tx) =>
      tx.query(
        `INSERT INTO portal_draft (tenant_id, settings, saved_by)
         SELECT t.id, jsonb_set($1::jsonb, '{pages}', '[{"key":"home","label":"Start","visible":true}]'), 'Test'
         FROM tenant t WHERE t.slug = 'northfield'`,
        [JSON.stringify(live)],
      ),
    );
    const { draft } = await grace.get<{ draft: { pages: { key: string }[] } }>('/api/portal');
    expect(draft.pages[0]?.key).toBe('home');
    expect(draft.pages.map((page) => page.key)).toContain('details');
    await grace.send('DELETE', '/api/portal/draft');
  });
});
