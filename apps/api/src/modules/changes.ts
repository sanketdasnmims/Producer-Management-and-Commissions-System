import {
  type ChargebackRule,
  type IsoDate,
  addDays,
  dec,
  formatDate,
  isIsoDate,
} from '@pmc/domain';
import { z } from 'zod';
import { conflict, invalid, notFound } from '../http/errors.js';
import { AUTHORITY, LINE_LABELS } from './clearance.js';
import type { Ctx } from './context.js';
import { moveProducer } from './hierarchy.js';
import { PARAMETERS } from './parameters.js';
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

/** One line a person can check at a glance. */
export const describeChange = (
  change: Change,
  names: Readonly<Record<string, string>> = {},
): string => {
  switch (change.type) {
    case 'SET_RATE':
      return `${names[change.planCode] ?? change.planCode}, ${names[change.level] ?? change.level}, ${change.state ?? 'all states'}${change.productCode ? `, ${change.productCode}` : ''}, ${years(change.yearFrom, change.yearTo)}: ${change.value} from ${formatDate(change.effectiveFrom)}`;
    case 'CREATE_PLAN':
      return `New plan ${change.code}, ${change.name}`;
    case 'SET_STATE_RULE':
      return `${change.state} appointments: ${{ BEFORE_SALE: 'before the first sale', FIRST_BUSINESS: 'with the first sale', NONE: 'not required' }[change.appointmentRule]}, ${change.filingDays} days to file${extras(change)}`;
    case 'SET_TRAINING_RULE':
      return `${change.required ? 'Require' : 'Stop requiring'} ${change.course} for ${LINE_LABELS[change.productLine]} in ${change.state ?? 'all states'}`;
    case 'SET_PARAMETER':
      return `${PARAMETERS[change.key].label}: ${Array.isArray(change.value) ? change.value.join(', ') : String(change.value)}`;
    case 'CREATE_INCENTIVE':
      return `New bonus program ${change.name}, ${formatDate(change.periodStart)} to ${formatDate(change.periodEnd)}, ${change.levels.length} level${change.levels.length === 1 ? '' : 's'}`;
    case 'CREATE_PRODUCT':
      return `New product ${change.code}, ${change.name}, ${LINE_LABELS[change.productLine]}`;
    case 'SET_PLAN':
      return `Plan ${names[change.planCode] ?? change.planCode}: called ${change.name}, renewal overrides go to ${change.renewalHierarchy === 'AT_ISSUE' ? 'the uplines at the time of sale' : "today's uplines"}${change.advanceCap === undefined ? '' : change.advanceCap === null ? ', no advance limit' : `, at most $${change.advanceCap.toLocaleString('en-US')} early in 12 months`}`;
    case 'SET_PRODUCT':
      return `${change.name}: ${change.advanceMonths === null ? "paid early as each producer's contract says" : change.advanceMonths === 0 ? 'never paid early' : `at most ${change.advanceMonths} months paid early`}`;
    case 'ASSIGN_PLAN':
      return `Pay ${change.partyName} on ${names[change.planCode] ?? change.planCode} for ${LINE_LABELS[change.productLine]} from ${formatDate(change.effectiveFrom)}`;
    case 'MOVE_PRODUCER':
      return `Move ${change.partyName} under ${change.uplineName} from ${formatDate(change.effectiveFrom)}`;
  }
};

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
  // End rows this one replaces the day before it starts, so history stays readable (RAT-5).
  const replaced = await ctx.tx.query<{
    id: string;
    effective_from: IsoDate;
    effective_to: IsoDate | null;
    year_from: number;
    year_to: number;
  }>(
    `SELECT id, effective_from, effective_to, year_from, year_to FROM commission_rate
     WHERE plan_code = $1 AND level = $2 AND product_code IS NOT DISTINCT FROM $3
       AND state IS NOT DISTINCT FROM $4 AND year_from <= $6 AND year_to >= $5
       AND (effective_to IS NULL OR effective_to >= $7)`,
    [
      change.planCode,
      change.level,
      change.productCode,
      change.state,
      change.yearFrom,
      change.yearTo,
      change.effectiveFrom,
    ],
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
    `INSERT INTO commission_rate (plan_code, product_code, state, level, year_from, year_to, value, effective_from)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [
      change.planCode,
      change.productCode,
      change.state,
      change.level,
      change.yearFrom,
      change.yearTo,
      dec(change.value).toFixed(4),
      change.effectiveFrom,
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
      row.yearFrom <= change.yearTo &&
      row.yearTo >= change.yearFrom;
    return {
      ...terms,
      rates: [
        ...terms.rates.filter((row) => !replaced(row)),
        {
          ...change,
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
        `INSERT INTO incentive_program (name, product_line, period_start, period_end, levels)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [
          change.name,
          change.productLine,
          change.periodStart,
          change.periodEnd,
          JSON.stringify(change.levels),
        ],
      );
      return created
        ? { created: [{ table: 'incentive_program', id: created.id }], restored: [] }
        : NOTHING;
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
  'plan_assignment',
  'product',
  'state_rule',
  'parameter',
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
  for (const { table, id } of undo.created) {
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
};
