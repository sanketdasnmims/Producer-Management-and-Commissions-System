import { parseArgs } from 'node:util';
import { loadConfig } from '../config.js';
import { connectFrom } from '../db/connect.js';
import { hashPassword } from '../modules/identity.js';

/** Adds a person to a carrier. The password comes from USER_PASSWORD, never from the command. */
const { values } = parseArgs({
  options: {
    slug: { type: 'string' },
    name: { type: 'string' },
    email: { type: 'string' },
    npn: { type: 'string' },
    /** May open W-9s, voided checks and background findings. */
    sensitive: { type: 'boolean', default: false },
  },
});
const { slug, name, email, npn } = values;
const password = process.env.USER_PASSWORD ?? '';
const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};
if (!slug || !name || !email || password.length < 12) {
  fail(
    'Set USER_PASSWORD (12 or more characters) and give --slug, --name and --email. Add --npn for a producer or agency; without it, the person joins operations.',
  );
}
const config = loadConfig(process.env);
const db = await connectFrom(config);
const added = await db.system(async (tx) =>
  tx.query(
    `INSERT INTO app_user (tenant_id, email, name, role, party_id, password_hash, sees_sensitive)
     SELECT t.id, lower($2), $3, $4, p.id, $6, $7 FROM tenant t
     LEFT JOIN party p ON p.tenant_id = t.id AND p.npn = $5
     WHERE t.slug = $1 AND ($5::text IS NULL OR p.id IS NOT NULL) RETURNING id`,
    [
      slug,
      email,
      name,
      npn ? 'PRODUCER' : 'OPERATIONS',
      npn ?? null,
      await hashPassword(password),
      !npn && values.sensitive,
    ],
  ),
);
await db.close();
if (added.length === 0) fail('No carrier or producer matches that slug and NPN.');
console.log(`Added ${name ?? ''}. They can sign in now.`);
