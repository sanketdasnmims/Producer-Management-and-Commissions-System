import { generateKeyPairSync } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../src/modules/identity.js';
import { checkToken } from '../src/modules/single-sign-on.js';
import { signToken, webIdentity } from '../src/ports/identity.js';
import { type Client, type World, applicant, createWorld, people } from './helpers.js';

let world: World;
let grace: Client;
beforeAll(async () => {
  world = await createWorld();
  grace = await world.as(people.operations);
});
afterAll(() => world.close());

type Jar = Record<string, string>;
const visit = async (url: string, jar: Jar) => {
  const response = await world.app.inject({
    url,
    headers: { host: 'localhost' },
    cookies: jar,
  });
  for (const cookie of response.cookies) jar[cookie.name] = cookie.value;
  return { status: response.statusCode, to: response.headers.location ?? '', text: response.body };
};
/** Goes through the whole journey as the browser does, choosing one person at the provider. */
const journey = async (email: string, app: string, jar: Jar = {}, start?: string) => {
  const away = await visit(start ?? `/api/session/sso/start?carrier=northfield&app=${app}`, jar);
  const page = await visit(away.to, jar);
  const links = [...page.text.matchAll(/href="([^"]+)"/g)].map((match) =>
    (match[1] ?? '').replaceAll('&#38;', '&'),
  );
  const chosen = links.find((link) => link.includes(encodeURIComponent(email)));
  const back = await visit(chosen ?? '', jar);
  return { jar, back: back.to, done: await visit(back.to, jar) };
};

describe('single sign-on (UX-12)', () => {
  it('signs a person in with their work account, into the app they chose', async () => {
    const { jar, done } = await journey(people.operations, 'operations');
    expect(done.text).toContain('url=/operations/');
    const session = await world.app.inject({ url: '/api/session', cookies: jar });
    expect(session.json()).toMatchObject({ name: 'Grace Kim', role: 'OPERATIONS' });
    // The same sign-in opens the portal, so nobody signs in twice.
    const portal = await world.app.inject({
      url: '/api/session',
      cookies: jar,
      headers: { 'x-app': 'portal' },
    });
    expect(portal.statusCode).toBe(200);
  });

  it('offers a producer who chose Operations a way to the portal', async () => {
    const { done } = await journey(people.sam, 'operations');
    expect(done.text).toContain('Open the producer portal');
  });

  it('refuses someone with no account, a used answer and an answer to another request', async () => {
    const stranger = await journey('someone.else@example.com', 'portal');
    expect(stranger.done.status).toBe(401);
    expect(stranger.done.text).toContain('no account here');
    const first = await journey(people.sam, 'portal');
    expect((await visit(first.back, first.jar)).status).toBe(401);
    const other: Jar = {};
    await visit('/api/session/sso/start?carrier=northfield&app=portal', other);
    expect((await visit(first.back, other)).status).toBe(401);
  });

  it('asks the carrier’s own people for their work account, only after a right password', async () => {
    const hashed = await hashPassword('a long test sentence');
    await world.db.system((tx) =>
      tx.query('UPDATE app_user SET password_hash = $1 WHERE email = ANY($2)', [
        hashed,
        [people.operations, people.sam],
      ]),
    );
    const attempt = async (email: string, password: string) =>
      (
        await world.app.inject({
          method: 'POST',
          url: '/api/session',
          payload: { email, password },
        })
      ).json() as { next?: string };
    expect((await attempt(people.operations, 'wrong')).next).toBeUndefined();
    expect((await attempt(people.operations, 'a long test sentence')).next).toBe('SSO');
    expect((await attempt(people.sam, 'a long test sentence')).next).toBe('SET_UP');
  });

  it('needs a test with your own account before a changed connection is switched on', async () => {
    const settings = {
      label: 'Northfield work account',
      issuer: 'https://identity.demo.example',
      clientId: 'northfield-demo',
      clientSecret: 'another secret',
      requiredForOperations: true,
    };
    await grace.put('/api/single-sign-on', settings);
    const read = await grace.get<{ settings: Record<string, unknown> }>('/api/single-sign-on');
    expect(read.settings).toMatchObject({ isOn: false, testedAt: null });
    expect(JSON.stringify(read)).not.toContain('secret"');
    expect((await grace.send('PUT', '/api/single-sign-on/on', { on: true })).status).toBe(409);
    const demo = await world.app.inject({
      method: 'POST',
      url: '/api/session/demo',
      payload: { email: people.operations },
    });
    const jar = Object.fromEntries(demo.cookies.map(({ name, value }) => [name, value]));
    const wrong = await journey(people.second, '', { ...jar }, '/api/session/sso/test');
    expect(wrong.done.status).toBe(401);
    const right = await journey(people.operations, '', { ...jar }, '/api/session/sso/test');
    expect(right.done.text).toContain('It works');
    await grace.put('/api/single-sign-on/on', { on: true });
    // A secret never goes to an address it was not given for.
    const moved = await grace.send('PUT', '/api/single-sign-on', {
      ...settings,
      issuer: 'https://elsewhere.example',
      clientSecret: '',
    });
    expect(moved.status).toBe(422);
    const alex = await world.as(people.second);
    expect((await alex.send('PUT', '/api/single-sign-on/on', { on: false })).status).toBe(403);
  });

  it('checks who signed a token, who it is for, and what it answers', () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const keys = [{ ...publicKey.export({ format: 'jwk' }), kid: 'demo' }];
    const expected = { issuer: 'https://id.example', clientId: 'us', nonce: 'n' };
    const claims = {
      iss: 'https://id.example',
      aud: 'us',
      sub: '1',
      email: 'a@example.com',
      nonce: 'n',
      exp: Math.floor(Date.now() / 1000) + 60,
    };
    const check =
      (changed: object, key = privateKey) =>
      () =>
        checkToken(signToken({ ...claims, ...changed }, key), keys, expected);
    expect(check({})().email).toBe('a@example.com');
    expect(check({}, other.privateKey)).toThrow('not signed');
    expect(check({ iss: 'https://evil.example' })).toThrow('someone else');
    expect(check({ aud: 'them' })).toThrow('for someone else');
    expect(check({ nonce: 'x' })).toThrow('another request');
    expect(check({ exp: 1 })).toThrow('ended');
    expect(check({ email_verified: false })).toThrow('not verified');
    const [, body, signature] = signToken(claims, privateKey).split('.');
    const none = Buffer.from('{"alg":"none"}').toString('base64url');
    expect(() => checkToken(`${none}.${body}.${signature}`, keys, expected)).toThrow('unknown');
  });

  it('never calls an address inside our own network', async () => {
    for (const url of ['http://example.com', 'https://127.0.0.1/', 'https://localhost/'])
      await expect(webIdentity.get(url)).rejects.toThrow();
  });
});

describe('people and tax IDs', () => {
  it('adds a colleague, who chooses a password from a link', async () => {
    await grace.post('/api/colleagues', { name: 'New Person', email: 'new@northfield.example' });
    expect(
      (
        await grace.send('POST', '/api/colleagues', {
          name: 'New Person',
          email: 'new@northfield.example',
        })
      ).status,
    ).toBe(409);
    const alex = await world.as(people.second);
    expect(
      (await alex.send('POST', '/api/colleagues', { name: 'X Y', email: 'x@y.example' })).status,
    ).toBe(403);
  });

  it('fills an agency in from its tax ID, keeps it sealed and records who looks (FIX-05)', async () => {
    const agency = await applicant(world, {
      npn: '70004410',
      kind: 'BUSINESS',
      email: 'agency@example.com',
      principal: { name: 'Pat Doe', npn: '70004411' },
    });
    const found = await agency.send('/application/tax-id', { taxId: '12-3456780' });
    expect(found.body.found).toMatchObject({ city: 'Columbus' });
    expect((await agency.details('Sample Agency')).status).toBe(422);
    const saved = await agency.answer({
      step: 'details',
      name: 'Sample Agency',
      email: 'agency@example.com',
      phone: '555 010 0100',
      addressLine: '1 Sample Street',
      city: 'Columbus',
      homeState: 'OH',
      postalCode: '43004',
      contactBy: 'EMAIL',
      taxId: '12-3456780',
    });
    expect(saved.status).toBe(200);
    expect(JSON.stringify(saved.body)).not.toContain('3456780');
    expect(saved.body.taxIdEnding).toBe('6780');
    expect(saved.body.questions[0].text).toContain('the agency');
    const url = `/api/producers/${saved.body.partyId}`;
    expect(await grace.get(url)).toMatchObject({ taxIdEnding: '6780' });
    expect(await grace.post(`${url}/tax-id`)).toEqual({ taxId: '12-3456780' });
    const alex = await world.as(people.second);
    expect((await alex.send('POST', `${url}/tax-id`)).status).toBe(403);
    const looks = await world.db.system((tx) =>
      tx.query("SELECT actor FROM audit_event WHERE action = 'TAX_ID_OPENED'"),
    );
    expect(looks).toEqual([{ actor: 'Grace Kim' }]);
  });
});
