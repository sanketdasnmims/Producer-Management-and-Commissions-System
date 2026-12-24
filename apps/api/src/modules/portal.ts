import { z } from 'zod';
import { conflict, invalid, notFound } from '../http/errors.js';
import { type Ctx, audit } from './context.js';

const label = z.string().trim().min(1, 'Give it a name.').max(60);

export const PAGE_KEYS = [
  'home',
  'pay',
  'business',
  'credentials',
  'contract',
  'documents',
  'team',
  'progress',
  'earnings',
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
  'details',
  'background',
  'consent',
  'checks',
  'insurance',
  'tax',
  'training',
  'payment',
  'signature',
] as const;
const LOCKED_STEPS: ReadonlySet<string> = new Set([
  'licenses',
  'details',
  'consent',
  'checks',
  'insurance',
  'tax',
]);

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
    /** A small PNG or JPEG, kept inside the settings. Empty shows the first letter instead. */
    logo: z
      .string()
      .max(150_000, 'Use a picture under 100 KB.')
      .regex(/^(data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+)?$/, 'Use a PNG or JPEG picture.')
      .default(''),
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
    /** Yes or no questions about the past. A yes always goes to a person. */
    disclosures: z
      .array(
        z.object({
          key: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/),
          text: z.string().trim().min(5).max(400),
          /** Asked instead when an agency applies. Empty uses the same words. */
          agencyText: z.string().trim().max(400).default(''),
          /** Some questions only make sense for a person, or only for an agency. */
          who: z.enum(['EVERYONE', 'PERSON', 'BUSINESS']).default('EVERYONE'),
          /** Empty means every applicant. Otherwise only those who ask for one of these. */
          states: z
            .array(z.string().regex(/^[A-Z]{2}$/))
            .max(60)
            .default([]),
          lines: z.array(z.enum(['PC', 'LIFE', 'ANNUITY', 'GROUP'])).default([]),
          /** A yes also asks when, where and how it ended. */
          followUp: z.boolean().default(true),
        }),
      )
      .max(20)
      .refine(
        (items) => new Set(items.map((item) => item.key)).size === items.length,
        'Two questions have the same key.',
      ),
    steps: z
      .array(
        z.object({
          key: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/),
          kind: z.enum(['BUILT_IN', 'QUESTION']),
          label,
          help: z.string().trim().max(300),
          input: z.enum(['TEXT', 'YES_NO', 'DATE']).nullable(),
          visible: z.boolean(),
          /** Asked only for these lines, and only of people or agencies. Locked steps ignore both. */
          lines: z.array(z.enum(['PC', 'LIFE', 'ANNUITY', 'GROUP'])).default([]),
          who: z.enum(['EVERYONE', 'PERSON', 'BUSINESS']).default('EVERYONE'),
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
        'Licenses, details, consent, checks, cover and the W-9 cannot be hidden. No one can be cleared without them.',
      ),
  }),
  /** FIX-44: whether producers see how they rank, and whether others' names show. */
  progress: z
    .object({ ranking: z.boolean(), names: z.boolean() })
    .default({ ranking: true, names: false }),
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
  lines: [],
  who: 'EVERYONE',
});

export const defaultPortal = (carrier: string): PortalSettings => ({
  brand: { displayName: carrier, color: '#1d5fd0', welcome: 'Welcome back', logo: '' },
  pages: [
    { key: 'home', label: 'Home', visible: true },
    { key: 'pay', label: 'Pay', visible: true },
    { key: 'business', label: 'Business', visible: true },
    { key: 'credentials', label: 'Where I can sell', visible: true },
    { key: 'contract', label: 'My contract', visible: true },
    { key: 'documents', label: 'Documents', visible: true },
    { key: 'team', label: 'Team', visible: true },
    { key: 'progress', label: 'My progress', visible: true },
    { key: 'earnings', label: 'What will I earn?', visible: true },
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
    disclosures: [
      {
        key: 'crime',
        text: 'Have you ever been convicted of a crime, or do you have charges pending?',
        agencyText:
          'Has the agency, or any owner or officer, ever been convicted of a crime or do any have charges pending?',
        who: 'EVERYONE',
        states: [],
        lines: [],
        followUp: true,
      },
      {
        key: 'license',
        text: 'Has a state ever refused, suspended or taken away your insurance license?',
        agencyText:
          'Has a state ever refused, suspended or taken away the agency’s insurance license?',
        who: 'EVERYONE',
        states: [],
        lines: [],
        followUp: true,
      },
      {
        key: 'regulator',
        text: 'Has a regulator ever fined you or taken action against you?',
        agencyText: 'Has a regulator ever fined the agency or taken action against it?',
        who: 'EVERYONE',
        states: [],
        lines: [],
        followUp: true,
      },
      {
        key: 'money',
        text: 'In the last 7 years, have you had a bankruptcy, judgment or unpaid tax lien?',
        agencyText:
          'In the last 7 years, has the agency had a bankruptcy, judgment or unpaid tax lien?',
        who: 'EVERYONE',
        states: [],
        lines: [],
        followUp: true,
      },
    ],
    steps: [
      step('licenses', 'Licenses', 'We check these with NIPR.'),
      step('details', 'Your details', 'We fill in what we can find.'),
      step(
        'background',
        'Background questions',
        'A yes does not end your application. A person reads it.',
      ),
      step('consent', 'Background check consent', 'Read the disclosure and give your consent.'),
      step('checks', 'Background and sanctions checks', 'We do this one.'),
      step('insurance', 'Errors and omissions cover', 'Upload your certificate and we read it.'),
      step('tax', 'W-9 tax form', 'Only a few people can open it, and every opening is recorded.'),
      step('training', 'Required training', 'Only for the products you chose.'),
      step('payment', 'Bank account', 'Your bank details go straight to our payment provider.'),
      step('signature', 'Contract signature', 'Read and sign your producer contract.'),
    ],
  },
  progress: { ranking: true, names: false },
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

const EVERYONE: Pick<
  PortalSettings['onboarding']['disclosures'][number],
  'states' | 'lines' | 'followUp' | 'agencyText' | 'who'
> = { states: [], lines: [], followUp: true, agencyText: '', who: 'EVERYONE' };

const ANYONE = { lines: [], who: 'EVERYONE' } as const;
/** The steps this applicant has. Steps nobody can be cleared without are always there. */
export const stepsFor = (
  settings: PortalSettings,
  wanted: { readonly lines: readonly string[]; readonly kind: 'PERSON' | 'BUSINESS' },
): PortalSettings['onboarding']['steps'] =>
  settings.onboarding.steps.filter(
    (item) =>
      item.visible &&
      (LOCKED_STEPS.has(item.key) ||
        ((item.who === 'EVERYONE' || item.who === wanted.kind) &&
          (item.lines.length === 0 || item.lines.some((line) => wanted.lines.includes(line))))),
  );

type Steps = PortalSettings['onboarding']['steps'];
/** A step that is new since the settings were saved goes right after the one it follows by default. */
const withMissingSteps = (saved: Steps): Steps => {
  const steps = saved.map((item) => ({ ...ANYONE, ...item }));
  const defaults = defaultPortal('').onboarding.steps;
  defaults.forEach((item, index) => {
    if (steps.some(({ key }) => key === item.key)) return;
    const before = defaults[index - 1]?.key;
    steps.splice(steps.findIndex(({ key }) => key === before) + 1, 0, item);
  });
  return steps;
};

/** Settings saved before a page existed get that page at the end, so every old version still opens. */
const complete = (saved: PortalSettings): PortalSettings => ({
  ...saved,
  brand: { ...defaultPortal('').brand, ...saved.brand },
  progress: { ...defaultPortal('').progress, ...saved.progress },
  onboarding: {
    ...saved.onboarding,
    // Older versions have no such list, whatever the type says.
    disclosures: (
      (saved.onboarding.disclosures as PortalSettings['onboarding']['disclosures'] | undefined) ??
      defaultPortal('').onboarding.disclosures
    ).map((question) => ({ ...EVERYONE, ...question })),
    steps: withMissingSteps(saved.onboarding.steps),
  },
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

type Disclosure = PortalSettings['onboarding']['disclosures'][number];
/** The background questions that apply to what this applicant wants to sell. */
export const disclosuresFor = (
  settings: PortalSettings,
  wanted: {
    readonly states: readonly string[];
    readonly lines: readonly string[];
    readonly kind: 'PERSON' | 'BUSINESS';
  },
): Disclosure[] =>
  settings.onboarding.disclosures
    .filter(
      (question) =>
        (question.who === 'EVERYONE' || question.who === wanted.kind) &&
        (question.states.length === 0 ||
          question.states.some((code) => wanted.states.includes(code))) &&
        (question.lines.length === 0 || question.lines.some((line) => wanted.lines.includes(line))),
    )
    .map((question) =>
      wanted.kind === 'BUSINESS' && question.agencyText
        ? { ...question, text: question.agencyText }
        : question,
    );
