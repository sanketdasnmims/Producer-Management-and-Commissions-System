import { type IsoDate, addDays } from '@pmc/domain';
import { z } from 'zod';

export const TRIGGERS = {
  APPLICATION: 'An application is sent in',
  APPROVED: 'A producer is approved',
  CONTRACT_CHANGED: 'Contract terms change',
  MOVED: 'A producer moves to another upline',
  BANK_CHANGED: 'A bank account changes',
  LEAVING: 'A contract is ending',
} as const;
export type Trigger = keyof typeof TRIGGERS;

/** When a person is needed. Otherwise the step finishes by itself and says why. */
export const CONDITIONS = {
  ALWAYS: 'Always',
  DISCLOSED: 'Only after a yes to a background question',
  OWES_MONEY: 'Only when they owe an advance',
  HAS_TEAM: 'Only when others are below them',
  IS_AGENCY: 'Only for an agency',
} as const;
export type Condition = keyof typeof CONDITIONS;

const text = (most: number) => z.string().trim().max(most);

const stepSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,40}$/),
  kind: z.enum(['TASK', 'EMAIL']),
  label: text(80).min(2, 'Give each step a name.'),
  /** What to do, or the text of the email. */
  help: text(1000).default(''),
  /** Null gives it to whoever has the least open work. */
  ownerId: z.uuid().nullable().default(null),
  dueInDays: z.number().int().min(0).max(365).default(2),
  /** Steps that must finish first. Steps with the same list run at the same time. */
  after: z.array(z.string()).max(30).default([]),
  when: z.enum(Object.keys(CONDITIONS) as [Condition, ...Condition[]]).default('ALWAYS'),
});

export const workflowSchema = z
  .object({
    name: text(80).min(2, 'Give the workflow a name.'),
    trigger: z.enum(Object.keys(TRIGGERS) as [Trigger, ...Trigger[]]),
    /** Empty means every line. */
    lines: z.array(z.enum(['PC', 'LIFE', 'ANNUITY', 'GROUP'])).default([]),
    who: z.enum(['EVERYONE', 'PERSON', 'BUSINESS']).default('EVERYONE'),
    /** What waits until every step is finished. */
    stops: z.enum(['NOTHING', 'APPROVAL', 'PAY']).default('NOTHING'),
    steps: z.array(stepSchema).min(1, 'Add at least one step.').max(30),
  })
  .superRefine((workflow, issues) => {
    const say = (message: string): void => issues.addIssue({ code: 'custom', message });
    const keys = new Set(workflow.steps.map((step) => step.key));
    if (keys.size !== workflow.steps.length) say('Two steps have the same key.');
    if (workflow.stops === 'APPROVAL' && workflow.trigger !== 'APPLICATION')
      say('Only work on an application can stop its approval.');
    if (workflow.steps.some((step) => step.kind === 'EMAIL' && step.help.length < 3))
      say('Write the text of each email.');
    if (workflow.steps.some((step) => step.after.some((key) => !keys.has(key))))
      say('A step waits for one that is not here.');
    else if (orderOf(workflow.steps) === null) say('Two steps wait for each other.');
  });

export type Workflow = z.infer<typeof workflowSchema>;
export type WorkflowStep = Workflow['steps'][number];

/** Every step after the ones it waits for. Null when steps wait in a circle. */
export const orderOf = <T extends { readonly key: string; readonly after: readonly string[] }>(
  steps: readonly T[],
): T[] | null => {
  const order: T[] = [];
  const placed = new Set<string>();
  while (order.length < steps.length) {
    const ready = steps.filter(
      (step) => !placed.has(step.key) && step.after.every((key) => placed.has(key)),
    );
    if (ready.length === 0) return null;
    for (const step of ready) {
      order.push(step);
      placed.add(step.key);
    }
  }
  return order;
};

export interface PlannedStep {
  readonly key: string;
  readonly label: string;
  readonly kind: WorkflowStep['kind'];
  readonly needed: boolean;
  readonly startsOn: IsoDate;
  readonly dueOn: IsoDate;
  readonly ownerId: string | null;
}

/** What would happen for one producer, if every step were finished on its due date. */
export const planWorkflow = (
  workflow: Workflow,
  facts: Readonly<Record<Condition, boolean>>,
  today: IsoDate,
): PlannedStep[] => {
  const ends = new Map<string, IsoDate>();
  return (orderOf(workflow.steps) ?? []).map((step) => {
    const startsOn = step.after
      .map((key) => ends.get(key) ?? today)
      .reduce((latest, date) => (date > latest ? date : latest), today);
    const needed = facts[step.when];
    const dueOn = needed && step.kind === 'TASK' ? addDays(startsOn, step.dueInDays) : startsOn;
    ends.set(step.key, dueOn);
    return {
      key: step.key,
      label: step.label,
      kind: step.kind,
      needed,
      startsOn,
      dueOn,
      ownerId: step.ownerId,
    };
  });
};

const task = (key: string, label: string, help: string, more: Partial<WorkflowStep> = {}) => ({
  key,
  kind: 'TASK' as const,
  label,
  help,
  ownerId: null,
  dueInDays: 2,
  after: [],
  when: 'ALWAYS' as const,
  ...more,
});

/** Starting points. Each is copied into a draft, so changing one never changes another carrier's. */
export const TEMPLATES: readonly Workflow[] = [
  {
    name: 'Review before approval',
    trigger: 'APPLICATION',
    lines: [],
    who: 'EVERYONE',
    stops: 'APPROVAL',
    steps: [
      task('contract', 'Check the contract terms', 'Compare the level and upline with the offer.'),
      task('answers', 'Read the background answers', 'Decide if the explanation is enough.', {
        when: 'DISCLOSED',
      }),
      task('sign_off', 'Manager signs off', 'Read both results, then finish this step.', {
        after: ['contract', 'answers'],
        dueInDays: 1,
      }),
    ],
  },
  {
    name: 'Welcome a new producer',
    trigger: 'APPROVED',
    lines: [],
    who: 'EVERYONE',
    stops: 'NOTHING',
    steps: [
      {
        ...task('welcome', 'Welcome email', ''),
        kind: 'EMAIL',
        help: 'Welcome. Your sales contact calls you this week. Sign in to see where you can sell.',
      },
      task('call', 'Call to introduce their sales contact', '', { dueInDays: 5 }),
      task('first_sale', 'Check in after 30 days', 'Ask how the first sales went.', {
        after: ['call'],
        dueInDays: 30,
      }),
    ],
  },
  {
    name: 'Confirm a bank change by phone',
    trigger: 'BANK_CHANGED',
    lines: [],
    who: 'EVERYONE',
    stops: 'PAY',
    steps: [
      task(
        'call',
        'Call the producer on the number on file',
        'Ask them to confirm the last four digits. Do not use a number from the request.',
        { dueInDays: 1 },
      ),
    ],
  },
  {
    name: 'After a move',
    trigger: 'MOVED',
    lines: [],
    who: 'EVERYONE',
    stops: 'NOTHING',
    steps: [
      task('new_upline', 'Tell the new upline', ''),
      task('team', 'Tell the producers below them', '', { when: 'HAS_TEAM' }),
    ],
  },
  {
    name: 'Leaving checklist',
    trigger: 'LEAVING',
    lines: [],
    who: 'EVERYONE',
    stops: 'NOTHING',
    steps: [
      task('customers', 'Decide who looks after their customers', ''),
      task('debt', 'Agree how they repay what they owe', '', { when: 'OWES_MONEY' }),
      task('close', 'Confirm everything is closed', '', { after: ['customers', 'debt'] }),
    ],
  },
];
