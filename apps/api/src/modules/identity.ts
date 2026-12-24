import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Database, Tx } from '../db/database.js';
import { AppError, notFound } from '../http/errors.js';
import type { Actor } from './context.js';
import { permissionsOf } from './permissions.js';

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
  readonly roles: readonly string[];
  readonly email: string;
}

// Compared against when no user matches, so timing does not reveal which emails exist.
const NOBODY = `${'0'.repeat(32)}:${'0'.repeat(64)}`;

export interface NewSession {
  readonly token: string;
  readonly maxAge: number;
}

const openSession = async (tx: Tx, userId: string): Promise<NewSession> => {
  const token = randomBytes(32).toString('base64url');
  await tx.query('DELETE FROM session WHERE expires_at < now()');
  await tx.query(
    `INSERT INTO session (token_hash, user_id, expires_at)
     VALUES ($1, $2, now() + make_interval(hours => $3))`,
    [hashToken(token), userId, SESSION_HOURS],
  );
  return { token, maxAge: SESSION_HOURS * 3600 };
};

export const signIn = async (db: Database, email: string, password: string): Promise<NewSession> =>
  db.system(async (tx) => {
    const [user] = await tx.query<{ id: string; password_hash: string }>(
      'SELECT id, password_hash FROM app_user WHERE email = lower($1)',
      [email],
    );
    const matches = await passwordMatches(password, user?.password_hash ?? NOBODY);
    if (!user || !matches) {
      throw new AppError(401, 'SIGN_IN_FAILED', 'That email and password do not match.');
    }
    return openSession(tx, user.id);
  });

/** Demo mode only: signs in a fictional person without a password. */
export const createSession = async (db: Database, email: string): Promise<NewSession> =>
  db.system(async (tx) => {
    const [user] = await tx.query<{ id: string }>('SELECT id FROM app_user WHERE email = $1', [
      email,
    ]);
    if (!user) throw notFound('That person');
    return openSession(tx, user.id);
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
      roles: string[];
      party_id: string | null;
      tenant_id: string;
      slug: string;
      tenant_name: string;
      brand_color: string;
      uses_sample_data: boolean;
    }>(
      `SELECT u.id, u.name, u.email, u.roles, u.party_id, t.id AS tenant_id, t.slug,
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
      permissions: permissionsOf(row.roles),
      partyId: row.party_id,
    },
    tenant: {
      id: row.tenant_id,
      slug: row.slug,
      name: row.tenant_name,
      brandColor: row.brand_color,
      usesSampleData: row.uses_sample_data,
    },
    roles: row.roles,
    email: row.email,
  };
};
