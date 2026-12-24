import type { IsoDate } from '@pmc/domain';
import { conflict, invalid } from '../http/errors.js';
import { type Ctx, audit } from './context.js';
import { closeWorkItem, openWorkItem } from './work-items.js';

/** Steps that may stay open after an approval. The selling rules still stop anything they protect. */
export const MAY_FOLLOW: ReadonlySet<string> = new Set(['training', 'payment', 'insurance', 'tax']);

export interface Condition {
  readonly id: string;
  readonly step: string;
  readonly label: string;
  readonly dueOn: IsoDate;
  readonly met: boolean;
}

export const listConditions = (ctx: Ctx, partyId: string): Promise<Condition[]> =>
  ctx.tx.query<Condition>(
    `SELECT id, step, label, due_on AS "dueOn", met_at IS NOT NULL AS met FROM approval_condition
     WHERE party_id = $1 ORDER BY due_on, label`,
    [partyId],
  );

export const saveConditions = async (
  ctx: Ctx,
  row: { readonly caseId: string; readonly partyId: string },
  open: readonly { readonly key: string; readonly label: string }[],
  conditions: readonly { readonly step: string; readonly dueOn: IsoDate }[],
): Promise<void> => {
  for (const step of open) {
    const condition = conditions.find((item) => item.step === step.key);
    if (!condition) throw conflict(`Not ready: ${step.label.toLowerCase()}.`);
    if (!MAY_FOLLOW.has(step.key))
      throw conflict(`${step.label} must be finished before an approval.`);
    if (condition.dueOn <= ctx.today) throw invalid('Give a last day in the future.');
    await ctx.tx.query(
      `INSERT INTO approval_condition (case_id, party_id, step, label, due_on, set_by) VALUES ($1, $2, $3, $4, $5, $6)`,
      [row.caseId, row.partyId, step.key, step.label, condition.dueOn, ctx.actor.name],
    );
  }
};

/** Closes what is finished, and gives Operations a task for what is late. Part of the daily check. */
export const checkConditions = async (
  ctx: Ctx,
  finished: (caseId: string) => Promise<ReadonlySet<string>>,
  partyId: string | null = null,
): Promise<void> => {
  const rows = await ctx.tx.query<{
    id: string;
    case_id: string;
    party_id: string;
    name: string;
    step: string;
    label: string;
    due_on: IsoDate;
  }>(
    `SELECT c.id, c.case_id, c.party_id, p.name, c.step, c.label, c.due_on FROM approval_condition c
     JOIN party p ON p.id = c.party_id WHERE c.met_at IS NULL AND ($1::uuid IS NULL OR c.party_id = $1)`,
    [partyId],
  );
  for (const row of rows) {
    if ((await finished(row.case_id)).has(row.step)) {
      await ctx.tx.query('UPDATE approval_condition SET met_at = now() WHERE id = $1', [row.id]);
      await closeWorkItem(ctx, 'CONDITION_LATE', row.id, 'Finished');
      await audit(ctx, {
        action: 'CONDITION_MET',
        subject: ['party', row.party_id],
        summary: `${row.label} is finished`,
      });
    } else if (row.due_on < ctx.today) {
      await openWorkItem(ctx, {
        type: 'CONDITION_LATE',
        title: `Still open after approval: ${row.name}`,
        detail: `${row.label} was due. They cannot sell until it is finished.`,
        subject: ['approval_condition', row.id],
        blocksProducer: true,
      });
    }
  }
};
