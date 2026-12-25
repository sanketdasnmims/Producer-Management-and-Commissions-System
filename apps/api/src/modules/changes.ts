import {
  type ChargebackRule,
  type IsoDate,
  addDays,
  dec,
  formatDate,
  isIsoDate,
  formatMoney,
} from '@pmc/domain';
import { z } from 'zod';
import { conflict, invalid, notFound } from '../http/errors.js';
import { AUTHORITY, LINE_LABELS } from './clearance.js';
import type { Ctx } from './context.js';
import { moveProducer } from './hierarchy.js';
import { profitRules } from './profit.js';
import { PARAMETERS, type ParameterKey } from './parameters.js';
import type { Terms } from './terms.js';

const date = z.string().refine(isIsoDate, 'Use a date like 2026-03-01.');
const state = z.string().regex(/^[A-Z]{2}$/, 'Use a two-letter state.');
const percent = z.coerce.number().min(0).max(200);
const line = z.enum(['PC', 'LIFE', 'ANNUITY', 'GROUP']);

const band = z.object({ upTo: z.string().nullable(), ratePct: z.string() });

/** Bonus levels, from the easiest to the hardest. Every condition in a level must be met. */
export const incentiveLevels = z
  .array(
    z.object({
      name: z.string().min(1).max(40),
      bonusPct: z.string().regex(/^\d{1,3}(\.\d{1,4})?$/, 'Use a number like 2.5.'),
      /** Paid instead of the percentage. */
      flatAmount: z
        .string()
        .regex(/^\d{1,9}(\.\d{1,2})?$/, 'Use an amount like 500.')
        .nullable()
        .optional(),
      gates: z
        .array(
          z.object({
            measure: z.enum(['PERSISTENCY_13', 'GROWTH', 'PREMIUM', 'POLICY_COUNT']),
            atLeast: z.string().regex(/^\d+(\.\d+)?$/, 'Use a number.'),
          }),
        )
        .min(1),
    }),
  )
  .min(1);

/** Who and what a bonus counts. An empty list means no limit. */
export const programFilters = z.object({
  levels: z.array(z.string().max(30)).max(20).default([]),
  states: z.array(state).max(60).default([]),
  productCodes: z.array(z.string().max(20)).max(100).default([]),
  /** Named producers, by NPN. */
  npns: z
    .array(z.string().regex(/^\d{5,10}$/, 'An NPN has 5 to 10 digits.'))
    .max(500)
    .default([]),
});

/**
 * Every setting that can change, as data. A person's edit and the agent's step are the same thing,
 * so both get the same validation, preview, history and undo (ADR-005).
 */
export const changeSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('SET_RATE'),
    planCode: z.string().min(1),
    productCode: z.string().nullable().default(null),
    state: state.nullable().default(null),
    level: z.string().min(1),
    yearFrom: z.number().int().min(1).max(99),
    yearTo: z.number().int().min(1).max(99),
    // Null, or left out, means any age and any face amount.
    ageFrom: z.number().int().min(0).max(120).nullable().optional(),
    ageTo: z.number().int().min(0).max(120).nullable().optional(),
    amountFrom: z.number().min(0).max(1e11).nullable().optional(),
    amountTo: z.number().min(0).max(1e11).nullable().optional(),
    value: percent,
    effectiveFrom: date,
  }),
  z.object({
    type: z.literal('CREATE_PLAN'),
    code: z.string().regex(/^[A-Z0-9_]{2,20}$/, 'Use capital letters, numbers and underscores.'),
    name: z.string().min(2).max(60),
    method: z.enum([
      'PERCENT',
      'FLAT_AMOUNT',
      'MARGINAL_TIER',
      'WHOLE_TIER',
      'PEPM',
      'TRAIL',
      'TARGET_EXCESS',
    ]),
    basis: z.enum(['WRITTEN', 'COLLECTED', 'LIVES', 'ACCOUNT_VALUE']),
    bands: z.array(band).default([]),
  }),
  z.object({
    type: z.literal('SET_STATE_RULE'),
    state,
    appointmentRule: z.enum(['BEFORE_SALE', 'FIRST_BUSINESS', 'NONE']),
    filingDays: z.number().int().min(1).max(90).default(15),
    // Left out, these stay as they are. Null means the carrier has not entered one.
    appointmentFee: z.coerce.number().min(0).max(10_000).nullable().optional(),
    renewalFee: z.coerce.number().min(0).max(10_000).nullable().optional(),
    educationHours: z.number().int().min(0).max(200).nullable().optional(),
    educationMonths: z.number().int().min(1).max(60).optional(),
    /** Hours that must be of one type, such as 3 of ethics. */
    educationKinds: z.record(z.string().max(30), z.number().min(0.5).max(200)).optional(),
  }),
  z.object({
    type: z.literal('SET_TRAINING_RULE'),
    productLine: line,
    state: state.nullable().default(null),
    course: z.string().min(2).max(80),
    required: z.boolean(),
  }),
  z.object({
    type: z.literal('SET_PARAMETER'),
    key: z.enum(Object.keys(PARAMETERS) as [keyof typeof PARAMETERS]),
    value: z.union([z.number().min(0), z.boolean(), z.array(z.number().int().min(0)).min(1)]),
  }),
  z.object({
    type: z.literal('CREATE_INCENTIVE'),
    name: z.string().min(2).max(80),
    productLine: line.nullable().default(null),
    periodStart: date,
    periodEnd: date,
    levels: incentiveLevels,
    paySchedule: z.enum(['ONCE', 'MONTHLY', 'QUARTERLY']).default('ONCE'),
    /** Days after the period before results are final, so late endings still count. */
    finalAfterDays: z.number().int().min(0).max(365).default(0),
    filters: programFilters.default({ levels: [], states: [], productCodes: [], npns: [] }),
  }),
  z.object({
    type: z.literal('MOVE_PRODUCER'),
    partyId: z.uuid(),
    partyName: z.string(),
    uplineId: z.uuid(),
    uplineName: z.string(),
    productLine: line.nullable().default(null),
    effectiveFrom: date,
  }),
  z.object({
    type: z.literal('SET_ENTITY'),
    code: z.string().regex(/^[A-Z0-9_]{2,20}$/, 'Use capital letters, numbers and underscores.'),
    name: z.string().trim().min(2).max(120),
    naic: z
      .string()
      .regex(/^(\d{5})?$/, 'An NAIC company code has 5 digits.')
      .default(''),
    /** The products this company issues. */
    productCodes: z.array(z.string().max(20)).max(200).default([]),
  }),
  z.object({
    type: z.literal('CREATE_PRODUCT'),
    code: z.string().regex(/^[A-Z0-9_]{2,20}$/, 'Use capital letters, numbers and underscores.'),
    name: z.string().min(2).max(60),
    productLine: line,
    termMonths: z.number().int().min(1).max(1200),
    chargeback: z.enum(['NONE', 'UNEARNED_PREMIUM', 'FIRST_YEAR']),
  }),
  z.object({
    type: z.literal('SET_PLAN'),
    planCode: z.string().min(1),
    name: z.string().min(2).max(60),
    /** HIE-10: who earns overrides on renewals after a producer moves. */
    renewalHierarchy: z.enum(['AT_ISSUE', 'CURRENT']),
    /** The most this plan pays one producer early in 12 months. Null means no limit. */
    advanceCap: z.coerce.number().min(0).max(100_000_000).nullable().optional(),
  }),
  z.object({
    type: z.literal('SET_PRODUCT'),
    productCode: z.string().min(1),
    name: z.string().min(2).max(60),
    /** Null follows each producer's contract. */
    advanceMonths: z.coerce.number().int().min(0).max(12).nullable(),
  }),
  z.object({
    type: z.literal('ASSIGN_PLAN'),
    partyId: z.uuid(),
    partyName: z.string(),
    productLine: line,
    planCode: z.string().min(1),
    effectiveFrom: date,
  }),
  z.object({
    /** FIX-14: when a payment waits, by the carrier's own rule. */
    type: z.literal('SET_HOLD_RULE'),
    code: z.string().regex(/^[A-Z0-9_]{2,20}$/, 'Use capital letters, numbers and underscores.'),
    kind: z.enum(['AMOUNT_OVER', 'NEW_PRODUCER', 'NO_W9', 'OWES_OVER', 'HOME_STATE']),
    /** Dollars, or days for a new producer. */
    value: z.coerce.number().min(0).max(100_000_000).nullable().default(null),
    states: z.array(state).max(60).default([]),
    levels: z.array(z.string().max(30)).max(20).default([]),
    reason: z.string().trim().min(5, 'Say why it waits. The producer reads this.').max(200),
    isOn: z.boolean().default(true),
  }),
  z.object({
    /** FIX-27: contingent commission, or a share of profit. */
    type: z.literal('CREATE_PROFIT_PROGRAM'),
    name: z.string().trim().min(2).max(80),
    periodStart: date,
    periodEnd: date,
    rules: profitRules,
  }),
]);

export type Change = z.infer<typeof changeSchema>;

/** Commission products pay back on an early end. The first-year scale is a common starting point. */
const CHARGEBACKS = {
  NONE: { kind: 'NONE' },
  UNEARNED_PREMIUM: { kind: 'UNEARNED_PREMIUM' },
  FIRST_YEAR: {
    kind: 'MONTH_BANDS',
    bands: [
      { throughMonth: 6, pct: '100' },
      { throughMonth: 12, pct: '50' },
    ],
  },
} as const satisfies Record<string, ChargebackRule>;

/** How to put one change back: delete what it added, restore what it altered. */
export interface Undo {
  readonly created: readonly { readonly table: string; readonly id: string }[];
  readonly restored: readonly {
    readonly table: string;
    readonly key: Record<string, unknown>;
    /** Null means the row did not exist before. */
    readonly row: Record<string, unknown> | null;
  }[];
}

const NOTHING: Undo = { created: [], restored: [] };

const years = (from: number, to: number): string =>
  to >= 99
    ? from === 1
      ? 'every year'
      : `year ${from} on`
    : from === to
      ? `year ${from}`
      : `years ${from} to ${to}`;

/** "$50" and "5 days", so nobody has to know the unit of a setting. */
const settingText = (key: ParameterKey, value: number | boolean | number[]): string => {
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (Array.isArray(value)) return `${value.join(', ')} days`;
  const { unit } = PARAMETERS[key];
  if (unit === '$') return formatMoney(value);
  if (unit === 'percent') return `${value}%`;
  return unit === '0 to 1' ? String(value) : `${value} ${unit}`;
};

type RateChange = Extract<Change, { type: 'SET_RATE' }>;
const bandText = (change: RateChange): string =>
  [
    change.ageFrom === undefined || change.ageFrom === null
      ? ''
      : `, ages ${change.ageFrom} to ${change.ageTo ?? change.ageFrom}`,
    change.amountFrom === undefined || change.amountFrom === null
      ? ''
      : `, face amount ${formatMoney(change.amountFrom)} to ${formatMoney(change.amountTo ?? 0)}`,
  ].join('');
/** Both ends, or neither. The database keeps the same rule. */
const bandsOf = (change: RateChange) => {
  const pair = (from: number | null | undefined, to: number | null | undefined, name: string) => {
    if ((from ?? null) === null && (to ?? null) === null) return [null, null] as const;
    if ((from ?? null) === null || (to ?? null) === null || Number(from) > Number(to))
      throw invalid(`Give the ${name} from the lowest to the highest.`);
    return [Number(from), Number(to)] as const;
  };
  const [ageFrom, ageTo] = pair(change.ageFrom, change.ageTo, 'ages');
  const [amountFrom, amountTo] = pair(change.amountFrom, change.amountTo, 'face amounts');
  return { ageFrom, ageTo, amountFrom, amountTo };
};

/** One line a person can check at a glance. */
export const describeChange = (
  change: Change,
  names: Readonly<Record<string, string>> = {},
  /** "80% to 70%", where the rate there is now is known. */
  rate?: string,
): string => {
  switch (change.type) {
    case 'SET_RATE':
      return `${names[change.planCode] ?? change.planCode}, ${names[change.level] ?? change.level}, ${change.state ?? 'all states'}${change.productCode ? `, ${names[change.productCode] ?? change.productCode}` : ''}, ${years(change.yearFrom, change.yearTo)}${bandText(change)}: ${rate ?? change.value} from ${formatDate(change.effectiveFrom)}`;
    case 'CREATE_PLAN':
      return `New plan ${change.code}, ${change.name}`;
    case 'SET_STATE_RULE':
      return `${change.state} appointments: ${{ BEFORE_SALE: 'before the first sale', FIRST_BUSINESS: 'with the first sale', NONE: 'not required' }[change.appointmentRule]}, ${change.filingDays} days to file${extras(change)}`;
    case 'SET_TRAINING_RULE':
      return `${change.required ? 'Require' : 'Stop requiring'} ${change.course} for ${LINE_LABELS[change.productLine]} in ${change.state ?? 'all states'}`;
    case 'SET_PARAMETER':
      return `${PARAMETERS[change.key].label}: ${settingText(change.key, change.value)}`;
    case 'CREATE_INCENTIVE':
      return `New bonus program ${change.name}, ${formatDate(change.periodStart)} to ${formatDate(change.periodEnd)}, ${change.levels.length} level${change.levels.length === 1 ? '' : 's'}, paid ${{ ONCE: 'once at the end', MONTHLY: 'every month', QUARTERLY: 'every quarter' }[change.paySchedule]}${change.finalAfterDays > 0 ? `, final ${change.finalAfterDays} days after` : ''}${Object.values(change.filters).some((list) => list.length > 0) ? ', for some producers or products' : ''}`;
    case 'SET_ENTITY':
      return `Company ${change.name}${change.naic ? `, NAIC ${change.naic}` : ''}, ${change.productCodes.length} product${change.productCodes.length === 1 ? '' : 's'}`;
    case 'CREATE_PRODUCT':
      return `New product ${change.code}, ${change.name}, ${LINE_LABELS[change.productLine]}`;
    case 'SET_PLAN':
      return `Plan ${names[change.planCode] ?? change.planCode}: called ${change.name}, renewal overrides go to ${change.renewalHierarchy === 'AT_ISSUE' ? 'the uplines at the time of sale' : "today's uplines"}${change.advanceCap === undefined ? '' : change.advanceCap === null ? ', no advance limit' : `, at most $${change.advanceCap.toLocaleString('en-US')} early in 12 months`}`;
    case 'SET_PRODUCT':
      return `${change.name}: ${change.advanceMonths === null ? "paid early as each producer's contract says" : change.advanceMonths === 0 ? 'never paid early' : `at most ${change.advanceMonths} months paid early`}`;
    case 'ASSIGN_PLAN':
      return `Pay ${change.partyName} on ${names[change.planCode] ?? change.planCode} for ${LINE_LABELS[change.productLine]} from ${formatDate(change.effectiveFrom)}`;
    case 'CREATE_PROFIT_PROGRAM':
      return `New profit program ${change.name}, ${formatDate(change.periodStart)} to ${formatDate(change.periodEnd)}, ${change.rules.method === 'LOSS_RATIO' ? `${change.rules.bands.length} loss ratio band${change.rules.bands.length === 1 ? '' : 's'}` : `${change.rules.sharePct}% of profit`}`;
    case 'SET_HOLD_RULE':
      return `${change.isOn ? 'Hold a payment' : 'Stop holding a payment'} ${holdWords(change)}${change.levels.length > 0 ? ` for ${change.levels.map((code) => names[code] ?? code).join(', ')}` : ''}`;
    case 'MOVE_PRODUCER':
      return `Move ${change.partyName} under ${change.uplineName} from ${formatDate(change.effectiveFrom)}`;
  }
};

export const holdWords = (rule: {
  readonly kind: string;
  readonly value: number | null;
  readonly states: readonly string[];
}): string =>
  ({
    AMOUNT_OVER: `over ${formatMoney(rule.value ?? 0)}`,
    NEW_PRODUCER: `in the first ${rule.value ?? 0} days after approval`,
    NO_W9: 'when no W-9 is accepted',
    OWES_OVER: `when more than ${formatMoney(rule.value ?? 0)} is owed`,
    HOME_STATE: `to producers who live in ${rule.states.join(', ')}`,
  })[rule.kind] ?? '';

const extras = (change: Extract<Change, { type: 'SET_STATE_RULE' }>): string =>
  [
    change.appointmentFee === undefined
      ? ''
      : change.appointmentFee === null
        ? 'no appointment fee entered'
        : `$${change.appointmentFee} appointment fee`,
    change.renewalFee === undefined
      ? ''
      : change.renewalFee === null
        ? 'no renewal fee entered'
        : `$${change.renewalFee} renewal fee`,
    change.educationHours === undefined
      ? ''
      : change.educationHours
        ? `${change.educationHours} education hours every ${change.educationMonths ?? 24} months`
        : 'no education hours',
    change.educationKinds && Object.keys(change.educationKinds).length > 0
      ? Object.entries(change.educationKinds)
          .map(([kind, hours]) => `${hours} of ${kind.toLowerCase().replaceAll('_', ' ')}`)
          .join(' and ')
      : '',
  ]
    .filter(Boolean)
    .map((text) => `, ${text}`)
    .join('');

/** The first date the change can affect, or null when it changes no past pay. */
export const affectsPayFrom = (change: Change): IsoDate | null =>
  change.type === 'SET_RATE' || change.type === 'MOVE_PRODUCER' ? change.effectiveFrom : null;

const upsert = async (
  ctx: Ctx,
  table: 'state_rule' | 'parameter',
  key: Record<string, unknown>,
  values: Record<string, unknown>,
): Promise<Undo> => {
  const [keyName] = Object.keys(key);
  const [keyValue] = Object.values(key);
  const [before] = await ctx.tx.query<Record<string, unknown>>(
    `SELECT * FROM ${table} WHERE ${keyName} = $1`,
    [keyValue],
  );
  const columns = [...Object.keys(key), ...Object.keys(values)];
  await ctx.tx.query(
    `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})
     ON CONFLICT (tenant_id, ${keyName}) DO UPDATE SET
       ${Object.keys(values)
         .map((column) => `${column} = EXCLUDED.${column}`)
         .join(', ')}`,
    [...Object.values(key), ...Object.values(values)],
  );
  const restored = before
    ? Object.fromEntries(
        Object.keys(values).map((column) => [
          column,
          table === 'parameter' ? JSON.stringify(before[column]) : before[column],
        ]),
      )
    : null;
  return { created: [], restored: [{ table, key, row: restored }] };
};

const setRate = async (ctx: Ctx, change: Extract<Change, { type: 'SET_RATE' }>): Promise<Undo> => {
  if (change.yearFrom > change.yearTo) throw invalid('The first year is after the last year.');
  const [plan] = await ctx.tx.query('SELECT 1 FROM commission_plan WHERE code = $1', [
    change.planCode,
  ]);
  if (!plan) throw notFound(`Plan ${change.planCode}`);
  const bands = bandsOf(change);
  // End rows this one replaces the day before it starts, so history stays readable (RAT-5).
  const replaced = await ctx.tx.query<{
    id: string;
    effective_from: IsoDate;
    effective_to: IsoDate | null;
    year_from: number;
    year_to: number;
    same: boolean;
  }>(
    `SELECT id, effective_from, effective_to, year_from, year_to,
            age_from IS NOT DISTINCT FROM $8::int AND age_to IS NOT DISTINCT FROM $9::int
              AND amount_from IS NOT DISTINCT FROM $10::numeric AND amount_to IS NOT DISTINCT FROM $11::numeric AS same
     FROM commission_rate
     WHERE plan_code = $1 AND level = $2 AND product_code IS NOT DISTINCT FROM $3
       AND state IS NOT DISTINCT FROM $4 AND year_from <= $6 AND year_to >= $5
       AND (effective_to IS NULL OR effective_to >= $7)
       AND (age_from IS NULL) = ($8::int IS NULL) AND (amount_from IS NULL) = ($10::numeric IS NULL)
       AND ($8::int IS NULL OR (age_from <= $9 AND age_to >= $8))
       AND ($10::numeric IS NULL OR (amount_from <= $11 AND amount_to >= $10))`,
    [
      change.planCode,
      change.level,
      change.productCode,
      change.state,
      change.yearFrom,
      change.yearTo,
      change.effectiveFrom,
      bands.ageFrom,
      bands.ageTo,
      bands.amountFrom,
      bands.amountTo,
    ],
  );
  if (replaced.some((row) => !row.same))
    throw conflict(
      'Another rate covers part of these ages or amounts. Use the same bands, or end that rate first.',
    );
  const partial = replaced.find(
    (row) => row.year_from < change.yearFrom || row.year_to > change.yearTo,
  );
  if (partial) {
    throw conflict(
      `A rate already covers years ${partial.year_from} to ${partial.year_to}. Change that whole range, or split it first.`,
    );
  }
  const later = replaced.find((row) => row.effective_from >= change.effectiveFrom);
  if (later) {
    throw conflict(
      `A rate already starts on ${formatDate(later.effective_from)}. Choose a later date.`,
    );
  }
  for (const row of replaced) {
    await ctx.tx.query('UPDATE commission_rate SET effective_to = $2 WHERE id = $1', [
      row.id,
      addDays(change.effectiveFrom, -1),
    ]);
  }
  const [created] = await ctx.tx.query<{ id: string }>(
    `INSERT INTO commission_rate (plan_code, product_code, state, level, year_from, year_to, value, effective_from,
                                  age_from, age_to, amount_from, amount_to)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
    [
      change.planCode,
      change.productCode,
      change.state,
      change.level,
      change.yearFrom,
      change.yearTo,
      dec(change.value).toFixed(4),
      change.effectiveFrom,
      bands.ageFrom,
      bands.ageTo,
      bands.amountFrom,
      bands.amountTo,
    ],
  );
  return {
    created: created ? [{ table: 'commission_rate', id: created.id }] : [],
    restored: replaced.map((row) => ({
      table: 'commission_rate',
      key: { id: row.id },
      row: { effective_to: row.effective_to },
    })),
  };
};

/**
 * The terms as they will be once a future change has started. Rates follow the sale date, so a
 * change that starts next month touches no past business. This lets a preview try it anyway.
 */
export const projectTerms = (terms: Terms, change: Change): Terms => {
  if (change.type === 'SET_RATE') {
    const replaced = (row: Terms['rates'][number]): boolean =>
      row.planCode === change.planCode &&
      row.level === change.level &&
      row.productCode === change.productCode &&
      row.state === change.state &&
      Number(row.ageFrom ?? -1) === (change.ageFrom ?? -1) &&
      Number(row.amountFrom ?? -1) === (change.amountFrom ?? -1) &&
      row.yearFrom <= change.yearTo &&
      row.yearTo >= change.yearFrom;
    return {
      ...terms,
      rates: [
        ...terms.rates.filter((row) => !replaced(row)),
        {
          ...change,
          ageFrom: change.ageFrom ?? null,
          ageTo: change.ageTo ?? null,
          amountFrom: change.amountFrom?.toString() ?? null,
          amountTo: change.amountTo?.toString() ?? null,
          id: 'proposed',
          value: String(change.value),
          effectiveFrom: '1900-01-01',
          effectiveTo: null,
        },
      ],
    };
  }
  if (change.type === 'MOVE_PRODUCER') {
    const own = (link: Terms['links'][number]): boolean =>
      link.lowerId === change.partyId &&
      link.kind === 'COMPENSATION' &&
      link.productLine === change.productLine;
    return {
      ...terms,
      links: [
        ...terms.links.filter((link) => !own(link)),
        {
          id: 'proposed',
          lowerId: change.partyId,
          upperId: change.uplineId,
          kind: 'COMPENSATION',
          productLine: change.productLine,
          effectiveFrom: '1900-01-01',
          effectiveTo: null,
        },
      ],
    };
  }
  return terms;
};

/** Applies one change and returns how to undo it. */
export const applyChange = async (ctx: Ctx, change: Change): Promise<Undo> => {
  const { tx } = ctx;
  switch (change.type) {
    case 'SET_RATE':
      return setRate(ctx, change);
    case 'CREATE_PLAN': {
      const tiered = change.method === 'MARGINAL_TIER' || change.method === 'WHOLE_TIER';
      if (tiered && change.bands.at(-1)?.upTo !== null) {
        throw invalid('A tiered plan needs bands, and the last one has no upper limit.');
      }
      const [created] = await tx.query<{ id: string }>(
        `INSERT INTO commission_plan (code, name, method, basis, bands) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (tenant_id, code) DO NOTHING RETURNING id`,
        [change.code, change.name, change.method, change.basis, JSON.stringify(change.bands)],
      );
      if (!created) throw conflict(`Plan ${change.code} already exists.`);
      return { created: [{ table: 'commission_plan', id: created.id }], restored: [] };
    }
    case 'SET_STATE_RULE':
      return upsert(
        ctx,
        'state_rule',
        { state: change.state },
        Object.fromEntries(
          Object.entries({
            appointment_rule: change.appointmentRule,
            filing_days: change.filingDays,
            appointment_fee: change.appointmentFee,
            renewal_fee: change.renewalFee,
            education_hours: change.educationHours,
            education_months: change.educationMonths,
            education_kinds: change.educationKinds
              ? JSON.stringify(change.educationKinds)
              : undefined,
          }).filter(([, value]) => value !== undefined),
        ),
      );
    case 'SET_PARAMETER': {
      const expected = PARAMETERS[change.key].value;
      const sameKind =
        typeof expected === typeof change.value &&
        Array.isArray(expected) === Array.isArray(change.value);
      if (!sameKind)
        throw invalid(
          `${PARAMETERS[change.key].label} needs a value in ${PARAMETERS[change.key].unit}.`,
        );
      return upsert(ctx, 'parameter', { key: change.key }, { value: JSON.stringify(change.value) });
    }
    case 'SET_TRAINING_RULE': {
      if (!change.required) {
        const [removed] = await tx.query<Record<string, unknown>>(
          `DELETE FROM training_rule WHERE product_line = $1 AND state IS NOT DISTINCT FROM $2 AND course = $3
           RETURNING *`,
          [change.productLine, change.state, change.course],
        );
        if (!removed) throw notFound('That training rule');
        return { created: [], restored: [{ table: 'training_rule', key: {}, row: removed }] };
      }
      const [created] = await tx.query<{ id: string }>(
        `INSERT INTO training_rule (product_line, state, course) VALUES ($1, $2, $3)
         ON CONFLICT DO NOTHING RETURNING id`,
        [change.productLine, change.state, change.course],
      );
      return created
        ? { created: [{ table: 'training_rule', id: created.id }], restored: [] }
        : NOTHING;
    }
    case 'CREATE_INCENTIVE': {
      if (change.periodStart >= change.periodEnd)
        throw invalid('The period must end after it starts.');
      const [created] = await tx.query<{ id: string }>(
        `INSERT INTO incentive_program (name, product_line, period_start, period_end, levels, pay_schedule,
                                        final_after_days, filters)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [
          change.name,
          change.productLine,
          change.periodStart,
          change.periodEnd,
          JSON.stringify(change.levels),
          change.paySchedule,
          change.finalAfterDays,
          JSON.stringify(change.filters),
        ],
      );
      return created
        ? { created: [{ table: 'incentive_program', id: created.id }], restored: [] }
        : NOTHING;
    }
    case 'CREATE_PROFIT_PROGRAM': {
      if (change.periodStart >= change.periodEnd)
        throw invalid('The period must end after it starts.');
      const [created] = await tx.query<{ id: string }>(
        'INSERT INTO profit_program (name, period_start, period_end, rules) VALUES ($1, $2, $3, $4) RETURNING id',
        [change.name, change.periodStart, change.periodEnd, JSON.stringify(change.rules)],
      );
      return created
        ? { created: [{ table: 'profit_program', id: created.id }], restored: [] }
        : NOTHING;
    }
    case 'SET_HOLD_RULE': {
      if (change.kind === 'HOME_STATE' && change.states.length === 0)
        throw invalid('Choose at least one state.');
      if (
        ['AMOUNT_OVER', 'NEW_PRODUCER', 'OWES_OVER'].includes(change.kind) &&
        change.value === null
      )
        throw invalid('Give the amount, or the number of days.');
      const [before] = await tx.query<{ id: string }>(
        'SELECT id, kind, value, states, levels, reason, is_on FROM hold_rule WHERE code = $1 FOR UPDATE',
        [change.code],
      );
      const [saved] = await tx.query<{ id: string }>(
        `INSERT INTO hold_rule (code, kind, value, states, levels, reason, is_on) VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (tenant_id, code) DO UPDATE SET kind = EXCLUDED.kind, value = EXCLUDED.value, states = EXCLUDED.states,
           levels = EXCLUDED.levels, reason = EXCLUDED.reason, is_on = EXCLUDED.is_on RETURNING id`,
        [
          change.code,
          change.kind,
          change.value,
          change.states,
          change.levels,
          change.reason,
          change.isOn,
        ],
      );
      if (!before)
        return { created: saved ? [{ table: 'hold_rule', id: saved.id }] : [], restored: [] };
      const { id, ...row } = before;
      return { created: [], restored: [{ table: 'hold_rule', key: { id }, row }] };
    }
    case 'SET_ENTITY': {
      const [before] = await tx.query<{ id: string; name: string; naic: string }>(
        'SELECT id, name, naic FROM legal_entity WHERE code = $1',
        [change.code],
      );
      const [saved] = await tx.query<{ id: string }>(
        `INSERT INTO legal_entity (code, name, naic) VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id, code) DO UPDATE SET name = EXCLUDED.name, naic = EXCLUDED.naic RETURNING id`,
        [change.code, change.name, change.naic],
      );
      const products = await tx.query<{ id: string; code: string; entity_id: string | null }>(
        'SELECT id, code, entity_id FROM product WHERE code = ANY($1) OR entity_id = $2 FOR UPDATE',
        [change.productCodes, saved?.id],
      );
      const missing = change.productCodes.find((code) => !products.some((p) => p.code === code));
      if (missing) throw notFound(`Product ${missing}`);
      for (const product of products)
        await tx.query('UPDATE product SET entity_id = $2 WHERE id = $1', [
          product.id,
          change.productCodes.includes(product.code) ? saved?.id : null,
        ]);
      return {
        created: before || !saved ? [] : [{ table: 'legal_entity', id: saved.id }],
        restored: [
          ...products.map((product) => ({
            table: 'product',
            key: { id: product.id },
            row: { entity_id: product.entity_id },
          })),
          ...(before
            ? [
                {
                  table: 'legal_entity',
                  key: { id: before.id },
                  row: { name: before.name, naic: before.naic },
                },
              ]
            : []),
        ],
      };
    }
    case 'CREATE_PRODUCT': {
      const [created] = await tx.query<{ id: string }>(
        `INSERT INTO product (code, name, product_line, line_of_authority, term_months, chargeback_rule)
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (tenant_id, code) DO NOTHING RETURNING id`,
        [
          change.code,
          change.name,
          change.productLine,
          AUTHORITY[change.productLine],
          change.termMonths,
          JSON.stringify(CHARGEBACKS[change.chargeback]),
        ],
      );
      if (!created) throw conflict(`Product ${change.code} already exists.`);
      return { created: [{ table: 'product', id: created.id }], restored: [] };
    }
    case 'SET_PLAN': {
      const [before] = await tx.query<{
        id: string;
        name: string;
        renewal_hierarchy: string;
        advance_cap: string | null;
      }>(
        'SELECT id, name, renewal_hierarchy, advance_cap::text FROM commission_plan WHERE code = $1',
        [change.planCode],
      );
      if (!before) throw notFound(`Plan ${change.planCode}`);
      await tx.query(
        'UPDATE commission_plan SET name = $2, renewal_hierarchy = $3, advance_cap = $4 WHERE id = $1',
        [
          before.id,
          change.name,
          change.renewalHierarchy,
          change.advanceCap === undefined ? before.advance_cap : change.advanceCap,
        ],
      );
      const { id, ...row } = before;
      return { created: [], restored: [{ table: 'commission_plan', key: { id }, row }] };
    }
    case 'SET_PRODUCT': {
      const [before] = await tx.query<{ id: string; name: string; advance_months: number | null }>(
        'SELECT id, name, advance_months FROM product WHERE code = $1',
        [change.productCode],
      );
      if (!before) throw notFound(`Product ${change.productCode}`);
      await tx.query('UPDATE product SET name = $2, advance_months = $3 WHERE id = $1', [
        before.id,
        change.name,
        change.advanceMonths,
      ]);
      const { id, ...row } = before;
      return { created: [], restored: [{ table: 'product', key: { id }, row }] };
    }
    case 'ASSIGN_PLAN': {
      const [plan] = await tx.query('SELECT 1 FROM commission_plan WHERE code = $1', [
        change.planCode,
      ]);
      if (!plan) throw notFound(`Plan ${change.planCode}`);
      const [current] = await tx.query<{ id: string; effective_from: IsoDate }>(
        `SELECT id, effective_from FROM plan_assignment
         WHERE party_id = $1 AND product_line = $2 AND effective_to IS NULL`,
        [change.partyId, change.productLine],
      );
      if (current && current.effective_from >= change.effectiveFrom) {
        throw conflict(
          `They already have a plan from ${formatDate(current.effective_from)}. Choose a later date.`,
        );
      }
      if (current) {
        await tx.query('UPDATE plan_assignment SET effective_to = $2 WHERE id = $1', [
          current.id,
          addDays(change.effectiveFrom, -1),
        ]);
      }
      const [created] = await tx.query<{ id: string }>(
        `INSERT INTO plan_assignment (party_id, product_line, plan_code, effective_from)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [change.partyId, change.productLine, change.planCode, change.effectiveFrom],
      );
      return {
        created: created ? [{ table: 'plan_assignment', id: created.id }] : [],
        restored: current
          ? [{ table: 'plan_assignment', key: { id: current.id }, row: { effective_to: null } }]
          : [],
      };
    }
    case 'MOVE_PRODUCER': {
      const [before] = await tx.query<{
        id: string;
        effective_from: IsoDate;
        effective_to: IsoDate | null;
      }>(
        `SELECT * FROM hierarchy_link WHERE lower_id = $1 AND kind = 'COMPENSATION'
           AND product_line IS NOT DISTINCT FROM $2 AND effective_from <= $3
           AND (effective_to IS NULL OR effective_to >= $3)`,
        [change.partyId, change.productLine, change.effectiveFrom],
      );
      const moved = await moveProducer(ctx, {
        partyId: change.partyId,
        uplineId: change.uplineId,
        kind: 'COMPENSATION',
        productLine: change.productLine,
        effectiveFrom: change.effectiveFrom,
        reason: 'Configuration change',
      });
      const restored: Undo['restored'] = !before
        ? []
        : before.effective_from === change.effectiveFrom
          ? // The move replaced a link that began the same day, so undo puts the whole row back.
            [{ table: 'hierarchy_link', key: {}, row: { ...before } }]
          : [
              {
                table: 'hierarchy_link',
                key: { id: before.id },
                row: { effective_to: before.effective_to },
              },
            ];
      return { created: [{ table: 'hierarchy_link', id: moved.linkId }], restored };
    }
  }
};

// The undo record is stored as data, so only these names may reach SQL.
const UNDOABLE = new Set([
  'commission_rate',
  'commission_plan',
  'training_rule',
  'hierarchy_link',
  'incentive_program',
  'legal_entity',
  'plan_assignment',
  'product',
  'state_rule',
  'parameter',
  'hold_rule',
  'profit_program',
]);

export const revertChange = async (ctx: Ctx, undo: Undo): Promise<void> => {
  const safe = (table: string): string => {
    if (!UNDOABLE.has(table)) throw invalid('That change cannot be undone.');
    return table;
  };
  const column = (name: string): string => {
    if (!/^[a-z_]+$/.test(name)) throw invalid('That change cannot be undone.');
    return name;
  };
  // A company is let go by its products first, so it can be removed after them.
  const first = undo.created.filter((item) => item.table !== 'legal_entity');
  const last = undo.created.filter((item) => item.table === 'legal_entity');
  for (const { table, id } of first) {
    if (table === 'product') {
      const [sold] = await ctx.tx.query('SELECT 1 FROM policy WHERE product_id = $1 LIMIT 1', [id]);
      if (sold) throw conflict('Policies have been sold on this product, so it cannot be undone.');
    }
    await ctx.tx.query(`DELETE FROM ${safe(table)} WHERE id = $1`, [id]);
  }
  for (const { table, key, row } of undo.restored) {
    const [keyName] = Object.keys(key);
    const [keyValue] = Object.values(key);
    if (row === null && keyName) {
      await ctx.tx.query(`DELETE FROM ${safe(table)} WHERE ${column(keyName)} = $1`, [keyValue]);
    } else if (row && keyName) {
      const names = Object.keys(row).map(column);
      await ctx.tx.query(
        `UPDATE ${safe(table)} SET ${names.map((name, i) => `${name} = $${i + 2}`).join(', ')}
         WHERE ${column(keyName)} = $1`,
        [keyValue, ...Object.values(row)],
      );
    } else if (row) {
      const names = Object.keys(row).map(column);
      await ctx.tx.query(
        `INSERT INTO ${safe(table)} (${names.join(', ')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')})`,
        Object.values(row),
      );
    }
  }
  for (const { table, id } of last)
    await ctx.tx.query(`DELETE FROM ${safe(table)} WHERE id = $1`, [id]);
};
