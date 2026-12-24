import type { Ports } from '../ports/registry.js';
import { startWorkflows } from './workflows.js';
import { type IsoDate, ZERO, addMonths, dec, formatMoney, money } from '@pmc/domain';
import { AppError, conflict, forbidden, notFound } from '../http/errors.js';
import {
  type Change,
  type Undo,
  affectsPayFrom,
  applyChange,
  changeSchema,
  describeChange,
  projectTerms,
  revertChange,
} from './changes.js';
import { type Difference, previewTerms, recalculate } from './commissions.js';
import { namesByCode } from './levels.js';
import { type Ctx, audit } from './context.js';
import { setContract } from './producers.js';
import { loadTerms } from './terms.js';

export interface Effect {
  readonly events: number;
  readonly people: number;
  /** Change over the business tested, from the first affected date to today. */
  readonly total: string;
  readonly perMonth: string;
  readonly biggest: {
    readonly name: string;
    readonly before: string;
    readonly after: string;
    readonly difference: string;
  }[];
  /** True when pay already calculated would be corrected on release. */
  readonly correctsPast: boolean;
  readonly note: string;
}

export interface ChangeSet {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  readonly status: 'DRAFT' | 'TESTED' | 'LIVE' | 'UNDONE' | 'DISCARDED';
  readonly changes: Change[];
  readonly descriptions: string[];
  readonly effect: Effect | null;
  readonly byAgent: boolean;
  /** True when the agent changed pay, so whoever asked it cannot put it live. */
  readonly needsSecond: boolean;
  readonly prompt: string | null;
  readonly createdBy: string;
  readonly releasedBy: string | null;
  readonly createdAt: string;
  readonly releasedAt: string | null;
}

interface SetRow extends Omit<ChangeSet, 'descriptions' | 'needsSecond'> {
  readonly undo: Undo[] | null;
}

const SET = `SELECT c.id, c.number::int, c.title, c.status, c.changes, c.effect, c.undo,
    c.by_agent AS "byAgent", c.prompt, a.name AS "createdBy", b.name AS "releasedBy",
    c.created_at::text AS "createdAt", c.released_at::text AS "releasedAt"
  FROM change_set c JOIN app_user a ON a.id = c.created_by LEFT JOIN app_user b ON b.id = c.released_by`;

const present =
  (names: Readonly<Record<string, string>>) =>
  ({ undo: _undo, ...row }: SetRow): ChangeSet => ({
    ...row,
    needsSecond: secondNeeded(row),
    descriptions: row.changes.map((change) => describeChange(change, names)),
  });

const load = async (ctx: Ctx, id: string): Promise<SetRow> => {
  const [row] = await ctx.tx.query<SetRow>(`${SET} WHERE c.id = $1 FOR UPDATE OF c`, [id]);
  if (!row) throw notFound('That change set');
  return row;
};

export const listChangeSets = async (ctx: Ctx): Promise<ChangeSet[]> =>
  (
    await ctx.tx.query<SetRow>(
      `${SET} WHERE c.status <> 'DISCARDED' ORDER BY c.number DESC LIMIT 100`,
    )
  ).map(present(await namesByCode(ctx)));

export const getChangeSet = async (ctx: Ctx, id: string): Promise<ChangeSet> =>
  present(await namesByCode(ctx))(await load(ctx, id));

export const createChangeSet = async (
  ctx: Ctx,
  input: { readonly title: string; readonly prompt?: string | undefined },
): Promise<string> => {
  const [row] = await ctx.tx.query<{ id: string }>(
    `INSERT INTO change_set (title, prompt, by_agent, created_by) VALUES ($1, $2, $3, $4) RETURNING id`,
    [input.title, input.prompt ?? null, ctx.via === 'AGENT', ctx.actor.id],
  );
  if (!row) throw new Error('The change set was not created');
  await audit(ctx, {
    action: 'CHANGE_SET_CREATED',
    subject: ['change_set', row.id],
    summary: input.title,
  });
  return row.id;
};

const requireOpen = (row: SetRow): void => {
  if (row.status !== 'DRAFT' && row.status !== 'TESTED') {
    throw conflict('This change set is closed. Start a new one.');
  }
};

/** Runs work and always rolls it back, so a trial touches nothing. */
export const rehearse = async <T>(ctx: Ctx, work: () => Promise<T>): Promise<T> => {
  await ctx.tx.query('SAVEPOINT rehearsal');
  try {
    return await work();
  } finally {
    await ctx.tx.query('ROLLBACK TO SAVEPOINT rehearsal');
  }
};

/** Adds a step. It is tried straight away, so a bad value is refused here and not at release. */
export const addChange = async (ctx: Ctx, id: string, change: Change): Promise<ChangeSet> => {
  const row = await load(ctx, id);
  requireOpen(row);
  await rehearse(ctx, async () => {
    for (const earlier of row.changes) await applyChange(ctx, changeSchema.parse(earlier));
    await applyChange(ctx, change);
  });
  await ctx.tx.query(
    "UPDATE change_set SET changes = changes || $2::jsonb, status = 'DRAFT', effect = NULL WHERE id = $1",
    [id, JSON.stringify([change])],
  );
  await audit(ctx, {
    action: 'CHANGE_ADDED',
    subject: ['change_set', id],
    summary: describeChange(change, await namesByCode(ctx)),
  });
  return getChangeSet(ctx, id);
};

/** A pasted sheet or a schedule. Each one is tried on top of the last, and a refusal keeps the rest. */
export const addChanges = async (
  ctx: Ctx,
  id: string,
  changes: readonly Change[],
): Promise<{ readonly added: number; readonly refused: string[] }> => {
  const row = await load(ctx, id);
  requireOpen(row);
  const names = await namesByCode(ctx);
  const good: Change[] = [];
  const refused: string[] = [];
  await rehearse(ctx, async () => {
    for (const earlier of row.changes) await applyChange(ctx, changeSchema.parse(earlier));
    for (const change of changes) {
      try {
        await ctx.tx.query('SAVEPOINT one_change');
        await applyChange(ctx, change);
        await ctx.tx.query('RELEASE SAVEPOINT one_change');
        good.push(change);
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        await ctx.tx.query('ROLLBACK TO SAVEPOINT one_change');
        refused.push(`${describeChange(change, names)}. ${error.message}`);
      }
    }
  });
  if (good.length > 0) {
    await ctx.tx.query(
      "UPDATE change_set SET changes = changes || $2::jsonb, status = 'DRAFT', effect = NULL WHERE id = $1",
      [id, JSON.stringify(good)],
    );
    await audit(ctx, {
      action: 'CHANGE_ADDED',
      subject: ['change_set', id],
      summary: `${good.length} changes added together`,
    });
  }
  return { added: good.length, refused };
};

export const removeChange = async (ctx: Ctx, id: string, index: number): Promise<ChangeSet> => {
  const row = await load(ctx, id);
  requireOpen(row);
  await ctx.tx.query(
    "UPDATE change_set SET changes = changes - $2::int, status = 'DRAFT', effect = NULL WHERE id = $1",
    [id, index],
  );
  return getChangeSet(ctx, id);
};

const firstPayDate = (changes: readonly Change[]): IsoDate | null =>
  changes.map(affectsPayFrom).reduce<IsoDate | null>((first, next) => {
    if (next === null) return first;
    return first === null || next < first ? next : first;
  }, null);

/** RAT-7, AGT-9: applies the changes in a rehearsal and compares pay on real past business. */
export const testChangeSet = async (ctx: Ctx, id: string): Promise<ChangeSet> => {
  const row = await load(ctx, id);
  requireOpen(row);
  if (row.changes.length === 0) throw conflict('There is nothing to test yet.');
  const changes = row.changes.map((change) => changeSchema.parse(change));
  const from = firstPayDate(changes);
  const effect = await rehearse(ctx, () => measureEffect(ctx, changes, from));
  await ctx.tx.query("UPDATE change_set SET status = 'TESTED', effect = $2 WHERE id = $1", [
    id,
    JSON.stringify(effect),
  ]);
  await audit(ctx, {
    action: 'CHANGE_SET_TESTED',
    subject: ['change_set', id],
    summary: effect.note,
  });
  return getChangeSet(ctx, id);
};

const measureEffect = async (
  ctx: Ctx,
  changes: readonly Change[],
  from: IsoDate | null,
): Promise<Effect> => {
  // A change that starts in the future is tried on the last three months, as if it had applied.
  const startsLater = from !== null && from > ctx.today;
  const since = from === null ? null : startsLater ? addMonths(ctx.today, -3) : from;
  const before = await loadTerms(ctx);
  for (const change of changes) await applyChange(ctx, change);
  if (since === null) {
    return {
      events: 0,
      people: 0,
      total: '0.00',
      perMonth: '0.00',
      biggest: [],
      correctsPast: false,
      note: changes.some((change) => TOUCHES_PAY.has(change.type))
        ? 'Pay already worked out stays the same. New business can pay differently. Every step was applied in a rehearsal without a problem.'
        : 'This changes no pay. Every step was applied in a rehearsal without a problem.',
    };
  }
  const after = startsLater ? changes.reduce(projectTerms, before) : await loadTerms(ctx);
  const { events, differences } = await previewTerms(ctx, since, { before, after });
  const months = Math.max(
    1,
    Math.round((Date.parse(ctx.today) - Date.parse(since)) / 2_629_800_000),
  );
  return summarize(ctx, events, differences, startsLater, months);
};

const summarize = async (
  ctx: Ctx,
  events: number,
  differences: readonly Difference[],
  startsLater: boolean,
  months: number,
): Promise<Effect> => {
  const names = new Map(
    (
      await ctx.tx.query<{ id: string; name: string }>(
        'SELECT id, name FROM party WHERE id = ANY($1)',
        [differences.map((item) => item.partyId)],
      )
    ).map((party) => [party.id, party.name]),
  );
  const total = differences.reduce((sum, item) => sum.plus(item.difference), ZERO);
  const direction = total.isNegative() ? 'less' : 'more';
  return {
    events,
    people: differences.length,
    total: money(total),
    perMonth: money(total.dividedBy(months)),
    biggest: [...differences]
      .sort((a, b) => dec(b.difference).abs().minus(dec(a.difference).abs()).toNumber())
      .slice(0, 5)
      .map((item) => ({
        name: names.get(item.partyId) ?? '',
        before: item.before,
        after: item.expected,
        difference: item.difference,
      })),
    correctsPast: !startsLater && differences.length > 0,
    note:
      differences.length === 0
        ? `Tried on ${events} past events. No one's pay changes.`
        : `Tried on ${events} past events${startsLater ? ' from the last 3 months' : ''}: ${differences.length} people, ${total.isZero() ? 'with the same total' : `${formatMoney(total.abs())} ${direction} in total`}.`,
  };
};

/** UX-08: what one change would do, before it is even added. Nothing is kept. */
export const effectOf = (ctx: Ctx, changes: readonly Change[]): Promise<Effect> =>
  rehearse(ctx, () => measureEffect(ctx, changes, firstPayDate(changes)));

/** The same for new contract terms: the last three months, as if they had applied then. */
export const contractEffect = (
  ctx: Ctx,
  partyId: string,
  terms: Parameters<typeof setContract>[2],
): Promise<Effect & { readonly openPolicies: number }> =>
  rehearse(ctx, async () => {
    const before = await loadTerms(ctx);
    await setContract(ctx, partyId, terms);
    const after = {
      ...before,
      contracts: before.contracts.map((contract) =>
        contract.partyId === partyId
          ? { ...contract, level: terms.level, advanceMonths: terms.advanceMonths }
          : contract,
      ),
    };
    const { events, differences } = await previewTerms(ctx, addMonths(ctx.today, -3), {
      before,
      after,
    });
    const [open] = await ctx.tx.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM policy_holder h JOIN policy y ON y.id = h.policy_id
       WHERE h.party_id = $1 AND y.status = 'IN_FORCE'`,
      [partyId],
    );
    return {
      ...(await summarize(ctx, events, differences, true, 3)),
      openPolicies: open?.count ?? 0,
    };
  });

/** Steps that can change what someone is paid. Pay changes the agent made always need a second person. */
const TOUCHES_PAY: ReadonlySet<Change['type']> = new Set([
  'SET_RATE',
  'CREATE_PLAN',
  'SET_PLAN',
  'SET_PRODUCT',
  'ASSIGN_PLAN',
  'MOVE_PRODUCER',
  'CREATE_INCENTIVE',
  'SET_PARAMETER',
  'SET_HOLD_RULE',
  'CREATE_PROFIT_PROGRAM',
]);

/**
 * FIX-38: the agent acts for the person who asked it, so that person cannot also be the check.
 * UI-11: a move changes who earns overrides, so it always needs two people.
 */
const secondNeeded = (row: Pick<SetRow, 'changes' | 'byAgent'>): boolean =>
  row.changes.some(
    (change) => change.type === 'MOVE_PRODUCER' || (row.byAgent && TOUCHES_PAY.has(change.type)),
  );

/** AGT-10: puts tested changes live for anyone with the right, and corrects past pay if needed. */
export const releaseChangeSet = async (ctx: Ctx, ports: Ports, id: string): Promise<ChangeSet> => {
  const row = await load(ctx, id);
  if (row.status !== 'TESTED') throw conflict('Test these changes before they go live.');
  if (secondNeeded(row) && (ctx.via === 'AGENT' || row.createdBy === ctx.actor.name))
    throw forbidden('This changes pay, so someone else must put it live.');
  const undo: Undo[] = [];
  const changes = row.changes.map((change) => changeSchema.parse(change));
  const before = await loadTerms(ctx);
  for (const change of changes) undo.push(await applyChange(ctx, change));
  const from = firstPayDate(changes);
  const corrections =
    from !== null && from <= ctx.today
      ? (await recalculate(ctx, from, before, `Change set ${row.number}: ${row.title}`)).corrections
      : 0;
  await ctx.tx.query(
    `UPDATE change_set SET status = 'LIVE', undo = $2, released_by = $3, released_at = now() WHERE id = $1`,
    [id, JSON.stringify(undo), ctx.actor.id],
  );
  await audit(ctx, {
    action: 'CHANGE_SET_LIVE',
    subject: ['change_set', id],
    summary: `${row.title}${corrections > 0 ? `, ${corrections} corrections posted` : ''}`,
    after: changes,
  });
  for (const change of changes)
    if (change.type === 'MOVE_PRODUCER') await startWorkflows(ctx, ports, 'MOVED', change.partyId);
  return getChangeSet(ctx, id);
};

/** AGT-12: puts every setting back, newest first, and posts the reverse of any corrections. */
const touched = (undo: Undo): string[] => [
  ...undo.created.map(({ table, id }) => `${table}:${id}`),
  ...undo.restored.map(({ table, key }) => `${table}:${String(Object.values(key)[0])}`),
];

export const undoChangeSet = async (ctx: Ctx, id: string): Promise<ChangeSet> => {
  const row = await load(ctx, id);
  if (row.status !== 'LIVE' || !row.undo) throw conflict('Only a live change can be undone.');
  const later = await ctx.tx.query<{ number: number; undo: Undo[] | null }>(
    "SELECT number::int, undo FROM change_set WHERE status = 'LIVE' AND released_at > $1 ORDER BY released_at DESC",
    [row.releasedAt],
  );
  // Only a newer change to the same records is in the way. Others keep working.
  const mine = new Set(row.undo.flatMap(touched));
  const newer = later.find(({ undo }) =>
    (undo ?? []).flatMap(touched).some((key) => mine.has(key)),
  );
  if (newer) {
    throw conflict(
      `Change set ${newer.number} changed the same settings after this one. Undo that first.`,
    );
  }
  const before = await loadTerms(ctx);
  for (const step of [...row.undo].reverse())
    await revertChange(ctx, step).catch((failure: unknown) => {
      if ((failure as { code?: string }).code === '23503')
        throw conflict('Something newer uses what this change added. Take that away first.');
      throw failure;
    });
  const from = firstPayDate(row.changes);
  if (from !== null && from <= ctx.today)
    await recalculate(ctx, from, before, `Undo of change set ${row.number}`);
  await ctx.tx.query("UPDATE change_set SET status = 'UNDONE' WHERE id = $1", [id]);
  await audit(ctx, {
    action: 'CHANGE_SET_UNDONE',
    subject: ['change_set', id],
    summary: row.title,
  });
  return getChangeSet(ctx, id);
};

export const discardChangeSet = async (ctx: Ctx, id: string): Promise<void> => {
  requireOpen(await load(ctx, id));
  await ctx.tx.query("UPDATE change_set SET status = 'DISCARDED' WHERE id = $1", [id]);
};
