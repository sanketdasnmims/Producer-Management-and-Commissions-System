import { parseArgs } from 'node:util';
import { loadConfig } from '../config.js';
import { openDatabase } from '../db/database.js';
import { hashPassword } from '../modules/identity.js';

/**
 * Adds a carrier and its first administrator.
 * The password comes from ADMIN_PASSWORD, so it stays out of the command history.
 */
const { values } = parseArgs({
  options: {
    slug: { type: 'string' },
    name: { type: 'string' },
    email: { type: 'string' },
    admin: { type: 'string' },
  },
});
const password = process.env.ADMIN_PASSWORD ?? '';
const { slug, name, email, admin } = values;
if (!slug || !name || !email || !admin || password.length < 12) {
  console.error(
    'Usage: ADMIN_PASSWORD=(12 or more characters) npm run carrier:create -w @pmc/api -- --slug acme --name "Acme Life" --admin "Pat Lee" --email pat@acme.com',
  );
  process.exit(1);
}
const config = loadConfig(process.env);
const db = await openDatabase({ url: config.DATABASE_URL, directory: config.DATA_DIR });
await db.system(async (tx) => {
  const [tenant] = await tx.query<{ id: string }>(
    'INSERT INTO tenant (slug, name) VALUES ($1, $2) RETURNING id',
    [slug, name],
  );
  await tx.query(
    `INSERT INTO app_user (tenant_id, email, name, roles, password_hash)
     VALUES ($1, lower($2), $3, ARRAY['PLAN_ADMIN', 'LICENSING'], $4)`,
    [tenant?.id, email, admin, await hashPassword(password)],
  );
});
await db.close();
console.log(`Added ${name}. ${email} can sign in now.`);
