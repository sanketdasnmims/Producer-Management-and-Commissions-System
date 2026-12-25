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

beforeAll(async () => {
  world = await createWorld();
  [grace, alex] = await Promise.all([world.as(people.operations), world.as(people.second)]);
}, 120_000);
afterAll(() => world.close());

interface Task {
  id: string;
  type: string;
  title: string;
  detail: string;
  subjectId: string;
  assignee: string | null;
  restricted: boolean;
}
interface Case {
  status: string;
  partyId: string;
  signature: { signed: string; legal: string } | null;
  steps: { key: string; state: string }[];
}
const caseOf = (id: string) => grace.get<Case>(`/api/applications/${id}`);
const task = async (type: string, text: string): Promise<Task | undefined> =>
  (await grace.get<Task[]>('/api/work-items')).find(
    (item) => item.type === type && item.title.includes(text),
  );
/** Everything but the signature and the review of the W-9. */
const filled = async (start: Parameters<typeof applicant>[1]) => {
  const person = await applicant(world, start);
  await person.details();
  await person.background();
  await person.taxForm();
  await person.cover();
  await person.answer({ step: 'consent', agreed: true });
  return person;
};
const stateOf = (view: Pick<Case, 'steps'>, key: string) =>
  view.steps.find((step) => step.key === key)?.state;

describe('the name on the signature (FIX-48)', () => {
  it('refuses another name without a reason, and says which name to use', async () => {
    const person = await filled({ npn: '70000401', name: 'Ana Maria Lopez' });
    const refused = await person.answer({ step: 'signature', signedName: 'Someone Else' });
    expect(refused.status).toBe(422);
    expect(refused.body.message).toContain('Sign as Ana Maria Lopez');
    expect(stateOf(await person.view(), 'signature')).toBe('TODO');
    const wrong = { step: 'signature', signedName: 'Ana Lopez', initials: 'XX' };
    expect((await person.answer(wrong)).body.message).toContain('initials do not fit');
    expect((await person.answer({ ...wrong, initials: 'AL' })).status).toBe(200);
    expect(stateOf(await person.view(), 'signature')).toBe('DONE');
  });

  it('gives a changed name to a person, and approves nothing until they decide', async () => {
    const person = await filled({ npn: '70000402', name: 'Ana Lopez' });
    await person.answer({
      step: 'signature',
      signedName: 'Ana Weber',
      initials: 'AW',
      nameReason: 'I married in June.',
    });
    await person.acceptTaxForm();
    const waiting = await caseOf(person.id);
    expect(waiting.signature).toMatchObject({ signed: 'Ana Weber', legal: 'Ana Lopez' });
    expect(stateOf(waiting, 'signature')).toBe('WAITING');
    expect((await grace.send('POST', `/api/onboarding/${person.id}/approve`, {})).status).toBe(409);
    const review = await task('SIGNATURE_REVIEW', 'Ana Lopez');
    expect(review?.detail).toContain('Signed as Ana Weber');
    expect(review?.detail).toContain('I married in June.');
    const decide = (body: object) =>
      grace.send('POST', `/api/onboarding/${person.id}/signature`, body);
    expect((await decide({ accept: true, reason: '' })).status).toBe(422);
    expect((await decide({ accept: true, reason: 'Saw the certificate' })).status).toBe(200);
    expect((await caseOf(person.id)).status).toBe('REVIEW');
    expect(await task('SIGNATURE_REVIEW', 'Ana Lopez')).toBeUndefined();
    expect((await decide({ accept: true, reason: 'Once more' })).status).toBe(409);
  });

  it('lets a person ask for the signature again, and keeps every other answer', async () => {
    const person = await filled({ npn: '70000403', name: 'Ben Okoro' });
    await person.answer({
      step: 'signature',
      signedName: 'Carl Okoro',
      nameReason: 'My brother signed for me.',
    });
    await grace.post(`/api/onboarding/${person.id}/signature`, {
      accept: false,
      reason: 'You must sign it yourself.',
    });
    const view = await person.view();
    expect(view.corrections).toEqual([{ step: 'signature', note: 'You must sign it yourself.' }]);
    await person.acceptTaxForm();
    expect((await person.sign('Ben Okoro')).status).toBe('REVIEW');
  });

  it('asks an agency’s principal to sign, not the agency', async () => {
    const start = {
      npn: '70000404',
      name: 'Harbor Test Agency',
      kind: 'BUSINESS',
      principal: { name: 'Rosa Diaz', npn: '70000405' },
    } as const;
    const person = await applicant(world, start);
    await person.answer({
      step: 'details',
      name: 'Harbor Test Agency',
      email: 'test@example.com',
      phone: '555 010 0100',
      addressLine: '1 Sample Street',
      city: 'Columbus',
      homeState: 'OH',
      postalCode: '43004',
      contactBy: 'EMAIL',
      taxId: '12-3456789',
    });
    await person.background();
    await person.taxForm();
    await person.cover();
    await person.answer({ step: 'consent', agreed: true });
    const signed = (signedName: string) => person.answer({ step: 'signature', signedName });
    expect((await signed('Harbor Test Agency')).status).toBe(422);
    expect((await signed('Rosa Diaz')).status).toBe(200);
  });
});

describe('the W-9 before approval (FIX-49)', () => {
  it('stays in review until a person accepts it', async () => {
    const person = await filled({ npn: '70000410' });
    await person.sign();
    const before = await caseOf(person.id);
    expect(stateOf(before, 'tax')).toBe('WAITING');
    expect(before.status).toBe('IN_PROGRESS');
    expect((await grace.send('POST', `/api/onboarding/${person.id}/approve`, {})).status).toBe(409);
    await person.acceptTaxForm();
    const after = await caseOf(person.id);
    expect(stateOf(after, 'tax')).toBe('DONE');
    expect(after.status).toBe('REVIEW');
  });

  it('lets the approver go ahead only with a reason, kept in History', async () => {
    const person = await filled({ npn: '70000411' });
    await person.sign();
    const approve = (reason?: string) =>
      grace.send('POST', `/api/onboarding/${person.id}/approve`, {
        conditions: [{ step: 'tax', dueOn: '2027-01-31' }],
        ...(reason ? { reason } : {}),
      });
    expect((await approve()).status).toBe(422);
    expect((await approve('Needed for the open enrollment')).status).toBe(200);
    const { partyId } = await caseOf(person.id);
    const { timeline } = await grace.get<{ timeline: { summary: string }[] }>(
      `/api/producers/${partyId}`,
    );
    expect(timeline.map((item) => item.summary)).toContain(
      'Approved before the W-9 was accepted: Needed for the open enrollment',
    );
  });
});

describe('restricted tasks (FIX-50)', () => {
  it('goes only to people who may open the file, and only they can be chosen or decide', async () => {
    // Enough of them that sharing the work evenly would have reached Alex.
    for (const npn of ['70000420', '70000421', '70000422'])
      await finishApplication(await applicant(world, { npn }));
    const person = await filled({ npn: '70000423' });
    const review = await task('DOCUMENT', 'W-9: Test 70000423');
    expect(review).toMatchObject({ restricted: true });
    const colleagues =
      await grace.get<{ id: string; name: string; seesSensitive: boolean }[]>('/api/colleagues');
    const allowed = colleagues.filter((item) => item.seesSensitive).map((item) => item.name);
    const all = await grace.get<Task[]>('/api/work-items');
    for (const item of all.filter((row) => row.restricted))
      expect(allowed).toContain(item.assignee);
    const other = colleagues.find((item) => !item.seesSensitive);
    const give = await grace.send('POST', `/api/work-items/${review?.id}/assign`, {
      userId: other?.id,
    });
    expect(give.status).toBe(409);
    // The server refuses too, not only the button.
    const accept = await alex.send('POST', `/api/documents/${review?.subjectId}/review`, {
      accept: true,
    });
    expect(accept.status).toBe(403);
    expect(stateOf(await person.view(), 'tax')).toBe('WAITING');
    const seen = (await alex.get<Task[]>('/api/work-items')).find((item) => item.id === review?.id);
    expect(seen?.detail).toContain('Restricted');
  });
});
