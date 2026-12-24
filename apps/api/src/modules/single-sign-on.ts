import {
  type JsonWebKeyInput,
  createHash,
  createPublicKey,
  randomBytes,
  verify,
} from 'node:crypto';
import { z } from 'zod';
import type { Database } from '../db/database.js';
import { AppError, conflict, forbidden, invalid } from '../http/errors.js';
import type { FileSealer, Ports } from '../ports/registry.js';
import type { IdentityGateway } from '../ports/identity.js';
import { type Ctx, audit, seesSensitive } from './context.js';
import { type NewSession, openSession } from './identity.js';
import type { Role } from './permissions.js';

/**
 * UX-12: sign-in with the carrier's own identity provider, by OpenID Connect with a code and PKCE.
 * It works like every other setting here: save, test with your own account, then switch on.
 */
export const ssoInput = z.object({
  label: z.string().trim().min(2).max(60),
  issuer: z
    .url({ protocol: /^https$/, error: 'Use the full https address.' })
    .transform((address) => address.replace(/\/$/, '')),
  clientId: z.string().trim().min(1, 'Enter the client ID.').max(200),
  /** Left empty to keep the one that is saved. */
  clientSecret: z.string().max(500).default(''),
  requiredForOperations: z.boolean(),
});

interface Provider {
  readonly tenant_id: string;
  readonly label: string;
  readonly issuer: string;
  readonly client_id: string;
  readonly client_secret: Buffer;
  readonly is_on: boolean;
  readonly required_for_operations: boolean;
}

export const readSso = async (ctx: Ctx) => {
  const [row] = await ctx.tx.query(
    `SELECT label, issuer, client_id AS "clientId", is_on AS "isOn",
            required_for_operations AS "requiredForOperations", tested_at AS "testedAt", tested_by AS "testedBy"
     FROM single_sign_on`,
  );
  return { settings: row ?? null };
};

/** Who can sign in is as sensitive as what they can open. */
const guard = (ctx: Ctx): void => {
  if (!seesSensitive(ctx) || ctx.via === 'AGENT')
    throw forbidden('Only someone with access to sensitive records can change sign-in.');
};

export const saveSso = async (
  ctx: Ctx,
  files: FileSealer,
  input: z.output<typeof ssoInput>,
): Promise<void> => {
  guard(ctx);
  const [saved] = await ctx.tx.query<{ issuer: string; client_id: string }>(
    'SELECT issuer, client_id FROM single_sign_on',
  );
  if (!saved && !input.clientSecret) throw invalid('Enter the client secret.');
  // A secret is never sent to an address it was not given for.
  if (saved && saved.issuer !== input.issuer && !input.clientSecret) {
    throw invalid('The address changed. Enter the client secret for it.');
  }
  const same =
    saved?.issuer === input.issuer && saved.client_id === input.clientId && !input.clientSecret;
  await ctx.tx.query(
    `INSERT INTO single_sign_on (label, issuer, client_id, client_secret, required_for_operations)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (tenant_id) DO UPDATE SET label = $1, issuer = $2, client_id = $3,
       client_secret = CASE WHEN $6 THEN $4 ELSE single_sign_on.client_secret END,
       required_for_operations = $5,
       is_on = single_sign_on.is_on AND $7,
       tested_at = CASE WHEN $7 THEN single_sign_on.tested_at END,
       tested_by = CASE WHEN $7 THEN single_sign_on.tested_by ELSE '' END`,
    [
      input.label,
      input.issuer,
      input.clientId,
      files.seal(Buffer.from(input.clientSecret)),
      input.requiredForOperations,
      input.clientSecret !== '',
      same,
    ],
  );
  await audit(ctx, {
    action: 'SSO_SAVED',
    subject: ['setting', 'single-sign-on'],
    summary: same
      ? 'Changed single sign-on.'
      : `Set up single sign-on with ${input.issuer}. It needs a test before it is switched on.`,
  });
};

export const switchSso = async (ctx: Ctx, on: boolean): Promise<void> => {
  guard(ctx);
  const [row] = await ctx.tx.query<{ tested_at: string | null }>(
    'SELECT tested_at FROM single_sign_on',
  );
  if (!row) throw conflict('Save the settings first.');
  if (on && !row.tested_at) throw conflict('Test it with your own account first.');
  await ctx.tx.query('UPDATE single_sign_on SET is_on = $1', [on]);
  await audit(ctx, {
    action: on ? 'SSO_ON' : 'SSO_OFF',
    subject: ['setting', 'single-sign-on'],
    summary: on ? 'Switched on single sign-on.' : 'Switched off single sign-on.',
  });
};

/** What the browser carries, signed, while the person is at their identity provider. */
type Jwk = JsonWebKeyInput['key'] & { readonly kid?: string };

export const pendingSchema = z.object({
  tenantId: z.uuid(),
  app: z.enum(['portal', 'operations']),
  /** Set when an operations person tests the connection rather than signing in. */
  testerId: z.uuid().nullable(),
  state: z.string(),
  nonce: z.string(),
  verifier: z.string(),
  back: z.string(),
});
export type Pending = z.infer<typeof pendingSchema>;

const discovery = z.object({
  issuer: z.string(),
  authorization_endpoint: z.url(),
  token_endpoint: z.url(),
  jwks_uri: z.url(),
  token_endpoint_auth_methods_supported: z.array(z.string()).optional(),
});

const providerFor = async (db: Database, tenantId: string): Promise<Provider | undefined> =>
  (
    await db.system((tx) =>
      tx.query<Provider>('SELECT * FROM single_sign_on WHERE tenant_id = $1', [tenantId]),
    )
  )[0];

const discover = async (gateway: IdentityGateway, issuer: string) => {
  const found = discovery.parse(await gateway.get(`${issuer}/.well-known/openid-configuration`));
  if (found.issuer.replace(/\/$/, '') !== issuer) throw new Error('The issuer does not match.');
  return found;
};

const UNREACHED = 'Your sign-in service did not answer. Try again in a few minutes.';

export const startSso = async (
  db: Database,
  ports: Ports,
  ask: Pick<Pending, 'tenantId' | 'app' | 'testerId' | 'back'>,
): Promise<{ readonly url: string; readonly pending: Pending }> => {
  const provider = await providerFor(db, ask.tenantId);
  if (!provider || (!provider.is_on && !ask.testerId)) {
    throw conflict('Single sign-on is not switched on for this carrier.');
  }
  const found = await discover(ports.identity, provider.issuer).catch(() => {
    throw new AppError(502, 'SSO_UNREACHED', UNREACHED);
  });
  const random = () => randomBytes(32).toString('base64url');
  const pending: Pending = { ...ask, state: random(), nonce: random(), verifier: random() };
  const url = new URL(found.authorization_endpoint);
  for (const [name, value] of Object.entries({
    response_type: 'code',
    client_id: provider.client_id,
    redirect_uri: pending.back,
    scope: 'openid email profile',
    state: pending.state,
    nonce: pending.nonce,
    code_challenge: createHash('sha256').update(pending.verifier).digest('base64url'),
    code_challenge_method: 'S256',
  })) {
    url.searchParams.set(name, value);
  }
  return { url: url.href, pending };
};

const claimsSchema = z.object({
  iss: z.string(),
  aud: z.union([z.string(), z.array(z.string())]),
  azp: z.string().optional(),
  sub: z.string().min(1),
  exp: z.number(),
  nonce: z.string(),
  email: z.string(),
  email_verified: z.union([z.boolean(), z.string()]).optional(),
});

const part = (value: string | undefined): unknown =>
  JSON.parse(Buffer.from(value ?? '', 'base64url').toString('utf8'));

/** Checks who signed the token, who it is for, and that it answers this very request. */
export const checkToken = (
  token: string,
  keys: readonly Jwk[],
  expected: { readonly issuer: string; readonly clientId: string; readonly nonce: string },
): z.infer<typeof claimsSchema> => {
  const [head, body, signature] = token.split('.');
  const { alg, kid } = z.object({ alg: z.string(), kid: z.string().optional() }).parse(part(head));
  if (alg !== 'RS256' && alg !== 'ES256') throw new Error('The token uses an unknown signature.');
  const type = alg === 'RS256' ? 'RSA' : 'EC';
  const usable = keys.filter((key) => key.kty === type && (!kid || key.kid === kid));
  const signed = usable.some((jwk) =>
    verify(
      'sha256',
      Buffer.from(`${head}.${body}`),
      { key: createPublicKey({ key: jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' },
      Buffer.from(signature ?? '', 'base64url'),
    ),
  );
  if (!signed) throw new Error('The token is not signed by the identity provider.');
  const claims = claimsSchema.parse(part(body));
  const audience = [claims.aud].flat();
  if (claims.iss !== expected.issuer) throw new Error('The token is from someone else.');
  if (!audience.includes(expected.clientId)) throw new Error('The token is for someone else.');
  if (audience.length > 1 && claims.azp !== expected.clientId) {
    throw new Error('The token is for someone else.');
  }
  if (claims.exp * 1000 < Date.now() - 60_000) throw new Error('The token has ended.');
  if (claims.nonce !== expected.nonce) throw new Error('The token answers another request.');
  if (claims.email_verified === false || claims.email_verified === 'false') {
    throw new Error('The email is not verified.');
  }
  return claims;
};

export type SsoResult =
  | { readonly next: 'DONE'; readonly session: NewSession; readonly role: Role }
  | { readonly next: 'TESTED' };

export const finishSso = async (
  db: Database,
  ports: Ports,
  pending: Pending,
  answer: { readonly code?: string | undefined; readonly state?: string | undefined },
): Promise<SsoResult> => {
  const failed = (message: string) => new AppError(401, 'SSO_FAILED', message);
  if (!answer.code || answer.state !== pending.state) {
    throw failed('That sign-in was stopped or has ended. Try again.');
  }
  const provider = await providerFor(db, pending.tenantId);
  if (!provider || (!provider.is_on && !pending.testerId)) throw failed('Single sign-on is off.');
  const claims = await (async () => {
    const found = await discover(ports.identity, provider.issuer);
    const secret = ports.files.open(provider.client_secret).toString('utf8');
    const methods = found.token_endpoint_auth_methods_supported ?? ['client_secret_basic'];
    const basic = methods.includes('client_secret_basic');
    const { id_token } = z.object({ id_token: z.string() }).parse(
      await ports.identity.post(
        found.token_endpoint,
        {
          grant_type: 'authorization_code',
          code: answer.code ?? '',
          redirect_uri: pending.back,
          code_verifier: pending.verifier,
          ...(basic ? {} : { client_id: provider.client_id, client_secret: secret }),
        },
        basic
          ? Buffer.from(
              `${encodeURIComponent(provider.client_id)}:${encodeURIComponent(secret)}`,
            ).toString('base64')
          : undefined,
      ),
    );
    const { keys } = z
      .object({ keys: z.array(z.looseObject({ kid: z.string().optional() })) })
      .parse(await ports.identity.get(found.jwks_uri));
    return checkToken(id_token, keys as Jwk[], {
      issuer: found.issuer,
      clientId: provider.client_id,
      nonce: pending.nonce,
    });
  })().catch(() => {
    throw failed('We could not confirm that sign-in. Try again, or ask your administrator.');
  });

  const result = await db.system(async (tx): Promise<SsoResult | null> => {
    const [user] = await tx.query<{ id: string; role: Role; sso_subject: string | null }>(
      'SELECT id, role, sso_subject FROM app_user WHERE tenant_id = $1 AND email = lower($2) FOR UPDATE',
      [pending.tenantId, claims.email],
    );
    // Once linked, only the same person at the provider can use the account, even if an email is reused.
    if (!user || (user.sso_subject && user.sso_subject !== claims.sub)) return null;
    if (pending.testerId) {
      if (user.id !== pending.testerId) return null;
      await tx.query(
        `UPDATE single_sign_on SET tested_at = now(), tested_by = (SELECT name FROM app_user WHERE id = $2)
         WHERE tenant_id = $1`,
        [pending.tenantId, user.id],
      );
      return { next: 'TESTED' };
    }
    await tx.query('UPDATE app_user SET sso_subject = $2 WHERE id = $1', [user.id, claims.sub]);
    return { next: 'DONE', session: await openSession(tx, user.id), role: user.role };
  });
  if (!result) {
    throw failed(
      pending.testerId
        ? `The connection works, but it signed in as ${claims.email}, which is not your account here.`
        : `You signed in as ${claims.email}, but no account here uses that email. Ask your administrator to add you.`,
    );
  }
  return result;
};
