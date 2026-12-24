import { parseArgs } from 'node:util';
import { loadConfig } from '../config.js';
import { openDatabase } from '../db/database.js';
import { hashPassword } from '../modules/identity.js';
import { ROLES } from '../modules/permissions.js';

/** Adds a person to a carrier. The password comes from USER_PASSWORD, never from the command. */
const { values } = parseArgs({
  options: {
    slug: { type: 'string' },
    name: { type: 'string' },
    email: { type: 'string' },
    roles: { type: 'string' },
    npn: { type: 'string' },
  },
});
const { slug, name, email, npn } = values;
const roles = (values.roles ?? '').split(',').filter(Boolean);
const password = process.env.USER_PASSWORD ?? '';
const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};
if (!slug || !name || !email || roles.length === 0 || password.length < 12) {
  fail(
    `Set USER_PASSWORD (12 or more characters) and give --slug, --name, --email and --roles. Roles: ${Object.keys(ROLES).join(', ')}. For a producer, add --npn.`,
  );
}
const unknown = roles.find((role) => !(role in ROLES));
if (unknown) fail(`There is no role called ${unknown}.`);
if (roles.includes('PRODUCER') && (roles.length > 1 || !npn)) {
  fail('A producer has only the PRODUCER role, and needs --npn.');
}
const config = loadConfig(process.env);
const db = await openDatabase({ url: config.DATABASE_URL, directory: config.DATA_DIR });
const added = await db.system(async (tx) =>
  tx.query(
    `INSERT INTO app_user (tenant_id, email, name, roles, party_id, password_hash)
     SELECT t.id, lower($2), $3, $4, p.id, $6 FROM tenant t
     LEFT JOIN party p ON p.tenant_id = t.id AND p.npn = $5
     WHERE t.slug = $1 AND ($5::text IS NULL OR p.id IS NOT NULL) RETURNING id`,
    [slug, email, name, roles, npn ?? null, await hashPassword(password)],
  ),
);
await db.close();
if (added.length === 0) fail('No carrier or producer matches that slug and NPN.');
console.log(`Added ${name ?? ''}. They can sign in now.`);
