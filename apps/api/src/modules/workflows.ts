import { type IsoDate, addDays, formatDate } from '@pmc/domain';
import { conflict, forbidden, notFound } from '../http/errors.js';
import type { Ports } from '../ports/registry.js';
import { type Ctx, audit } from './context.js';
import { sendMessage } from './messages.js';
import { advanceCase } from './onboarding.js';
import { closeWorkItem, openWorkItem } from './work-items.js';
import {
  CONDITIONS,
  type Condition,
  type PlannedStep,
  TEMPLATES,
  type Trigger,
  type Workflow,
  orderOf,
  planWorkflow,
  workflowSchema,
} from './workflow-rules.js';

export interface SavedWorkflow {
  readonly id: string;
  readonly draft: Workflow | null;
  readonly draftBy: string | null;
  readonly tested: boolean;
  readonly live: Workflow | null;
  readonly version: number;
  readonly isOn: boolean;
  /** Producers it is running for now. */
  readonly running: number;
}

const SAVED = `SELECT id, draft, draft_by AS "draftBy", tested_at IS NOT NULL AS tested, live, version, is_on AS "isOn",
    (SELECT count(*)::int FROM workflow_run r WHERE r.workflow_id = w.id AND r.finished_at IS NULL) AS running
  FROM workflow w`;

export const listWorkflows = (ctx: Ctx): Promise<SavedWorkflow[]> =>
  ctx.tx.query<SavedWorkflow>(`${SAVED} ORDER BY created_at`);

const one = async (ctx: Ctx, id: string): Promise<SavedWorkflow> => {
  const [row] = await ctx.tx.query<SavedWorkflow>(`${SAVED} WHERE id = $1 FOR UPDATE OF w`, [id]);
  if (!row) throw notFound('That workflow');
  return row;
};

export const createWorkflow = async (ctx: Ctx, template: number | null): Promise<string> => {
  const start = template === null ? null : TEMPLATES[template];
  if (template !== null && !start) throw notFound('That template');
  const draft: Workflow = start ?? {
    name: 'New workflow',
    trigger: 'APPROVED',
    lines: [],
    who: 'EVERYONE',
    stops: 'NOTHING',
    steps: [
      {
        key: 'first',
        kind: 'TASK',
        label: 'First step',
        help: '',
        ownerId: null,
        dueInDays: 2,
        after: [],
        when: 'ALWAYS',
      },
    ],
  };
  const [row] = await ctx.tx.query<{ id: string }>(
    'INSERT INTO workflow (draft, draft_by) VALUES ($1, $2) RETURNING id',
    [JSON.stringify(draft), ctx.actor.name],
  );
  return row?.id ?? '';
};

/** Saving a draft changes nothing that runs, and asks for a new test. */
export const saveWorkflowDraft = async (ctx: Ctx, id: string, draft: Workflow): Promise<void> => {
  await one(ctx, id);
  for (const { ownerId } of draft.steps) {
    if (!ownerId) continue;
    const [owner] = await ctx.tx.query(
      "SELECT 1 FROM app_user WHERE id = $1 AND role = 'OPERATIONS'",
      [ownerId],
    );
    if (!owner) throw notFound('One of the owners');
  }
  await ctx.tx.query(
    'UPDATE workflow SET draft = $2, draft_by = $3, tested_at = NULL WHERE id = $1',
    [id, JSON.stringify(draft), ctx.actor.name],
  );
};

const factsFor = async (ctx: Ctx, partyId: string): Promise<Record<Condition, boolean>> => {
  const [facts] = await ctx.tx.query<Record<Exclude<Condition, 'ALWAYS'>, boolean>>(
    `SELECT EXISTS (SELECT 1 FROM onboarding_disclosure d JOIN onboarding_case c ON c.id = d.case_id
              WHERE c.party_id = p.id AND d.answer) AS "DISCLOSED",
            EXISTS (SELECT 1 FROM advance_account a WHERE a.party_id = p.id
              AND a.advanced - a.repaid - a.recovered - a.written_off > 0) AS "OWES_MONEY",
            EXISTS (SELECT 1 FROM hierarchy_link h WHERE h.upper_id = p.id AND (h.effective_to IS NULL OR h.effective_to >= $2)) AS "HAS_TEAM",
            p.kind = 'BUSINESS' AS "IS_AGENCY"
     FROM party p WHERE p.id = $1`,
    [partyId, ctx.today],
  );
  if (!facts) throw notFound('That producer');
  return { ALWAYS: true, ...facts };
};

export interface TestedStep extends PlannedStep {
  readonly owner: string | null;
  readonly why: string;
}

/** Shows what would happen for one real producer. Nothing is saved, opened or sent. */
export const testWorkflow = async (
  ctx: Ctx,
  id: string,
  partyId: string,
): Promise<{
  readonly starts: boolean;
  readonly because: string;
  readonly steps: TestedStep[];
}> => {
  const row = await one(ctx, id);
  if (!row.draft) throw conflict('There is no draft to test.');
  const draft = workflowSchema.parse(row.draft);
  const reason = await whyNot(ctx, draft, partyId);
  const people = new Map(
    (await ctx.tx.query<{ id: string; name: string }>('SELECT id, name FROM app_user')).map(
      (user) => [user.id, user.name],
    ),
  );
  const steps = planWorkflow(draft, await factsFor(ctx, partyId), ctx.today);
  await ctx.tx.query('UPDATE workflow SET tested_at = now() WHERE id = $1', [id]);
  return {
    starts: reason === null,
    because: reason ?? 'It starts for this producer.',
    steps: steps.map((step) => ({
      ...step,
      owner: step.ownerId ? (people.get(step.ownerId) ?? null) : null,
      why: step.needed
        ? ''
        : `Not needed: ${CONDITIONS[draft.steps.find((item) => item.key === step.key)?.when ?? 'ALWAYS'].toLowerCase()}`,
    })),
  };
};

export const publishWorkflow = async (ctx: Ctx, id: string): Promise<void> => {
  const row = await one(ctx, id);
  if (!row.draft) throw conflict('There is nothing new to put live.');
  if (!row.tested) throw conflict('Test it on a producer first.');
  const draft = workflowSchema.parse(row.draft);
  const stopsPay = draft.stops === 'PAY' || row.live?.stops === 'PAY';
  if (stopsPay && (ctx.via === 'AGENT' || row.draftBy === ctx.actor.name))
    throw forbidden('This can stop pay, so someone else must put it live.');
  await ctx.tx.query(
    `UPDATE workflow SET live = draft, draft = NULL, draft_by = NULL, tested_at = NULL,
       version = version + 1, is_on = true WHERE id = $1`,
    [id],
  );
  await audit(ctx, {
    action: 'WORKFLOW_LIVE',
    subject: ['workflow', id],
    summary: `${draft.name}, version ${row.version + 1}`,
    before: row.live,
    after: draft,
  });
};

export const switchWorkflow = async (ctx: Ctx, id: string, on: boolean): Promise<void> => {
  const row = await one(ctx, id);
  if (!row.live) throw conflict('Put it live first.');
  if (row.live.stops === 'PAY' && ctx.via === 'AGENT')
    throw forbidden('A person decides what can stop pay.');
  await ctx.tx.query('UPDATE workflow SET is_on = $2 WHERE id = $1', [id, on]);
  await audit(ctx, {
    action: on ? 'WORKFLOW_ON' : 'WORKFLOW_OFF',
    subject: ['workflow', id],
    summary: `${row.live.name} switched ${on ? 'on' : 'off'}`,
  });
};

export const deleteWorkflow = async (ctx: Ctx, id: string): Promise<void> => {
  const row = await one(ctx, id);
  if (row.live)
    // What ran under it stays readable, so a live one is switched off and only its draft goes.
    await ctx.tx.query(
      'UPDATE workflow SET draft = NULL, draft_by = NULL, tested_at = NULL WHERE id = $1',
      [id],
    );
  else await ctx.tx.query('DELETE FROM workflow WHERE id = $1', [id]);
};

/** Null when the workflow is for this producer, otherwise the reason in words. */
const whyNot = async (ctx: Ctx, workflow: Workflow, partyId: string): Promise<string | null> => {
  const [party] = await ctx.tx.query<{ kind: string; lines: string[] }>(
    `SELECT kind, ARRAY(SELECT DISTINCT product_line FROM plan_assignment WHERE party_id = p.id
              AND (effective_to IS NULL OR effective_to >= $2)
            UNION SELECT unnest(requested_lines) FROM onboarding_case WHERE party_id = p.id AND status <> 'DECLINED') AS lines
     FROM party p WHERE id = $1`,
    [partyId, ctx.today],
  );
  if (!party) throw notFound('That producer');
  if (workflow.who !== 'EVERYONE' && workflow.who !== party.kind)
    return workflow.who === 'PERSON' ? 'It is only for people.' : 'It is only for agencies.';
  if (workflow.lines.length > 0 && !workflow.lines.some((line) => party.lines.includes(line)))
    return 'They do not sell any of its product lines.';
  return null;
};

/** Starts every live workflow that listens for this. A producer has each one open only once. */
export const startWorkflows = async (
  ctx: Ctx,
  ports: Ports,
  trigger: Trigger,
  partyId: string,
): Promise<void> => {
  const rows = await ctx.tx.query<{ id: string; live: Workflow; version: number }>(
    "SELECT id, live, version FROM workflow WHERE is_on AND live->>'trigger' = $1 ORDER BY created_at",
    [trigger],
  );
  for (const row of rows) {
    if ((await whyNot(ctx, row.live, partyId)) !== null) continue;
    const [run] = await ctx.tx.query<{ id: string }>(
      `INSERT INTO workflow_run (workflow_id, party_id, definition, version) VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id, workflow_id, party_id) WHERE finished_at IS NULL DO NOTHING RETURNING id`,
      [row.id, partyId, JSON.stringify(row.live), row.version],
    );
    if (!run) continue;
    for (const [position, step] of (orderOf(row.live.steps) ?? []).entries())
      await ctx.tx.query(
        'INSERT INTO workflow_task (run_id, step_key, position) VALUES ($1, $2, $3)',
        [run.id, step.key, position],
      );
    await audit(ctx, {
      action: 'WORKFLOW_STARTED',
      subject: ['party', partyId],
      summary: row.live.name,
    });
    await moveOn(ctx, ports, run.id);
  }
};

interface TaskRow {
  readonly id: string;
  readonly step_key: string;
  readonly status: 'WAITING' | 'OPEN' | 'DONE' | 'SKIPPED';
}

/** Opens every step whose turn has come, and ends the run when none is left. */
const moveOn = async (ctx: Ctx, ports: Ports, runId: string): Promise<void> => {
  const [run] = await ctx.tx.query<{ party_id: string; name: string; definition: Workflow }>(
    `SELECT r.party_id, p.name, r.definition FROM workflow_run r JOIN party p ON p.id = r.party_id
     WHERE r.id = $1 FOR UPDATE OF r`,
    [runId],
  );
  if (!run) throw notFound('That workflow');
  const facts = await factsFor(ctx, run.party_id);
  const tasks = await ctx.tx.query<TaskRow>(
    'SELECT id, step_key, status FROM workflow_task WHERE run_id = $1 ORDER BY position',
    [runId],
  );
  const finished = new Set(
    tasks
      .filter((item) => item.status === 'DONE' || item.status === 'SKIPPED')
      .map((item) => item.step_key),
  );
  let open = tasks.filter((item) => item.status === 'OPEN').length;
  // Rows are in order, so one pass is enough even when several steps finish by themselves.
  for (const item of tasks) {
    if (item.status !== 'WAITING') continue;
    const step = run.definition.steps.find(({ key }) => key === item.step_key);
    if (!step?.after.every((key) => finished.has(key))) continue;
    if (!facts[step.when]) {
      await settle(ctx, item.id, 'SKIPPED', `Not needed. ${CONDITIONS[step.when]}.`);
      finished.add(step.key);
    } else if (step.kind === 'EMAIL') {
      const sent = await sendMessage(ctx, ports, {
        partyId: run.party_id,
        subject: step.label,
        body: step.help,
      });
      await settle(ctx, item.id, 'DONE', sent ? 'Email sent.' : 'No email address is on file.');
      finished.add(step.key);
    } else {
      const dueOn = addDays(ctx.today, step.dueInDays);
      await ctx.tx.query("UPDATE workflow_task SET status = 'OPEN', due_on = $2 WHERE id = $1", [
        item.id,
        dueOn,
      ]);
      await openWorkItem(ctx, {
        type: 'WORKFLOW_STEP',
        title: `${step.label}: ${run.name}`,
        detail: `${run.definition.name}. ${step.help}`.trim(),
        subject: ['workflow_task', item.id],
        dueInDays: step.dueInDays,
        blocksProducer: run.definition.stops !== 'NOTHING',
        ...(step.ownerId ? { ownerId: step.ownerId } : {}),
      });
      open += 1;
    }
  }
  if (open > 0) return;
  await ctx.tx.query('UPDATE workflow_run SET finished_at = now() WHERE id = $1', [runId]);
  await audit(ctx, {
    action: 'WORKFLOW_FINISHED',
    subject: ['party', run.party_id],
    summary: run.definition.name,
  });
  if (run.definition.stops === 'APPROVAL') await advanceCase(ctx, ports, run.party_id);
};

const settle = async (
  ctx: Ctx,
  taskId: string,
  status: 'DONE' | 'SKIPPED',
  note: string,
): Promise<void> => {
  await ctx.tx.query(
    'UPDATE workflow_task SET status = $2, note = $3, done_by = $4, done_at = now() WHERE id = $1',
    [taskId, status, note, status === 'DONE' ? ctx.actor.name : null],
  );
};

export const finishStep = async (
  ctx: Ctx,
  ports: Ports,
  taskId: string,
  note: string,
): Promise<void> => {
  const [item] = await ctx.tx.query<{ run_id: string; status: string; stops: string }>(
    `SELECT t.run_id, t.status, r.definition->>'stops' AS stops FROM workflow_task t JOIN workflow_run r ON r.id = t.run_id
     WHERE t.id = $1 FOR UPDATE OF t`,
    [taskId],
  );
  if (!item) throw notFound('That step');
  if (item.status !== 'OPEN') throw conflict('This step is not open.');
  if (item.stops !== 'NOTHING' && ctx.via === 'AGENT')
    throw forbidden('A person finishes steps that hold back pay or an approval.');
  await settle(ctx, taskId, 'DONE', note);
  await closeWorkItem(ctx, 'WORKFLOW_STEP', taskId, 'Done');
  await moveOn(ctx, ports, item.run_id);
};

/** Names of open workflows that stop this, for a hold reason or a refusal. */
export const openWorkflows = async (
  ctx: Ctx,
  partyId: string,
  stops: 'APPROVAL' | 'PAY',
): Promise<string[]> =>
  (
    await ctx.tx.query<{ name: string }>(
      `SELECT definition->>'name' AS name FROM workflow_run
       WHERE party_id = $1 AND finished_at IS NULL AND definition->>'stops' = $2 ORDER BY 1`,
      [partyId, stops],
    )
  ).map((row) => row.name);

export interface RunView {
  readonly id: string;
  readonly name: string;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly steps: {
    readonly id: string;
    readonly label: string;
    readonly status: TaskRow['status'];
    readonly owner: string | null;
    readonly dueOn: IsoDate | null;
    readonly note: string;
    readonly doneBy: string | null;
    readonly doneAt: string | null;
  }[];
}

export const listRunsOf = (ctx: Ctx, partyId: string): Promise<RunView[]> =>
  ctx.tx.query<RunView>(
    `SELECT r.id, r.definition->>'name' AS name, r.started_at::text AS "startedAt", r.finished_at::text AS "finishedAt",
       (SELECT jsonb_agg(jsonb_build_object('id', t.id, 'label', s.step->>'label', 'status', t.status, 'owner', u.name,
            'dueOn', t.due_on, 'note', t.note, 'doneBy', t.done_by, 'doneAt', t.done_at::text) ORDER BY t.position)
        FROM workflow_task t
        JOIN LATERAL (SELECT step FROM jsonb_array_elements(r.definition->'steps') AS step WHERE step->>'key' = t.step_key) s ON true
        LEFT JOIN work_item w ON w.type = 'WORKFLOW_STEP' AND w.subject_id = t.id AND w.status = 'OPEN'
        LEFT JOIN app_user u ON u.id = w.assignee_id
        WHERE t.run_id = r.id) AS steps
     FROM workflow_run r WHERE r.party_id = $1 ORDER BY r.started_at DESC LIMIT 50`,
    [partyId],
  );

/** One line for a task's own page: where it sits in its workflow. */
export const stepEvidence = async (ctx: Ctx, taskId: string) => {
  const [row] = await ctx.tx.query<{ run_id: string; party_id: string }>(
    'SELECT t.run_id, r.party_id FROM workflow_task t JOIN workflow_run r ON r.id = t.run_id WHERE t.id = $1',
    [taskId],
  );
  if (!row) return null;
  const run = (await listRunsOf(ctx, row.party_id)).find((item) => item.id === row.run_id);
  return {
    partyId: row.party_id,
    facts: (run?.steps ?? []).map((step) => ({
      label: step.label,
      value:
        step.status === 'DONE'
          ? `Done${step.doneBy ? ` by ${step.doneBy}` : ''}${step.note ? `. ${step.note}` : ''}`
          : step.status === 'SKIPPED'
            ? step.note
            : step.status === 'OPEN'
              ? `Open, due ${step.dueOn ? formatDate(step.dueOn) : ''}`
              : 'Waits for the steps before it',
    })),
  };
};
