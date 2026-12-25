import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type Client,
  type World,
  applicant,
  base64,
  certificate,
  createWorld,
  people,
} from './helpers.js';

let world: World;
let grace: Client;
let alex: Client;
let sam: Client;
let samId: string;
beforeAll(async () => {
  world = await createWorld();
  grace = await world.as(people.operations);
  alex = await world.as(people.second);
  sam = await world.as(people.sam);
  samId = (await sam.get<{ id: string }>('/api/me/profile')).id;
});
afterAll(() => world.close());
const system = <T extends object>(sql: string, params: unknown[] = []) =>
  world.db.system((tx) => tx.query<T>(sql, params));

describe('the rest of a producer record (FIX-21, FIX-43)', () => {
  it('keeps the SSN sealed and out of every answer and the history', async () => {
    const who = (await grace.get<{ seesSensitive: boolean }>('/api/session')).seesSensitive
      ? grace
      : alex;
    await who.put(`/api/producers/${samId}/identity`, {
      taxId: '123-45-6789',
      birthDate: '1985-04-02',
    });
    const record = await who.get<Record<string, unknown>>(`/api/producers/${samId}`);
    expect(record).toMatchObject({ taxIdEnding: '6789', birthDate: '1985-04-02' });
    expect(JSON.stringify(record)).not.toMatch(/123-?45-?6789/);
    const [row] = await system<{ tax_id: Buffer }>('SELECT tax_id FROM party WHERE id = $1', [
      samId,
    ]);
    expect(row?.tax_id.toString('latin1')).not.toContain('123456789');
    const history = await system<{ all: string }>(
      "SELECT coalesce(string_agg(row_to_json(a)::text, ' '), '') AS all FROM audit_event a WHERE action = 'IDENTITY_CHANGED'",
    );
    expect(history[0]?.all).toContain('6789');
    expect(history[0]?.all).not.toMatch(/123456789|1985/);
    // The producer cannot change it, and a child cannot be a producer.
    expect((await sam.send('PUT', `/api/producers/${samId}/identity`, {})).status).toBe(403);
    expect(
      (await who.send('PUT', `/api/producers/${samId}/identity`, { birthDate: '2015-01-01' }))
        .status,
    ).toBe(422);
  });

  it('holds more contacts, and nobody removes another producer’s', async () => {
    await sam.post('/api/me/contacts', { kind: 'PHONE', label: 'Office', value: '555 010 0199' });
    const { contacts } = await sam.get<{ contacts: { id: string; value: string }[] }>(
      '/api/me/profile',
    );
    expect(contacts).toMatchObject([{ value: '555 010 0199' }]);
    const john = await world.as(people.john);
    expect((await john.send('DELETE', `/api/me/contacts/${contacts[0]?.id}`)).status).toBe(404);
    const wrong = await sam.send('POST', '/api/me/contacts', {
      kind: 'EMAIL',
      label: 'Home',
      value: 'nope',
    });
    expect(wrong.status).toBe(422);
  });

  it('sends a new address to the registry, and waits when it is down', async () => {
    const body = {
      email: 'sam.rivera@example.com',
      addressLine: '9 New Street',
      city: 'Columbus',
      homeState: 'OH',
      postalCode: '43004',
      tellRegistry: true,
    };
    await grace.put('/api/services/registry/pretend', { how: 'DOWN' });
    expect(await sam.put('/api/me/contact', body)).toEqual({ sent: false });
    await grace.put('/api/services/registry/pretend', { how: null });
    expect((await grace.post<{ said: string }>('/api/services/registry/retry')).said).toMatch(
      /1 contact change sent|looked up/,
    );
    const [row] = await system<{ status: string; contact: object }>(
      'SELECT status, contact FROM registry_update WHERE party_id = $1',
      [samId],
    );
    expect(row).toMatchObject({ status: 'SENT', contact: { addressLine: '9 New Street' } });
  });
});

describe('the rest of a policy record (FIX-22)', () => {
  it('changes who serves it and how premium is paid, and no commission', async () => {
    const [policy] = await grace.get<{ id: string }[]>('/api/policies');
    const lines = () => grace.get<object[]>(`/api/lines?policyId=${policy?.id}`);
    const before = await lines();
    await grace.put(`/api/policies/${policy?.id}/details`, {
      servicingId: samId,
      premiumMode: 'QUARTERLY',
      paidBy: 'BANK_DRAFT',
    });
    expect(await grace.get(`/api/policies/${policy?.id}`)).toMatchObject({
      servicingAgent: 'Sam Rivera',
      premiumMode: 'QUARTERLY',
      paidBy: 'BANK_DRAFT',
    });
    expect(await lines()).toEqual(before);
  });
});

describe('education by type (FIX-18)', () => {
  it('never lets general hours stand in for ethics', async () => {
    const [license] = await system<{ state: string; ends: string }>(
      "SELECT state, max(expires_on)::text AS ends FROM license WHERE party_id = $1 AND status = 'ACTIVE' GROUP BY state ORDER BY state LIMIT 1",
      [samId],
    );
    await system(
      `INSERT INTO state_rule (tenant_id, state, appointment_rule, filing_days, education_hours, education_months, education_kinds)
       SELECT tenant_id, $2, 'BEFORE_SALE', 15, 10, 60, '{"ETHICS": 3}' FROM party WHERE id = $1
       ON CONFLICT (tenant_id, state) DO UPDATE SET education_hours = 10, education_months = 60, education_kinds = '{"ETHICS": 3}'`,
      [samId, license?.state],
    );
    await system('DELETE FROM education_credit WHERE party_id = $1', [samId]);
    const add = (kind: string, hours: number) =>
      grace.post(`/api/producers/${samId}/education`, {
        state: license?.state,
        course: `${kind} course`,
        provider: 'Sample',
        hours,
        kind,
        completedOn: '2026-12-01',
      });
    const status = async () =>
      (
        await sam.get<{
          education: { state: string; short: number; done: number; kinds: { short: number }[] }[];
        }>('/api/me/profile')
      ).education.find((row) => row.state === license?.state);
    await add('GENERAL', 12);
    expect(await status()).toMatchObject({ done: 12, short: 3, kinds: [{ short: 3 }] });
    await add('ETHICS', 3);
    expect(await status()).toMatchObject({ short: 0, kinds: [{ short: 0 }] });
  });

  it('shows a course only where it fits, with a safe link', async () => {
    const course = {
      name: 'Ethics by phone',
      kind: 'ETHICS',
      provider: 'Sample School',
      hours: 3,
      states: [],
      lines: [],
      link: 'https://example.com/ethics',
      effectiveFrom: '2026-01-01',
      effectiveTo: null,
    };
    await grace.post('/api/courses', course);
    await grace.post('/api/courses', { ...course, name: 'Elsewhere', states: ['HI'] });
    await grace.post('/api/courses', { ...course, name: 'Next year', effectiveFrom: '2027-06-01' });
    const names = (await sam.get<{ name: string }[]>('/api/me/courses')).map((row) => row.name);
    expect(names).toContain('Ethics by phone');
    expect(names).not.toContain('Elsewhere');
    expect(names).not.toContain('Next year');
    const unsafe = await grace.send('POST', '/api/courses', {
      ...course,
      name: 'Unsafe',
      link: 'javascript:alert(1)',
    });
    expect(unsafe.status).toBe(422);
  });
});

describe('onboarding stages (FIX-19)', () => {
  const ready = async (npn: string) => {
    const person = await applicant(world, { npn });
    await person.details();
    await person.background();
    await person.answer({ step: 'consent', agreed: true });
    await person.cover(certificate());
    const [found] = (
      await grace.get<{ id: string; npn: string; partyId: string }[]>('/api/onboarding')
    ).filter((item) => item.npn === npn);
    return { person, id: found?.id ?? '', partyId: found?.partyId ?? '' };
  };

  it('approves with conditions, and stops selling only once one is late', async () => {
    const { person, id, partyId } = await ready('70000606');
    await person.taxForm();
    await person.sign();
    const approve = (body: object) => grace.send('POST', `/api/onboarding/${id}/approve`, body);
    expect((await approve({})).status).toBe(409);
    // Nobody has accepted the W-9, so the approver has to say why they go ahead (FIX-49).
    const both = ['training', 'tax'].map((step) => ({ step, dueOn: '2027-01-15' }));
    expect((await approve({ conditions: both })).status).toBe(422);
    await person.acceptTaxForm();
    expect(
      (await approve({ conditions: [{ step: 'training', dueOn: '2026-01-01' }] })).status,
    ).toBe(422);
    expect(
      (await approve({ conditions: [{ step: 'training', dueOn: '2027-01-15' }] })).status,
    ).toBe(200);
    const blocked = async () =>
      (
        await grace.get<{
          clearance: { requirements: { code: string; met: boolean; reason: string }[] }[];
        }>(`/api/producers/${partyId}`)
      ).clearance.some((cell) =>
        cell.requirements.some((rule) => rule.code === 'CONTRACT' && !rule.met),
      );
    expect(await blocked()).toBe(false);
    await system("UPDATE approval_condition SET due_on = '2026-12-20' WHERE party_id = $1", [
      partyId,
    ]);
    await grace.post('/api/daily');
    expect(await blocked()).toBe(true);
    const tasks = async () =>
      (await grace.get<{ title: string }[]>('/api/work-items')).filter((item) =>
        item.title.startsWith('Still open after approval'),
      ).length;
    expect(await tasks()).toBe(1);
    const { training } = await grace.get<{ training: { course: string }[] }>(
      `/api/producers/${partyId}`,
    );
    expect(training).toEqual([]);
    await grace.post(`/api/producers/${partyId}/training`, {
      course: 'Anti-money laundering',
      provider: 'Sample',
      completedOn: '2026-12-01',
    });
    await grace.post('/api/daily');
    expect(await blocked()).toBe(false);
    expect(await tasks()).toBe(0);
  });

  it('will not approve without a background check or a signature, whatever the conditions', async () => {
    const { id } = await ready('70000602');
    const answer = await grace.send('POST', `/api/onboarding/${id}/approve`, {
      conditions: [
        { step: 'tax', dueOn: '2027-01-15' },
        { step: 'signature', dueOn: '2027-01-15' },
      ],
      reason: 'In a hurry this week',
    });
    expect(answer.status).toBe(409);
  });

  it('files an appointment before the approval where the state wants it', async () => {
    await system(
      `INSERT INTO state_rule (tenant_id, state, appointment_rule, filing_days)
       SELECT DISTINCT tenant_id, 'OH', 'BEFORE_SALE', 15 FROM party WHERE id = $1
       ON CONFLICT (tenant_id, state) DO UPDATE SET appointment_rule = 'BEFORE_SALE'`,
      [samId],
    );
    const { id } = await ready('70000603');
    const filed = await grace.post<{ state: string; filed: boolean }[]>(
      `/api/onboarding/${id}/pre-appoint`,
    );
    expect(filed).toMatchObject([{ state: 'OH', filed: true }]);
    const { stages } = await grace.get<{ stages: { key: string; state: string }[] }>(
      `/api/applications/${id}`,
    );
    expect(stages.find((stage) => stage.key === 'filed')?.state).toBe('DONE');
  });
});

describe('producers who no longer sell (FIX-29) and file formats (FIX-30)', () => {
  it('lists only people with appointments and no recent sale', async () => {
    await system(
      "UPDATE policy SET sale_date = '2024-01-01' WHERE id IN (SELECT policy_id FROM policy_seller WHERE party_id = $1)",
      [samId],
    );
    const rows =
      await grace.get<{ partyId: string; appointments: { id: string }[] }[]>(
        '/api/inactive?months=12',
      );
    const mine = rows.find((row) => row.partyId === samId);
    expect(mine?.appointments.length).toBeGreaterThan(0);
    const ended = await grace.post<{ ok: boolean }[]>('/api/filings/bulk', {
      action: 'END',
      appointmentIds: mine?.appointments.map((item) => item.id),
      reason: 'No sale in 12 months',
      preview: false,
    });
    expect(ended.every((row) => row.ok)).toBe(true);
    const after = await grace.get<{ partyId: string }[]>('/api/inactive?months=12');
    expect(after.some((row) => row.partyId === samId)).toBe(false);
  });

  it('reads a plugged-in format through the same checks, and says what the others need', async () => {
    const send = (format: string, text: string) =>
      grace.send('POST', '/api/import/events', {
        name: 'f.txt',
        mediaType: 'text/plain',
        base64: base64(text),
        format,
        save: false,
      });
    const good = await send(
      'SAMPLE',
      'EVT|event_id=X-1|policy_number=NOPE|kind=COLLECTED|date=2026-12-01|amount=10.00',
    );
    expect(good.body).toMatchObject({ good: 1, rows: [{ result: /unmatched events/ }] });
    const locked = await send('AL3', 'anything');
    expect(locked).toMatchObject({ status: 422, body: { message: /ACORD license/ } });
  });
});
