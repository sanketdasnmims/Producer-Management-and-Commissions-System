import {
  type KeyObject,
  createHash,
  createSign,
  generateKeyPairSync,
  randomBytes,
} from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/** Reads and posts JSON at a carrier's identity provider. */
export interface IdentityGateway {
  get(url: string): Promise<unknown>;
  post(url: string, form: Record<string, string>, basic?: string): Promise<unknown>;
}

const isPrivate = (address: string): boolean => {
  const v4 = address.replace(/^::ffff:/, '');
  if (isIP(v4) === 4) {
    const [a = 0, b = 0] = v4.split('.').map(Number);
    return (
      [0, 10, 127].includes(a) ||
      a >= 224 ||
      (a === 172 && b >= 16 && b < 32) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b < 128)
    );
  }
  return /^(::1?$|f[cd]|fe[89ab])/i.test(address);
};

/** A carrier types the address, so it must be a public https one: never a machine inside our network. */
const checked = async (address: string): Promise<URL> => {
  const url = new URL(address);
  if (url.protocol !== 'https:' || isIP(url.hostname.replace(/^\[|\]$/g, '')) !== 0) {
    throw new Error('Use a full https address.');
  }
  const found = await lookup(url.hostname, { all: true });
  if (found.some((item) => isPrivate(item.address))) throw new Error('That address is not public.');
  return url;
};

const read = async (url: string, init: RequestInit): Promise<unknown> => {
  const response = await fetch(await checked(url), {
    ...init,
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`The identity provider answered ${response.status}.`);
  return response.json();
};

export const webIdentity: IdentityGateway = {
  get: (url) => read(url, { headers: { accept: 'application/json' } }),
  post: (url, form, basic) =>
    read(url, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        ...(basic ? { authorization: `Basic ${basic}` } : {}),
      },
      body: new URLSearchParams(form),
    }),
};

const encode = (value: object): string => Buffer.from(JSON.stringify(value)).toString('base64url');

export const signToken = (claims: object, key: KeyObject, kid = 'demo'): string => {
  const body = `${encode({ alg: 'RS256', typ: 'JWT', kid })}.${encode(claims)}`;
  return `${body}.${createSign('RSA-SHA256').update(body).sign(key, 'base64url')}`;
};

export const DEMO_ISSUER = 'https://identity.demo.example';

const isDemo = Symbol('demo');
export const demoOf = (gateway: IdentityGateway): DemoIdentity | null =>
  isDemo in gateway ? (gateway as DemoIdentity) : null;

export interface DemoIdentity extends IdentityGateway {
  readonly [isDemo]: true;
  /** What the demo sign-in page does once a person is chosen. */
  approve(ask: { nonce: string; clientId: string; challenge: string; email: string }): string;
}

/** A small identity provider for the demo. It lives in memory and answers only for DEMO_ISSUER. */
export const demoIdentity = (): DemoIdentity => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const waiting = new Map<string, Parameters<DemoIdentity['approve']>[0]>();
  return {
    [isDemo]: true,
    approve: (ask) => {
      const code = randomBytes(24).toString('base64url');
      waiting.set(code, ask);
      setTimeout(() => waiting.delete(code), 60_000).unref();
      return code;
    },
    get: async (url) => {
      if (url === `${DEMO_ISSUER}/.well-known/openid-configuration`) {
        return {
          issuer: DEMO_ISSUER,
          authorization_endpoint: `${DEMO_ISSUER}/authorize`,
          token_endpoint: `${DEMO_ISSUER}/token`,
          jwks_uri: `${DEMO_ISSUER}/keys`,
        };
      }
      if (url === `${DEMO_ISSUER}/keys`) {
        return { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'demo', use: 'sig' }] };
      }
      return webIdentity.get(url);
    },
    post: async (url, form, basic) => {
      if (url !== `${DEMO_ISSUER}/token`) return webIdentity.post(url, form, basic);
      const ask = waiting.get(form.code ?? '');
      waiting.delete(form.code ?? '');
      const proof = createHash('sha256')
        .update(form.code_verifier ?? '')
        .digest('base64url');
      if (!ask || ask.challenge !== proof) throw new Error('That code has been used or has ended.');
      const now = Math.floor(Date.now() / 1000);
      return {
        id_token: signToken(
          {
            iss: DEMO_ISSUER,
            aud: ask.clientId,
            sub: `demo|${ask.email}`,
            email: ask.email,
            email_verified: true,
            nonce: ask.nonce,
            iat: now,
            exp: now + 300,
          },
          privateKey,
        ),
      };
    },
  };
};
