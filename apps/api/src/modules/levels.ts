import { notFound } from '../http/errors.js';
import { type Ctx, audit } from './context.js';

/** The words each level code is shown as. A code nobody has named is shown as it is. */
export const levelNames = async (ctx: Ctx): Promise<Record<string, string>> =>
  Object.fromEntries(
    (await ctx.tx.query<{ code: string; name: string }>('SELECT code, name FROM level')).map(
      (row) => [row.code, row.name],
    ),
  );

/** Every level and plan by its code, for describing a change in words. */
export const namesByCode = async (ctx: Ctx): Promise<Record<string, string>> => ({
  ...Object.fromEntries(
    (
      await ctx.tx.query<{ code: string; name: string }>('SELECT code, name FROM commission_plan')
    ).map((row) => [row.code, row.name]),
  ),
  ...Object.fromEntries(
    (await ctx.tx.query<{ code: string; name: string }>('SELECT code, name FROM product')).map(
      (row) => [row.code, row.name],
    ),
  ),
  ...(await levelNames(ctx)),
});

export const renameLevel = async (ctx: Ctx, code: string, name: string): Promise<void> => {
  const [known] = await ctx.tx.query(
    `SELECT 1 FROM level WHERE code = $1 UNION SELECT 1 FROM contract WHERE level = $1
     UNION SELECT 1 FROM commission_rate WHERE level = $1`,
    [code],
  );
  if (!known) throw notFound('That level');
  const before = (await levelNames(ctx))[code];
  await ctx.tx.query(
    'INSERT INTO level (code, name) VALUES ($1, $2) ON CONFLICT (tenant_id, code) DO UPDATE SET name = EXCLUDED.name',
    [code, name],
  );
  await audit(ctx, {
    action: 'LEVEL_RENAMED',
    subject: ['level', code],
    summary: `${code} is shown as ${name}`,
    before: { name: before ?? code },
    after: { name },
  });
};
