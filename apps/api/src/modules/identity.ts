import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Database, Tx } from '../db/database.js';
import { AppError, notFound } from '../http/errors.js';
import type { Actor } from './context.js';
import type { FileSealer, Mailer } from '../ports/registry.js';
import type { Role } from './permissions.js';
import { matchCode, newSecret } from './second-step.js';

const scrypt = promisify<string, Buffer, number, Buffer>(scryptCallback);
const SESSION_HOURS = 8;

const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

export const hashPassword = async (password: string): Promise<string> => {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await scrypt(password, salt, 32)).toString('hex')}`;
};

const passwordMatches = async (password: string, stored: string): Promise<boolean> => {
  const [salt = '', hash = ''] = stored.split(':');
  const actual = await scrypt(password, Buffer.from(salt, 'hex'), 32);
  const expected = Buffer.from(hash, 'hex');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
};

export interface SignedIn {
  readonly actor: Actor;
  readonly tenant: {
    readonly id: string;
    readonly slug: string;
    readonly name: string;
    readonly brandColor: string;
    readonly usesSampleData: boolean;
  };
  readonly email: string;
}

// Compared against when no user matches, so timing does not reveal which emails exist.
const NOBODY = `${'0'.repeat(32)}:${'0'.repeat(64)}`;

export interface NewSession {
  readonly token: string;
  readonly maxAge: number;
}

export const openSession = async (tx: Tx, userId: string): Promise<NewSession> => {
  const token = randomBytes(32).toString('base64url');
  await tx.query('DELETE FROM session WHERE expires_at < now()');
  await tx.query(
    `INSERT INTO session (token_hash, user_id, expires_at)
     VALUES ($1, $2, now() + make_interval(hours => $3))`,
    [hashToken(token), userId, SESSION_HOURS],
  );
  return { token, maxAge: SESSION_HOURS * 3600 };
};

const MOST_TRIES = 5;
const LOCK_MINUTES = 15;
const REFUSED =
  'That email and password do not match, or there were too many tries. Wait 15 minutes, or reset your password.';

export type SignInResult =
  | { readonly next: 'DONE'; readonly session: NewSession; readonly role: Role }
  /** The password was right. Now the six digits from their authenticator app. */
  /** The carrier's own people use their work account. Said only once the password was right. */
  | { readonly next: 'SSO' }
  | { readonly next: 'CODE' }
  /** First time: they add this secret to an authenticator app and answer with a code. */
  | { readonly next: 'SET_UP'; readonly secret: string };

/**
 * UX-12: a password alone is never enough. Every refusal uses the same words and takes the same time,
 * so nobody can learn which emails have an account or whether one is locked.
 */
export const signIn = async (
  db: Database,
  files: FileSealer,
  input: { readonly email: string; readonly password: string; readonly code?: string | undefined },
): Promise<SignInResult> => {
  const refuse = (): AppError => new AppError(401, 'SIGN_IN_FAILED', REFUSED);
  const outcome = await db.system(async (tx): Promise<SignInResult | null> => {
    const [user] = await tx.query<{
      id: string;
      role: Role;
      password_hash: string;
      locked: boolean;
      second_step: Buffer | null;
      second_step_on: boolean;
      second_step_last: string | null;
      work_account: boolean;
    }>(
      `SELECT id, role, password_hash, coalesce(locked_until > now(), false) AS locked, second_step, second_step_on,
              second_step_last, role = 'OPERATIONS' AND EXISTS (SELECT 1 FROM single_sign_on s
                WHERE s.tenant_id = app_user.tenant_id AND s.is_on AND s.required_for_operations) AS work_account
       FROM app_user WHERE email = lower($1) FOR UPDATE`,
      [input.email],
    );
    const matches = await passwordMatches(input.password, user?.password_hash ?? NOBODY);
    if (!user || user.locked) return null;
    const fail = async (): Promise<null> => {
      await tx.query(
        `UPDATE app_user SET failed_tries = CASE WHEN failed_tries + 1 >= $2 THEN 0 ELSE failed_tries + 1 END,
           locked_until = CASE WHEN failed_tries + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END
         WHERE id = $1`,
        [user.id, MOST_TRIES, LOCK_MINUTES],
      );
      return null;
    };
    if (!matches) return fail();
    if (user.work_account) return { next: 'SSO' };
    let sealed = user.second_step;
    if (!sealed || (!user.second_step_on && !input.code)) {
      const secret = newSecret();
      sealed = files.seal(Buffer.from(secret));
      await tx.query('UPDATE app_user SET second_step = $2, second_step_on = false WHERE id = $1', [
        user.id,
        sealed,
      ]);
      return { next: 'SET_UP', secret };
    }
    if (!input.code) return { next: 'CODE' };
    const counter = matchCode(files.open(sealed).toString('utf8'), input.code);
    // A code works once, so one read over a shoulder is already used up.
    if (counter === null || counter <= Number(user.second_step_last ?? 0)) return fail();
    await tx.query(
      `UPDATE app_user SET failed_tries = 0, locked_until = NULL, second_step_on = true, second_step_last = $2 WHERE id = $1`,
      [user.id, counter],
    );
    return { next: 'DONE', session: await openSession(tx, user.id), role: user.role };
  });
  // Thrown out here, so the count of failed tries is kept.
  if (!outcome) throw refuse();
  return outcome;
};

/** Starts a password reset. The answer is the same whether or not the email has an account. */
export const startReset = async (
  db: Database,
  mail: Mailer,
  email: string,
  origin: string,
): Promise<string | null> => {
  const token = randomBytes(32).toString('base64url');
  const found = await db.system(async (tx) => {
    const [user] = await tx.query<{ id: string }>(
      'SELECT id FROM app_user WHERE email = lower($1)',
      [email],
    );
    if (!user) return false;
    await tx.query('DELETE FROM password_reset WHERE user_id = $1 OR expires_at < now()', [
      user.id,
    ]);
    await tx.query(
      `INSERT INTO password_reset (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '30 minutes')`,
      [hashToken(token), user.id],
    );
    return true;
  });
  if (!found) return null;
  const path = `/portal/#reset=${token}`;
  // A failure here must not change the answer, or it would show which emails have an account.
  await mail
    .send({
      to: email,
      subject: 'Choose a new password',
      body: `Open ${origin}${path} within 30 minutes. If you did not ask for this, do nothing.`,
    })
    .catch(() => undefined);
  return path;
};

export const finishReset = async (db: Database, token: string, password: string): Promise<void> => {
  const hashed = await hashPassword(password);
  await db.system(async (tx) => {
    const [row] = await tx.query<{ user_id: string }>(
      'DELETE FROM password_reset WHERE token_hash = $1 AND expires_at > now() RETURNING user_id',
      [hashToken(token)],
    );
    if (!row)
      throw new AppError(
        409,
        'LINK_ENDED',
        'This link has been used or has ended. Ask for a new one.',
      );
    await tx.query(
      'UPDATE app_user SET password_hash = $2, failed_tries = 0, locked_until = NULL WHERE id = $1',
      [row.user_id, hashed],
    );
    // Anyone signed in with the old password is signed out.
    await tx.query('DELETE FROM session WHERE user_id = $1', [row.user_id]);
  });
};

/** An approved producer makes their own sign-in, straight from the application. */
export const addProducerSignIn = async (
  db: Database,
  tenantId: string,
  person: { readonly partyId: string; readonly email: string; readonly name: string },
  password: string,
): Promise<void> => {
  const hashed = await hashPassword(password);
  await db.system(async (tx) => {
    const [taken] = await tx.query('SELECT 1 FROM app_user WHERE email = $1 OR party_id = $2', [
      person.email,
      person.partyId,
    ]);
    if (taken)
      throw new AppError(
        409,
        'HAS_SIGN_IN',
        'You already have a sign-in. Use it, or reset your password.',
      );
    await tx.query(
      `INSERT INTO app_user (tenant_id, email, name, role, party_id, password_hash) VALUES ($1, $2, $3, 'PRODUCER', $4, $5)`,
      [tenantId, person.email, person.name, person.partyId, hashed],
    );
  });
};

/** Demo mode only: signs in a fictional person without a password. */
export const createSession = async (
  db: Database,
  email: string,
): Promise<{ readonly session: NewSession; readonly role: Role }> =>
  db.system(async (tx) => {
    const [user] = await tx.query<{ id: string; role: Role }>(
      'SELECT id, role FROM app_user WHERE email = $1',
      [email],
    );
    if (!user) throw notFound('That person');
    return { session: await openSession(tx, user.id), role: user.role };
  });

export const signOut = async (db: Database, token: string): Promise<void> => {
  await db.system((tx) =>
    tx.query('DELETE FROM session WHERE token_hash = $1', [hashToken(token)]),
  );
};

export const findSession = async (db: Database, token: string): Promise<SignedIn | null> => {
  const [row] = await db.system((tx) =>
    tx.query<{
      id: string;
      name: string;
      email: string;
      role: Role;
      party_id: string | null;
      sees_sensitive: boolean;
      tenant_id: string;
      slug: string;
      tenant_name: string;
      brand_color: string;
      uses_sample_data: boolean;
    }>(
      `SELECT u.id, u.name, u.email, u.role, u.party_id, u.sees_sensitive, t.id AS tenant_id, t.slug,
              t.name AS tenant_name, t.brand_color, t.uses_sample_data
       FROM session s JOIN app_user u ON u.id = s.user_id JOIN tenant t ON t.id = u.tenant_id
       WHERE s.token_hash = $1 AND s.expires_at > now()`,
      [hashToken(token)],
    ),
  );
  if (!row) return null;
  return {
    actor: {
      id: row.id,
      name: row.name,
      role: row.role,
      partyId: row.party_id,
      seesSensitive: row.sees_sensitive,
    },
    tenant: {
      id: row.tenant_id,
      slug: row.slug,
      name: row.tenant_name,
      brandColor: row.brand_color,
      usesSampleData: row.uses_sample_data,
    },
    email: row.email,
  };
};

/** A new colleague has no password. They use single sign-on, or choose one from the reset link. */
export const addColleague = async (
  db: Database,
  tenantId: string,
  person: { readonly name: string; readonly email: string },
): Promise<string> => {
  const hashed = await hashPassword(randomBytes(32).toString('hex'));
  return db.system(async (tx) => {
    const [taken] = await tx.query('SELECT 1 FROM app_user WHERE email = lower($1)', [
      person.email,
    ]);
    if (taken) throw new AppError(409, 'CONFLICT', 'Someone already signs in with that email.');
    const [added] = await tx.query<{ id: string }>(
      `INSERT INTO app_user (tenant_id, email, name, role, password_hash)
       VALUES ($1, lower($2), $3, 'OPERATIONS', $4) RETURNING id`,
      [tenantId, person.email, person.name, hashed],
    );
    return added?.id ?? '';
  });
};
