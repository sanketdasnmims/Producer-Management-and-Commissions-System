import { z } from 'zod';
import { conflict, invalid, notFound } from '../http/errors.js';
import { type Ctx, audit } from './context.js';

const label = z.string().trim().min(1, 'Give it a name.').max(60);

export const PAGE_KEYS = [
  'home',
  'pay',
  'business',
  'credentials',
  'documents',
  'team',
  'questions',
  'details',
] as const;
export const WIDGET_KEYS = [
  'alerts',
  'nextPay',
  'bonus',
  'clearance',
  'recentPay',
  'production',
] as const;
export const STATEMENT_KEYS = ['opening', 'activity', 'paid', 'closing', 'note'] as const;
/** The steps every application has. Locked ones cannot be hidden, because clearance needs them. */
export const STEP_KEYS = [
  'licenses',
  'consent',
  'checks',
  'insurance',
  'training',
  'signature',
] as const;
const LOCKED_STEPS: ReadonlySet<string> = new Set(['licenses', 'consent', 'checks']);

const every = <T extends string>(keys: readonly T[]) =>
  [
    (items: readonly { readonly key: string }[]): boolean =>
      keys.every((key) => items.filter((item) => item.key === key).length === 1),
    'Something is missing or repeated.',
  ] as const;

/** Everything a carrier can change about its producer portal, as one checked document. */
export const portalSchema = z.object({
  brand: z.object({
    displayName: label,
    color: z.string().regex(/^#[0-9a-f]{6}$/i, 'Use a color like #1d5fd0.'),
    welcome: z.string().trim().max(200),
  }),
  pages: z
    .array(z.object({ key: z.enum(PAGE_KEYS), label, visible: z.boolean() }))
    .refine(...every(PAGE_KEYS))
    .refine((pages) => pages[0]?.key === 'home' && pages[0].visible, 'Home always comes first.'),
  home: z
    .array(
      z.object({ key: z.enum(WIDGET_KEYS), title: label, visible: z.boolean(), wide: z.boolean() }),
    )
    .refine(...every(WIDGET_KEYS)),
  statement: z.object({
    columns: z
      .array(z.object({ key: z.enum(STATEMENT_KEYS), label, visible: z.boolean() }))
      .refine(...every(STATEMENT_KEYS))
      .refine(
        (columns) => columns.some((column) => column.key === 'paid' && column.visible),
        'A statement always shows the amount paid.',
      ),
    footnote: z.string().trim().max(400),
  }),
  onboarding: z.object({
    intro: z.string().trim().max(400),
    steps: z
      .array(
        z.object({
          key: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/),
          kind: z.enum(['BUILT_IN', 'QUESTION']),
          label,
          help: z.string().trim().max(300),
          input: z.enum(['TEXT', 'YES_NO', 'DATE']).nullable(),
          visible: z.boolean(),
        }),
      )
      .max(30)
      .refine(...every(STEP_KEYS))
      .refine(
        (steps) => new Set(steps.map((step) => step.key)).size === steps.length,
        'Two steps have the same key.',
      )
      .refine(
        (steps) => steps.every((step) => step.visible || !LOCKED_STEPS.has(step.key)),
        'Licenses, consent and checks cannot be hidden. No one can be cleared without them.',
      ),
  }),
  assistant: z.object({ enabled: z.boolean(), suggestions: z.array(label).max(6) }),
  support: z.object({
    email: z.union([z.literal(''), z.email('Use a full email address.')]),
    phone: z.string().trim().max(40),
  }),
});

export type PortalSettings = z.infer<typeof portalSchema>;

const step = (
  key: string,
  name: string,
  help: string,
): PortalSettings['onboarding']['steps'][number] => ({
  key,
  kind: 'BUILT_IN',
  label: name,
  help,
  input: null,
  visible: true,
});

export const defaultPortal = (carrier: string): PortalSettings => ({
  brand: { displayName: carrier, color: '#1d5fd0', welcome: 'Welcome back' },
  pages: [
    { key: 'home', label: 'Home', visible: true },
    { key: 'pay', label: 'Pay', visible: true },
    { key: 'business', label: 'Business', visible: true },
    { key: 'credentials', label: 'Where I can sell', visible: true },
    { key: 'documents', label: 'Documents', visible: true },
    { key: 'team', label: 'Team', visible: true },
    { key: 'questions', label: 'Questions', visible: true },
    { key: 'details', label: 'My details', visible: true },
  ],
  home: [
    { key: 'alerts', title: 'Needs attention', visible: true, wide: true },
    { key: 'nextPay', title: 'Next payment', visible: true, wide: false },
    { key: 'bonus', title: 'Bonus progress', visible: true, wide: false },
    { key: 'clearance', title: 'Where you can sell', visible: true, wide: false },
    { key: 'recentPay', title: 'Recent payments', visible: true, wide: false },
    { key: 'production', title: 'Premium sold by month', visible: true, wide: true },
  ],
  statement: {
    columns: [
      { key: 'opening', label: 'Carried in', visible: true },
      { key: 'activity', label: 'Earned less repaid', visible: true },
      { key: 'paid', label: 'Paid', visible: true },
      { key: 'closing', label: 'Carried forward', visible: true },
      { key: 'note', label: 'Note', visible: true },
    ],
    footnote: '',
  },
  onboarding: {
    intro: 'Enter your NPN and email. We find your licenses for you.',
    steps: [
      step('licenses', 'Licenses', 'We check these with NIPR.'),
      step('consent', 'Background check consent', 'Read the disclosure and give your consent.'),
      step('checks', 'Background and sanctions checks', 'We do this one.'),
      step('insurance', 'Errors and omissions cover', 'Upload your certificate and we read it.'),
      step('training', 'Required training', 'Only for the products you chose.'),
      step('signature', 'Contract signature', 'Read and sign your producer contract.'),
    ],
  },
  assistant: {
    enabled: true,
    suggestions: [
      'What will I be paid next?',
      'Where can I sell today?',
      'How close am I to my bonus?',
      'Do I owe any advances?',
    ],
  },
  support: { email: '', phone: '' },
});

/** Settings saved before a page existed get that page at the end, so every old version still opens. */
const complete = (saved: PortalSettings): PortalSettings => ({
  ...saved,
  pages: [
    ...saved.pages,
    ...defaultPortal('').pages.filter((page) => !saved.pages.some(({ key }) => key === page.key)),
  ],
});

const carrierName = async (ctx: Ctx): Promise<string> =>
  (await ctx.tx.query<{ name: string }>('SELECT name FROM tenant'))[0]?.name ?? '';

/** What producers see now. */
export const livePortal = async (ctx: Ctx): Promise<PortalSettings> => {
  const [version] = await ctx.tx.query<{ settings: PortalSettings }>(
    'SELECT settings FROM portal_version ORDER BY number DESC LIMIT 1',
  );
  return version ? complete(version.settings) : defaultPortal(await carrierName(ctx));
};

export interface PortalState {
  readonly draft: PortalSettings;
  readonly live: PortalSettings;
  readonly changed: boolean;
  readonly versions: {
    readonly number: number;
    readonly publishedBy: string;
    readonly publishedAt: string;
  }[];
}

export const portalState = async (ctx: Ctx): Promise<PortalState> => {
  const live = await livePortal(ctx);
  const [draft] = await ctx.tx.query<{ settings: PortalSettings }>(
    'SELECT settings FROM portal_draft',
  );
  return {
    live,
    draft: draft ? complete(draft.settings) : live,
    changed: draft !== undefined,
    versions: await ctx.tx.query(
      `SELECT number, published_by AS "publishedBy", published_at::text AS "publishedAt"
       FROM portal_version ORDER BY number DESC LIMIT 20`,
    ),
  };
};

export const savePortalDraft = async (ctx: Ctx, settings: PortalSettings): Promise<PortalState> => {
  await ctx.tx.query(
    `INSERT INTO portal_draft (settings, saved_by) VALUES ($1, $2)
     ON CONFLICT (tenant_id) DO UPDATE SET settings = EXCLUDED.settings, saved_by = EXCLUDED.saved_by,
       saved_at = now()`,
    [JSON.stringify(settings), ctx.actor.name],
  );
  return portalState(ctx);
};

export const discardPortalDraft = async (ctx: Ctx): Promise<PortalState> => {
  await ctx.tx.query('DELETE FROM portal_draft');
  return portalState(ctx);
};

/** Makes the draft live for every producer at once. Each version is kept, so any can come back. */
export const publishPortal = async (ctx: Ctx): Promise<PortalState> => {
  const [draft] = await ctx.tx.query<{ settings: PortalSettings }>(
    'SELECT settings FROM portal_draft FOR UPDATE',
  );
  if (!draft) throw conflict('There is nothing new to publish.');
  const [created] = await ctx.tx.query<{ id: string; number: number }>(
    `INSERT INTO portal_version (number, settings, published_by)
     SELECT coalesce(max(number), 0) + 1, $1, $2 FROM portal_version RETURNING id, number`,
    [JSON.stringify(portalSchema.parse(complete(draft.settings))), ctx.actor.name],
  );
  await ctx.tx.query('DELETE FROM portal_draft');
  await audit(ctx, {
    action: 'PORTAL_PUBLISHED',
    subject: ['portal_version', created?.id ?? ''],
    summary: `Producer portal, version ${created?.number ?? ''}`,
  });
  return portalState(ctx);
};

/** Puts an earlier version into the draft. Nothing changes for producers until it is published. */
export const restorePortal = async (ctx: Ctx, number: number): Promise<PortalState> => {
  const [version] = await ctx.tx.query<{ settings: PortalSettings }>(
    'SELECT settings FROM portal_version WHERE number = $1',
    [number],
  );
  if (!version) throw notFound('That version');
  return savePortalDraft(ctx, complete(version.settings));
};

/** Checks an answer to a question the carrier added. */
export const checkAnswer = (
  portal: PortalSettings,
  key: string,
  answer: string,
): { readonly label: string } => {
  const question = portal.onboarding.steps.find(
    (item) => item.key === key && item.kind === 'QUESTION' && item.visible,
  );
  if (!question) throw notFound('That question');
  if (question.input === 'YES_NO' && !['Yes', 'No'].includes(answer))
    throw invalid('Answer Yes or No.');
  if (question.input === 'DATE' && !/^\d{4}-\d{2}-\d{2}$/.test(answer))
    throw invalid('Enter a date.');
  return question;
};
