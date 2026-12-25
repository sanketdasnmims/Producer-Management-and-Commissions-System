import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { namesDiffer } from '../src/modules/onboarding.js';
import {
  type Client,
  type World,
  applicant,
  certificate,
  createWorld,
  finishApplication,
  people,
} from './helpers.js';

interface Task {
  id: string;
  type: string;
  title: string;
  detail: string;
  subjectId: string;
  assignee: string | null;
}
interface Cell {
  state: string;
  productLine: string;
  cleared: boolean;
  requirements: { code: string; met: boolean; reason: string }[];
}
interface Producer {
  status: string;
  clearance: Cell[];
  timeline: { action: string; after: Record<string, unknown> | null }[];
}

let world: World;
let grace: Client;
beforeAll(async () => {
  world = await createWorld();
  grace = await world.as(people.operations);
}, 120_000);
afterAll(() => world.close());

const partyFor = async (npn: string): Promise<string> =>
  (await grace.get<{ id: string }[]>(`/api/producers?search=${npn}`))[0]!.id;
const producer = async (npn: string): Promise<Producer> =>
  grace.get<Producer>(`/api/producers/${await partyFor(npn)}`);
const tasksFor = async (npn: string): Promise<Task[]> =>
  (await grace.get<Task[]>('/api/work-items')).filter((task) => task.title.includes(npn));
const setLimit = async (key: string, value: unknown): Promise<void> => {
  const set = await grace.post<{ id: string }>('/api/change-sets', { title: `Set ${key}` });
  await grace.post(`/api/change-sets/${set.id}/changes`, { type: 'SET_PARAMETER', key, value });
  await grace.post(`/api/change-sets/${set.id}/test`);
  await grace.post(`/api/change-sets/${set.id}/release`);
};
const stepOf = (view: { steps: { key: string; state: string }[] }, key: string) =>
  view.steps.find((step) => step.key === key)?.state;

describe('proof of cover (FIX-01)', () => {
  it('never counts cover that was only typed in', async () => {
    const person = await applicant(world, { npn: '70000100' });
    const { body } = await person.cover(null);
    expect(stepOf(body, 'insurance')).toBe('WAITING');
    const [task] = await tasksFor('70000100');
    expect(task).toMatchObject({ type: 'INSURANCE_REVIEW', detail: 'No certificate was added.' });
    // Accepting it without a certificate means saying how it was checked.
    const id = await partyFor('70000100');
    expect(
      (await grace.send('POST', `/api/producers/${id}/insurance`, { accept: true })).status,
    ).toBe(422);
    await grace.post(`/api/producers/${id}/insurance`, { accept: true, reason: 'Called insurer' });
    expect(stepOf(await person.view(), 'insurance')).toBe('DONE');
  });

  it('points out where the certificate and the typed details differ', async () => {
    const person = await applicant(world, { npn: '70000101' });
    await person.cover(certificate('Other Mutual', '2,000,000'));
    const [task] = await tasksFor('70000101');
    expect(task?.detail).toContain('the certificate says Other Mutual');
    expect(task?.detail).toContain('the certificate says $2,000,000');
    const evidence = await grace.get<{ documentId: string | null; facts: { label: string }[] }>(
      `/api/work-items/${task?.id}/evidence`,
    );
    expect(evidence.documentId).not.toBeNull();
    // Turned down with a reason, the step opens again for the applicant.
    await grace.post(`/api/producers/${await partyFor('70000101')}/insurance`, {
      accept: false,
      reason: 'The limits differ.',
    });
    expect(stepOf(await person.view(), 'insurance')).toBe('TODO');
  });

  it('counts at once when a certificate says the same', async () => {
    const person = await applicant(world, { npn: '70000102' });
    expect(stepOf((await person.cover()).body, 'insurance')).toBe('DONE');
  });

  it('reads a certificate, and marks what a person must check', async () => {
    const person = await applicant(world, { npn: '70000055' });
    const reading = await person.send('/application/read-certificate', certificate('Sample Co.'));
    expect(reading.body).toMatchObject({
      read: true,
      result: { limit: { value: '1000000' }, expiresOn: { value: '2027-12-31' } },
      confirm: ['carrier'],
    });
  });

  it('keeps a photo it cannot read, for a person to check', async () => {
    const person = await applicant(world, { npn: '70000103' });
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const reading = await person.send('/application/read-certificate', {
      name: 'photo.png',
      mediaType: 'image/png',
      base64: png,
    });
    expect(reading).toMatchObject({ status: 200, body: { read: false } });
    await person.answer({
      step: 'insurance',
      carrier: 'Sample Casualty',
      limit: 1_000_000,
      expiresOn: '2027-12-31',
    });
    expect((await tasksFor('70000103'))[0]?.detail).toContain('could not be read');
  });

  it('refuses cover below the minimum', async () => {
    const person = await applicant(world, { npn: '70000044' });
    const low = await person.answer({
      step: 'insurance',
      carrier: 'X Mutual',
      limit: 500_000,
      expiresOn: '2027-12-31',
    });
    expect(low.status).toBe(422);
  });
});

describe('approval (FIX-02, FIX-07)', () => {
  it('waits for a person until the carrier turns automatic approval on', async () => {
    const view = await finishApplication(await applicant(world, { npn: '70000110' }));
    expect(view.status).toBe('REVIEW');
    const [task] = await tasksFor('70000110');
    expect(task?.detail).toContain('Automatic approval is off.');
    expect(task?.assignee).not.toBeNull();
    expect((await producer('70000110')).status).toBe('PROSPECT');
  });

  it('lets a clean application through once it is on, and records which rules allowed it', async () => {
    await setLimit('auto_approve_clean_cases', true);
    const view = await finishApplication(await applicant(world, { npn: '70000111' }));
    expect(view.status).toBe('APPROVED');
    const record = await producer('70000111');
    expect(record.status).toBe('ACTIVE');
    const approval = record.timeline.find((item) => item.action === 'ONBOARDING_APPROVED');
    expect(approval?.after?.rules).toContain('W-9 checked');
    // Nobody set an upline or a plan, so someone is asked to.
    const [setup] = await tasksFor('70000111');
    expect(setup).toMatchObject({ type: 'SETUP' });
    expect(setup?.detail).toContain('No commission plan is set for Life');
  });

  it('still needs a person when typed cover was accepted without a certificate', async () => {
    const person = await applicant(world, { npn: '70000112' });
    await person.details();
    await person.background();
    await person.taxForm();
    await person.cover(null);
    await person.answer({ step: 'consent', agreed: true });
    expect((await person.sign()).status).toBe('IN_PROGRESS');
    await person.acceptTaxForm();
    await grace.post(`/api/producers/${await partyFor('70000112')}/insurance`, {
      accept: true,
      reason: 'Called insurer',
    });
    const review = (await tasksFor('70000112')).find((task) => task.type === 'ONBOARDING_REVIEW');
    expect(review?.detail).toContain('There is no checked E&O certificate.');
    await setLimit('auto_approve_clean_cases', false);
  });

  it('puts the terms of the invitation in place', async () => {
    const choices = await grace.get<{
      uplines: { id: string; name: string }[];
      usual: Record<string, string>;
    }>('/api/term-choices');
    const upline = choices.uplines[0]!;
    const { path } = await grace.post<{ path: string }>('/api/invitations', {
      email: 'terms@example.com',
      name: 'Terms Person',
      terms: { level: 'STREET', uplineId: upline.id, plans: { LIFE: choices.usual.LIFE } },
    });
    const person = await applicant(world, {
      npn: '70000113',
      email: 'terms@example.com',
      invitation: path.split('invite=')[1]!,
    });
    // The level is shown before anyone signs (FIX-09).
    expect(await person.view()).toMatchObject({
      terms: { level: 'Producer', upline: upline.name },
    });
    await finishApplication(person);
    await grace.post(`/api/onboarding/${person.id}/approve`);
    const id = await partyFor('70000113');
    const { uplines } = await grace.get<{ uplines: { name: string }[] }>(`/api/producers/${id}`);
    expect(uplines.map((row) => row.name)).toContain(upline.name);
    expect((await tasksFor('70000113')).filter((task) => task.type === 'SETUP')).toEqual([]);
  });
});

describe('where someone may sell (FIX-03)', () => {
  const cell = (record: Producer, state: string, line: string): Cell | undefined =>
    record.clearance.find((item) => item.state === state && item.productLine === line);

  it('clears only what was applied for, however many licenses there are', async () => {
    const person = await applicant(world, { npn: '70000120' });
    await finishApplication(person);
    await grace.post(`/api/onboarding/${person.id}/approve`);
    const record = await producer('70000120');
    expect(cell(record, 'OH', 'LIFE')?.cleared).toBe(true);
    const other = cell(record, 'TX', 'LIFE');
    expect(other?.cleared).toBe(false);
    expect(other?.requirements.filter((rule) => !rule.met).map((rule) => rule.code)).toContain(
      'AUTHORITY',
    );
    expect(record.clearance.filter((item) => item.cleared)).toHaveLength(1);
  });

  it('lets a producer ask for more in one step, and operations answer', async () => {
    const sam = await world.as(people.sam);
    const ask = { state: 'OH', productLine: 'PC' };
    await sam.post('/api/me/authority', ask);
    expect((await sam.send('POST', '/api/me/authority', ask)).status).toBe(409);
    const task = (await grace.get<Task[]>('/api/work-items')).find(
      (item) => item.type === 'AUTHORITY',
    )!;
    expect(task.title).toBe('Sam Rivera asks to sell P&C in OH');
    expect(
      (await sam.send('POST', `/api/authority/${task.subjectId}`, { approve: true })).status,
    ).toBe(403);
    const refused = await grace.send('POST', `/api/authority/${task.subjectId}`, {
      approve: false,
    });
    expect(refused.status).toBe(409);
    await grace.post(`/api/authority/${task.subjectId}`, {
      approve: false,
      reason: 'Get the license first.',
    });
    await sam.post('/api/me/authority', ask);
  });
});

describe('the application (FIX-04 to FIX-09, UX-01)', () => {
  it('cannot be signed before everything else is done', async () => {
    const person = await applicant(world, { npn: '70000130' });
    const early = await person.answer({ step: 'signature', signedName: 'Too Soon' });
    expect(early.status).toBe(409);
    expect(early.body.message).toContain('Your details');
  });

  it('fills in what the license lookup knows, and says where it came from', async () => {
    const person = await applicant(world, { npn: '70000131', name: undefined as never });
    const view = await person.view();
    expect(view.name).toBe('Sample Producer 0131');
    expect(view.found).toMatchObject({ city: 'Columbus', homeState: 'OH' });
    expect(view.licenses.length).toBeGreaterThan(0);
  });

  it('sends any yes to a person, who alone sees the explanation', async () => {
    const person = await applicant(world, { npn: '70000132' });
    expect((await person.background({ key: 'money', explanation: 'No' })).status).toBe(422);
    await person.background({ key: 'money', explanation: 'A judgment in 2022, paid in full.' });
    const [task] = await tasksFor('70000132');
    expect(task).toMatchObject({ type: 'COMPLIANCE_REVIEW' });
    const alex = await world.as(people.second);
    const seen = await alex.get(`/api/applications/${person.id}`);
    expect(JSON.stringify(seen)).not.toContain('paid in full');
  });

  it('opens an application only with its own secret, and sends a new link to its own email', async () => {
    const guess = await world.app.inject({
      url: '/api/public/northfield/application',
      headers: { 'x-application-token': 'a-guess-that-is-long-enough' },
    });
    expect(guess.statusCode).toBe(404);
    const person = await applicant(world, { npn: '70000133', email: 'back@example.com' });
    const resume = async (email: string) =>
      (await person.send('/resume', { npn: '70000133', email })).body as {
        demoPath: string | null;
      };
    expect((await resume('someone.else@example.com')).demoPath).toBeNull();
    const { demoPath } = await resume('back@example.com');
    const again = await world.app.inject({
      url: '/api/public/northfield/application',
      headers: { 'x-application-token': demoPath?.split('resume=')[1] ?? '' },
    });
    expect(again.json()).toMatchObject({ id: person.id });
  });

  it('never opens on a producer who already sells here', async () => {
    const producers = await grace.get<{ npn: string; name: string }[]>('/api/producers');
    const npn = producers.find((row) => row.name === 'Sam Rivera')!.npn;
    await expect(applicant(world, { npn })).rejects.toThrow('already sells with us');
    await applicant(world, { npn: '70000134' });
    await expect(applicant(world, { npn: '70000134' })).rejects.toThrow('already open');
  });

  it('lets someone without a license look again, and finds it once it shows (UX-01)', async () => {
    const registry = (record: object) =>
      world.db.system((tx) =>
        tx.query(
          `INSERT INTO simulated_registry (tenant_id, npn, record)
           SELECT id, '70000960', $1 FROM tenant WHERE slug = 'northfield'
           ON CONFLICT (tenant_id, npn) DO UPDATE SET record = EXCLUDED.record`,
          [JSON.stringify({ name: 'Nina New', regulatoryActions: [], contact: null, ...record })],
        ),
      );
    await registry({ licenses: [] });
    const person = await applicant(world, { npn: '70000960', name: 'Nina New' });
    expect((await person.view()).licenses).toEqual([]);
    const nothing = await person.send('/application/look-again', {});
    expect(nothing).toMatchObject({ status: 200, body: { licenses: [] } });
    await registry({
      licenses: [
        {
          state: 'OH',
          number: 'OH-1',
          lineOfAuthority: 'LIFE',
          status: 'ACTIVE',
          effectiveFrom: '2026-12-20',
          expiresOn: '2028-12-31',
        },
      ],
    });
    const found = await person.send('/application/look-again', {});
    expect(found.body).toMatchObject({ licenses: [{ state: 'OH' }] });
  });

  it('asks a business for its principal, who can then invite and follow producers', async () => {
    await expect(applicant(world, { npn: '70000135', kind: 'BUSINESS' })).rejects.toThrow(
      'principal',
    );
    const agency = await world.as(people.agency);
    await agency.post('/api/me/invitations', { email: 'junior@example.com', name: 'Junior' });
    const [row] = await agency.get<Record<string, unknown>[]>('/api/me/invitations');
    expect(row).toMatchObject({ email: 'junior@example.com', state: 'WAITING' });
    const sam = await world.as(people.sam);
    const refused = await sam.send('POST', '/api/me/invitations', { email: 'x@example.com' });
    expect(refused.status).toBe(403);
  });

  it('leads from approval straight to a sign-in', async () => {
    const person = await applicant(world, { npn: '70000135', email: 'signin@example.com' });
    const early = await person.send('/application/sign-in', { password: 'long enough password' });
    expect(early.status).toBe(409);
    await finishApplication(person);
    await grace.post(`/api/onboarding/${person.id}/approve`);
    expect((await person.view()).outcome).toEqual([
      { state: 'OH', text: 'You can sell. We file your appointment with your first sale.' },
    ]);
    expect((await person.send('/application/sign-in', { password: 'short' })).status).toBe(422);
    const made = await person.send('/application/sign-in', { password: 'long enough password' });
    expect(made).toMatchObject({ status: 200, body: { email: 'signin@example.com' } });
    const twice = await person.send('/application/sign-in', { password: 'long enough password' });
    expect(twice.status).toBe(409);
  });
});

describe('sending an application back (FIX-39)', () => {
  it('asks for one section again, keeps the rest, and goes back to the reviewer', async () => {
    const person = await applicant(world, { npn: '70000140' });
    const send = (corrections: object[]) =>
      grace.send('POST', `/api/applications/${person.id}/return`, { corrections });
    const tax = { step: 'tax', note: 'The form is not signed.' };
    expect((await send([tax])).status).toBe(409);
    await finishApplication(person);
    expect((await send([{ step: 'checks', note: 'Not theirs to fix' }])).status).toBe(422);
    expect((await send([tax])).status).toBe(200);
    const view = await person.view();
    expect(view).toMatchObject({
      nextAction: 'Needs a correction: W-9 tax form',
      corrections: [tax],
    });
    expect(
      view.steps.filter(
        (step: { state: string; optional: boolean }) => step.state === 'TODO' && !step.optional,
      ),
    ).toHaveLength(1);
    // Everything else stays closed, because it was signed for.
    expect((await person.details()).status).toBe(409);
    await person.taxForm();
    await person.acceptTaxForm();
    await person.answer({
      step: 'payment',
      bankName: 'Sample Bank',
      holder: 'Test',
      accountType: 'CHECKING',
      routing: '021000021',
      account: '000123456789',
    });
    expect(await person.view()).toMatchObject({ status: 'REVIEW', corrections: [] });
    const record = await producer('70000140');
    expect(record.timeline.map((item) => item.action)).toContain('APPLICATION_RETURNED');
  });

  it('asks for a new signature when what was signed for changes', async () => {
    const person = await applicant(world, { npn: '70000141' });
    await finishApplication(person);
    await grace.post(`/api/applications/${person.id}/return`, {
      corrections: [{ step: 'details', note: 'Use your legal name.' }],
    });
    await person.details('Legal Name 70000141');
    expect(stepOf(await person.view(), 'signature')).toBe('TODO');
    // The new name is the one to sign in now.
    expect((await person.answer({ step: 'signature', signedName: 'Test 70000141' })).status).toBe(
      422,
    );
    expect((await person.sign('Legal Name 70000141')).status).toBe('REVIEW');
    // The contract signed first no longer counts.
    const files = await grace.get<{ kind: string; status: string }[]>(
      `/api/documents?partyId=${await partyFor('70000141')}`,
    );
    expect(
      files
        .filter((file) => file.kind === 'SIGNED_CONTRACT')
        .map((file) => file.status)
        .sort(),
    ).toEqual(['ACCEPTED', 'REPLACED']);
  });
});

describe('the name on an invitation (FIX-47)', () => {
  const invited = async (email: string, name: string, npn: string) => {
    const { path } = await grace.post<{ path: string }>('/api/invitations', { email, name });
    const invitation = path.split('invite=')[1]!;
    return { invitation, person: await applicant(world, { npn, email, invitation }) };
  };

  it('accepts short names, middle names and any order as the same person', () => {
    expect(namesDiffer('Jon Smith', 'SMITH, JONATHAN PAUL')).toBe(false);
    expect(namesDiffer('Mary Smith', 'John Smith')).toBe(true);
    expect(namesDiffer('', 'John Smith')).toBe(false);
  });

  it('tells the applicant and operations when the license record is someone else', async () => {
    const { person } = await invited('mismatch@example.com', 'Ada Wong', '70000150');
    expect(await person.view()).toMatchObject({
      nameProblem: { invited: 'Ada Wong', found: 'Sample Producer 0150' },
    });
    await person.answer({ step: 'name', mine: true });
    expect((await person.view()).nameProblem).toBeNull();
    const seen = await grace.get<{
      nameProblem: object;
      nameConfirmed: boolean;
      needsPerson: string[];
    }>(`/api/applications/${person.id}`);
    expect(seen.nameProblem).not.toBeNull();
    expect(seen.nameConfirmed).toBe(true);
    expect(seen.needsPerson.join(' ')).toContain('invited as Ada Wong');
  });

  it('lets someone with the wrong number start again with the same invitation', async () => {
    const { invitation, person } = await invited('wrong@example.com', 'Ada Wong', '70000151');
    expect((await person.send('/application/wrong-number', {})).status).toBe(200);
    const again = await applicant(world, {
      npn: '70000152',
      email: 'wrong@example.com',
      invitation,
    });
    expect(again.id).not.toBe(person.id);
  });
});

describe('ways to sign (FIX-20)', () => {
  it('keeps a drawn signature and the initials with the contract', async () => {
    const person = await applicant(world, { npn: '70000160' });
    await person.details();
    await person.background();
    await person.taxForm();
    await person.cover();
    await person.answer({ step: 'consent', agreed: true });
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    await person.answer({
      step: 'signature',
      signedName: 'Test 70000160',
      initials: 'T',
      picture: { kind: 'DRAWN', mediaType: 'image/png', base64: png },
    });
    const files = await grace.get<{ id: string; kind: string }[]>(
      `/api/documents?partyId=${await partyFor('70000160')}`,
    );
    expect(files.map((file) => file.kind)).toContain('SIGNATURE');
    const contract = files.find((file) => file.kind === 'SIGNED_CONTRACT');
    const { text } = await grace.raw(`/api/documents/${contract?.id}/file`);
    expect(text).toContain('by drawing');
    expect(text).toContain('Initials beside the line above: T');
  });
});

describe('findings (ONB-12, BGC-4)', () => {
  it('stops for a person, and only someone with the right decides', async () => {
    const person = await applicant(world, { npn: '70000017' });
    const view = await finishApplication(person);
    expect(view.status).toBe('IN_PROGRESS');
    expect(JSON.stringify(view)).not.toMatch(/felony/i);
    const id = await partyFor('70000017');
    const decision = { kind: 'BACKGROUND', clear: true, reason: 'Older than ten years' };
    const sam = await world.as(people.sam);
    expect((await sam.send('POST', `/api/producers/${id}/checks`, decision)).status).toBe(403);
    // Alex works in operations too, but was not given access to sensitive records (ONB-17).
    const alex = await world.as(people.second);
    expect((await alex.send('POST', `/api/producers/${id}/checks`, decision)).status).toBe(403);
    await grace.post(`/api/producers/${id}/checks`, decision);
    await grace.post(`/api/onboarding/${person.id}/approve`);
    expect((await producer('70000017')).status).toBe('ACTIVE');
  });

  it('cannot turn someone down before the first notice and the days they have to answer', async () => {
    const person = await applicant(world, { npn: '70000028' });
    expect(stepOf(await finishApplication(person), 'checks')).toBe('WAITING');
    const id = await partyFor('70000028');
    const refuse = { kind: 'BACKGROUND', clear: false, reason: 'Open regulatory matter' };
    const send = () => grace.send('POST', `/api/producers/${id}/checks`, refuse);
    expect((await send()).status).toBe(409);
    await grace.post(`/api/producers/${id}/first-notice`, { kind: 'BACKGROUND' });
    const early = await send();
    expect(early.status).toBe(409);
    expect((early.body as { message: string }).message).toContain('They have until');
    const [task] = await tasksFor('70000028');
    expect(await grace.get(`/api/work-items/${task?.id}/evidence`)).toMatchObject({
      noticeOn: '2026-12-24',
      refuseFrom: '2026-12-31',
    });
    // The days pass.
    await world.db.system((tx) =>
      tx.query("UPDATE credential_check SET notice_on = '2026-12-01' WHERE party_id = $1", [id]),
    );
    expect((await send()).status).toBe(200);
    const open = await grace.get<{ npn: string }[]>('/api/onboarding');
    expect(open.map((item) => item.npn)).not.toContain('70000028');
  });

  it("does not accept a producer's own word for training (TRN-7)", async () => {
    const person = await applicant(world, { npn: '70000033', lines: ['ANNUITY'] });
    await person.answer({
      step: 'training',
      course: 'Annuity best interest',
      provider: 'Self',
      completedOn: '2026-10-01',
    });
    expect(stepOf(await finishApplication(person), 'training')).toBe('WAITING');
    const id = await partyFor('70000033');
    await grace.post(`/api/producers/${id}/training/verify`);
    expect(stepOf(await person.view(), 'training')).toBe('DONE');
  });
});
