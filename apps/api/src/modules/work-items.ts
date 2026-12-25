import { type IsoDate, addDays, formatDate } from '@pmc/domain';
import { conflict, notFound } from '../http/errors.js';
import { type Ctx, audit, seesSensitive } from './context.js';

export type WorkItemType =
  | 'ONBOARDING_REVIEW'
  | 'COMPLIANCE_REVIEW'
  | 'HELD_COMMISSION'
  | 'SUSPENSE'
  | 'APPOINTMENT'
  | 'DISPUTE'
  | 'CREDENTIAL'
  | 'SYNC_FAILED'
  | 'LICENSE_LOST'
  | 'DOCUMENT'
  | 'EVENT_CONFLICT'
  | 'AUTHORITY'
  | 'INSURANCE_REVIEW'
  | 'SETUP'
  | 'RECOVERY_APPROVAL'
  | 'PAYEE_REVIEW'
  | 'BONUS_EXCEPTION'
  | 'WORKFLOW_STEP'
  | 'AGREEMENT_APPROVAL'
  | 'PROFIT_APPROVAL'
  | 'CONDITION_LATE'
  | 'SIGNATURE_REVIEW';

export interface WorkItem {
  readonly id: string;
  readonly type: WorkItemType;
  readonly title: string;
  readonly detail: string;
  readonly subjectType: string;
  readonly subjectId: string;
  readonly amount: string;
  readonly blocksProducer: boolean;
  readonly dueOn: IsoDate;
  readonly assignee: string | null;
  readonly assigneeId: string | null;
  /** Only people who may open sensitive records can have it (FIX-50). */
  readonly restricted: boolean;
  /** Why it sits where it does in the list (INB-3). */
  readonly why: string;
}

/** Opening the same item twice keeps the first, so a repeated alert makes one task. */
export const openWorkItem = async (
  ctx: Ctx,
  item: {
    readonly type: WorkItemType;
    readonly title: string;
    readonly detail: string;
    readonly subject: readonly [type: string, id: string];
    readonly amount?: string;
    readonly blocksProducer?: boolean;
    readonly dueInDays?: number;
    /** It needs a sensitive record to be opened, so it goes only to people who may. */
    readonly restricted?: boolean;
    /** Someone who may not do this one, such as the person who asked for it. */
    readonly notFor?: string;
    /** The person a carrier named for this step. Left out, it goes to whoever has the least work. */
    readonly ownerId?: string;
  },
): Promise<void> => {
  await ctx.tx.query(
    `INSERT INTO work_item (type, title, detail, subject_type, subject_id, amount,
                            blocks_producer, due_on, restricted, assignee_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9,
       -- Whoever has the least open work gets it, among the people allowed to do it.
       coalesce((SELECT u.id FROM app_user u WHERE u.id = $11 AND (NOT $9 OR u.sees_sensitive)), (SELECT u.id FROM app_user u WHERE u.role = 'OPERATIONS' AND (NOT $9 OR u.sees_sensitive)
          AND u.id::text IS DISTINCT FROM $10
        ORDER BY (SELECT count(*) FROM work_item w WHERE w.assignee_id = u.id AND w.status = 'OPEN'), u.name LIMIT 1)))
     ON CONFLICT (tenant_id, type, subject_id) WHERE status = 'OPEN'
     DO UPDATE SET detail = EXCLUDED.detail, amount = EXCLUDED.amount`,
    [
      item.type,
      item.title,
      item.detail,
      item.subject[0],
      item.subject[1],
      item.amount ?? '0',
      item.blocksProducer ?? false,
      addDays(ctx.today, item.dueInDays ?? 3),
      item.restricted ?? item.type === 'COMPLIANCE_REVIEW',
      item.notFor ?? null,
      item.ownerId ?? null,
    ],
  );
};

export const closeWorkItem = async (
  ctx: Ctx,
  type: WorkItemType,
  subjectId: string,
  outcome: string,
): Promise<void> => {
  await ctx.tx.query(
    `UPDATE work_item SET status = 'DONE', outcome = $3
     WHERE type = $1 AND subject_id = $2 AND status = 'OPEN'`,
    [type, subjectId, outcome],
  );
};

interface ItemRow {
  id: string;
  type: WorkItemType;
  title: string;
  detail: string;
  subject_type: string;
  subject_id: string;
  amount: string;
  blocks_producer: boolean;
  due_on: IsoDate;
  assignee: string | null;
  assignee_id: string | null;
  restricted: boolean;
}

const explainOrder = (row: ItemRow, today: IsoDate): string => {
  if (row.due_on < today) return `Overdue since ${formatDate(row.due_on)}`;
  if (row.due_on === today) return 'Due today';
  if (row.blocks_producer) return 'A producer cannot sell until this is done';
  if (Number(row.amount) !== 0) return 'Money is waiting';
  return `Due ${formatDate(row.due_on)}`;
};

/** INB-3: most urgent first, with the reason. */
export const listWorkItems = async (ctx: Ctx): Promise<WorkItem[]> => {
  const rows = await ctx.tx.query<ItemRow>(
    `SELECT w.*, u.name AS assignee FROM work_item w LEFT JOIN app_user u ON u.id = w.assignee_id
     WHERE w.status = 'OPEN'
     ORDER BY (w.due_on > $1), w.blocks_producer DESC, w.due_on, abs(w.amount) DESC, w.created_at`,
    [ctx.today],
  );
  return rows.map((row) => ({
    id: row.id,
    type: row.type,
    title: row.title,
    // The finding itself is for people allowed to see sensitive records.
    detail:
      row.restricted && !seesSensitive(ctx)
        ? 'Restricted. Someone with access to sensitive records decides this.'
        : row.detail,
    subjectType: row.subject_type,
    subjectId: row.subject_id,
    amount: row.amount,
    blocksProducer: row.blocks_producer,
    dueOn: row.due_on,
    assignee: row.assignee,
    assigneeId: row.assignee_id,
    restricted: row.restricted,
    why: explainOrder(row, ctx.today),
  }));
};

/** Gives a task to a colleague, or to yourself. */
export const assignWorkItem = async (ctx: Ctx, id: string, userId: string): Promise<void> => {
  const [item] = await ctx.tx.query<{ restricted: boolean; title: string }>(
    "SELECT restricted, title FROM work_item WHERE id = $1 AND status = 'OPEN' FOR UPDATE",
    [id],
  );
  if (!item) throw notFound('That task');
  const [user] = await ctx.tx.query<{ name: string; sees_sensitive: boolean }>(
    "SELECT name, sees_sensitive FROM app_user WHERE id = $1 AND role = 'OPERATIONS'",
    [userId],
  );
  if (!user) throw notFound('That person');
  if (item.restricted && !user.sees_sensitive)
    throw conflict(`${user.name} may not open sensitive records, so cannot decide this.`);
  await ctx.tx.query('UPDATE work_item SET assignee_id = $2 WHERE id = $1', [id, userId]);
  await audit(ctx, {
    action: 'TASK_ASSIGNED',
    subject: ['work_item', id],
    summary: `${item.title}: given to ${user.name}`,
  });
};

/** Someone who may no longer open sensitive records passes those tasks on to a person who may. */
export const passOnRestricted = async (ctx: Ctx, userId: string): Promise<void> => {
  await ctx.tx.query(
    `UPDATE work_item SET assignee_id = (SELECT id FROM app_user WHERE role = 'OPERATIONS' AND sees_sensitive
       AND id <> $1 ORDER BY name LIMIT 1)
     WHERE assignee_id = $1 AND restricted AND status = 'OPEN'`,
    [userId],
  );
};

/** Tasks that only need someone to look. Every other kind closes when its own work is done. */
const LOOK_ONLY: readonly WorkItemType[] = ['EVENT_CONFLICT', 'LICENSE_LOST', 'SETUP'];

export const finishWorkItem = async (ctx: Ctx, id: string, reason: string): Promise<void> => {
  const [item] = await ctx.tx.query<ItemRow>(
    "SELECT * FROM work_item WHERE id = $1 AND status = 'OPEN'",
    [id],
  );
  if (!item) throw notFound('That task');
  if (!LOOK_ONLY.includes(item.type))
    throw conflict('Finish the work itself. This task then closes by itself.');
  await closeWorkItem(ctx, item.type, item.subject_id, reason);
  await audit(ctx, {
    action: 'TASK_CLOSED',
    subject: [item.subject_type, item.subject_id],
    summary: `${item.title}: ${reason}`,
  });
};
