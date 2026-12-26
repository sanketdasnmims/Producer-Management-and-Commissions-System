import { type IsoDate, addDays, addMonths, dec, formatDate, formatMoney } from '@pmc/domain';
import type { Ctx } from './context.js';
import { evidenceFor } from './evidence.js';
import { listExpiries } from './expiries.js';
import { listDebts, listHeld } from './records.js';
import { listRuns } from './runs.js';
import { type WorkItemType, listWorkItems } from './work-items.js';

export type Difficulty = 'EASY' | 'MEDIUM' | 'HARD';
export type Urgency = 'LATE' | 'NOW' | 'SOON' | 'LATER';
export const SORTS = ['IMPORTANCE', 'DIFFICULTY', 'MONEY', 'URGENCY'] as const;
export type Sort = (typeof SORTS)[number];

/** One thing that needs someone, whether or not it is a task yet. */
export interface Priority {
  /** Kind and id, so the same thing keeps its place. */
  readonly key: string;
  readonly kind: WorkItemType | 'DEBT' | 'EXPIRY' | 'RUN' | 'HELD';
  readonly subjectId: string;
  readonly taskId: string | null;
  readonly title: string;
  readonly detail: string;
  /** Why it ranks where it does, most telling first. */
  readonly reasons: readonly string[];
  readonly money: string;
  readonly dueOn: IsoDate | null;
  readonly urgency: Urgency;
  readonly difficulty: Difficulty;
  readonly score: number;
  readonly assignee: string | null;
  readonly restricted: boolean;
  readonly path: string;
}

/** How the three parts add up to one score. Shown on the page, so nobody has to guess. */
export const WEIGHTS = { urgency: 40, money: 35, difficulty: 25 } as const;

/** Steps a kind of work takes, and what makes it more than one press of a button. */
const EFFORT: Partial<Record<WorkItemType, readonly [points: number, why: string]>> = {
  COMPLIANCE_REVIEW: [4, 'A decision about a person, with notices and waiting times set by law'],
  DISPUTE: [3, 'The figures have to be checked before anyone answers'],
  ONBOARDING_REVIEW: [3, 'The whole application has to be read'],
  LICENSE_LOST: [3, 'Sales, pay and appointments in that state may be affected'],
  SUSPENSE: [2, 'The right policy has to be found first'],
  EVENT_CONFLICT: [2, 'Two records say different things'],
  SYNC_FAILED: [2, 'Someone has to find out why the license source does not know them'],
  DOCUMENT: [2, 'Someone has to look at the file'],
  INSURANCE_REVIEW: [2, 'Someone has to look at the certificate'],
  SIGNATURE_REVIEW: [2, 'Someone has to judge the signature'],
  PAYEE_REVIEW: [2, 'Someone has to confirm who gets the money'],
  RECOVERY_APPROVAL: [2, 'It needs a second person'],
  AGREEMENT_APPROVAL: [2, 'It needs a second person'],
  BONUS_EXCEPTION: [2, 'It needs a second person'],
  PROFIT_APPROVAL: [2, 'It needs a second person'],
};
const MOST_CHECKED = 40;

const hard = (points: number): Difficulty =>
  points >= 4 ? 'HARD' : points >= 2 ? 'MEDIUM' : 'EASY';

const urgent = (due: IsoDate | null, today: IsoDate): readonly [points: number, level: Urgency] => {
  if (due === null) return [20, 'LATER'];
  if (due < today) return [100, 'LATE'];
  if (due <= addDays(today, 1)) return [85, 'NOW'];
  if (due <= addDays(today, 7)) return [60, 'SOON'];
  if (due <= addDays(today, 30)) return [35, 'SOON'];
  return [15, 'LATER'];
};

const BANDS = [
  [10_000, 100],
  [5_000, 85],
  [1_000, 65],
  [250, 40],
  [0.01, 20],
] as const;
const worth = (amount: string): number =>
  BANDS.find(([from]) => dec(amount).abs().greaterThanOrEqualTo(from))?.[1] ?? 0;

interface Raw extends Omit<Priority, 'reasons' | 'urgency' | 'difficulty' | 'score'> {
  readonly points: number;
  readonly blocks: boolean;
  /** Why it is hard, then anything else worth saying. */
  readonly because: readonly string[];
  readonly moneyIs: string;
  /** What the money counts for, when it is not money that waits. */
  readonly counts?: string;
}

const ranked = (
  raw: Raw,
  today: IsoDate,
): Priority & { readonly parts: Record<string, number>; readonly counts: string } => {
  const { points, blocks, because, moneyIs, counts = raw.money, ...item } = raw;
  const [soon, urgency] = urgent(item.dueOn, today);
  const parts = {
    urgency: Math.min(100, soon + (blocks ? 15 : 0)),
    money: worth(counts),
    difficulty: Math.min(points, 5) * 20,
  };
  return {
    ...item,
    parts,
    counts,
    urgency,
    difficulty: hard(points),
    score: Math.round(
      (parts.urgency * WEIGHTS.urgency +
        parts.money * WEIGHTS.money +
        parts.difficulty * WEIGHTS.difficulty) /
        100,
    ),
    reasons: [
      ...(item.dueOn === null
        ? []
        : [
            urgency === 'LATE'
              ? `Overdue since ${formatDate(item.dueOn)}`
              : `${item.kind === 'EXPIRY' ? 'Ends' : 'Due'} ${formatDate(item.dueOn)}`,
          ]),
      ...(dec(item.money).isZero() ? [] : [`${formatMoney(dec(item.money).abs())} ${moneyIs}`]),
      ...(blocks ? ['A producer cannot sell until this is done'] : []),
      ...because,
    ],
  };
};

const EXPIRY_NAMES = {
  LICENSE: 'license',
  APPOINTMENT: 'appointment',
  INSURANCE: 'E&O cover',
  DOCUMENT: 'document',
} as const;

/** What a producer sold in the last year, by state, so an ending license shows what is at stake. */
const soldByState = async (ctx: Ctx, ids: readonly string[]): Promise<Map<string, string>> =>
  new Map(
    (
      await ctx.tx.query<{ key: string; premium: string }>(
        `SELECT s.party_id || ':' || coalesce(y.state, '') AS key,
                sum(y.annual_premium * s.credit_pct / 100)::numeric(14,2)::text AS premium
         FROM policy_seller s JOIN policy y ON y.id = s.policy_id
         WHERE s.party_id = ANY($1) AND y.sale_date > $2 GROUP BY GROUPING SETS ((s.party_id, y.state), (s.party_id))`,
        [ids, addMonths(ctx.today, -12)],
      )
    ).map((row) => [row.key, row.premium]),
  );

/**
 * Everything that needs someone, in one list: tasks, held pay no task covers, debts only other pay
 * can repay, licenses about to end and payment runs that wait. Fixed rules rank it, so the same
 * facts always give the same order, with or without a language model.
 */
export const listPriorities = async (ctx: Ctx, sort: Sort = 'IMPORTANCE'): Promise<Priority[]> => {
  const { today } = ctx;
  const raw: Raw[] = [];
  const tasks = await listWorkItems(ctx);
  for (const [index, task] of tasks.entries()) {
    const [points, why] = EFFORT[task.type] ?? [1, ''];
    // What still blocks held pay is what makes it easy or hard.
    const blockers =
      task.type === 'HELD_COMMISSION' && index < MOST_CHECKED
        ? (await evidenceFor(ctx, task.id)).blockers
        : [];
    raw.push({
      key: `${task.type}:${task.subjectId}`,
      kind: task.type,
      subjectId: task.subjectId,
      taskId: task.id,
      title: task.title,
      detail: task.detail,
      money: task.amount,
      moneyIs: 'is waiting',
      dueOn: task.dueOn,
      assignee: task.assignee,
      restricted: task.restricted,
      path: `/production/tasks?open=${task.id}`,
      points: points + blockers.length,
      blocks: task.blocksProducer,
      because:
        blockers.length > 0
          ? [
              blockers.length === 1
                ? `Blocked by one thing: ${blockers[0]?.text ?? ''}`
                : `${blockers.length} things still block it`,
            ]
          : why
            ? [why]
            : [],
    });
  }
  const covered = new Set(raw.map((item) => item.key));
  for (const held of await listHeld(ctx)) {
    if (covered.has(`HELD_COMMISSION:${held.policyId}`)) continue;
    raw.push({
      key: `HELD:${held.policyId}`,
      kind: 'HELD',
      subjectId: held.policyId,
      taskId: null,
      title: `Commission held on ${held.number}`,
      detail: held.reasons.join(' '),
      money: held.amount,
      moneyIs: 'is held, and no task covers it',
      dueOn: null,
      assignee: null,
      restricted: false,
      path: `/production/policies/${held.policyId}`,
      points: 1 + held.reasons.length,
      blocks: false,
      because: held.reasons,
    });
  }
  for (const debt of await listDebts(ctx)) {
    if (dec(debt.unsecured).isZero()) continue;
    raw.push({
      key: `DEBT:${debt.id}`,
      kind: 'DEBT',
      subjectId: debt.id,
      taskId: null,
      title: `${debt.name} owes for policies that ended`,
      detail: `${formatMoney(debt.owed)} owed in all, the oldest for ${debt.oldestDays} days.`,
      money: debt.unsecured,
      moneyIs: 'can only come back from other pay',
      dueOn: null,
      assignee: null,
      restricted: false,
      path: `/production/producers/${debt.id}/pay/advances`,
      points: 4,
      blocks: false,
      because: [
        ...(debt.oldestDays > 90 ? [`Oldest debt is ${debt.oldestDays} days old`] : []),
        'A change to how it is repaid needs a second person',
      ],
    });
  }
  const ending = (await listExpiries(ctx, { days: 90 })).filter(
    (row) => row.kind === 'LICENSE' || row.kind === 'INSURANCE',
  );
  const sold = await soldByState(ctx, [...new Set(ending.map((row) => row.partyId))]);
  const places = new Map(
    ending.map((row) => [`${row.kind}:${row.partyId}:${row.state ?? ''}`, row]),
  );
  for (const [key, row] of places) {
    const premium = sold.get(`${row.partyId}:${row.state ?? ''}`) ?? '0';
    raw.push({
      key: `EXPIRY:${key}`,
      kind: 'EXPIRY',
      subjectId: row.partyId,
      taskId: null,
      title: `${row.partyName}: ${row.state ? `${row.state} ` : ''}${EXPIRY_NAMES[row.kind]} ends`,
      detail: 'After that day they cannot sell there, and pay on new sales is held.',
      money: premium,
      // Premium is not pay. About a tenth of it is what the producer would miss.
      counts: dec(premium).dividedBy(10).toFixed(2),
      moneyIs: `of premium ${row.state ? `there ` : ''}in the last year is at stake`,
      dueOn: row.expiresOn,
      assignee: null,
      restricted: false,
      path: `/production/producers/${row.partyId}/compliance`,
      points: 2,
      blocks: false,
      because: ['Only the producer can renew it'],
    });
  }
  for (const run of (await listRuns(ctx)).filter((item) => item.status !== 'PAID')) {
    raw.push({
      key: `RUN:${run.id}`,
      kind: 'RUN',
      subjectId: run.id,
      taskId: null,
      title: `Payment run to ${formatDate(run.periodEnd)} is not paid`,
      detail: `${run.people} people wait for it.`,
      money: run.paid,
      moneyIs: `waits for ${run.people} people`,
      dueOn: run.periodEnd,
      assignee: null,
      restricted: false,
      path: `/production/runs/${run.id}`,
      points: 2 + (run.unusual > 0 ? 1 : 0),
      blocks: false,
      because: [
        run.status === 'PREPARED'
          ? 'It needs approval by a second person'
          : 'It is approved and can be paid',
        ...(run.unusual > 0 ? [`${run.unusual} unusual payments to check`] : []),
      ],
    });
  }
  const by = { IMPORTANCE: 'score', DIFFICULTY: 'difficulty', MONEY: 'money', URGENCY: 'urgency' }[
    sort
  ];
  return raw
    .map((item) => ranked(item, today))
    .sort((a, b) => {
      if (sort === 'MONEY') {
        const more = dec(b.counts).abs().comparedTo(dec(a.counts).abs());
        if (more !== 0) return more;
      }
      return (
        (b.parts[by] ?? 0) - (a.parts[by] ?? 0) || b.score - a.score || a.key.localeCompare(b.key)
      );
    })
    .map(({ parts: _, counts: _counts, ...item }) => item);
};
