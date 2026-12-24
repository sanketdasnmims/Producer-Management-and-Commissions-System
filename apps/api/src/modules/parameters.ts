import type { Ctx } from './context.js';

/** Section 13.2 of the specification. Carriers change these; the code never repeats a value. */
export const PARAMETERS = {
  eo_limit_min: { label: 'Minimum errors and omissions cover', unit: '$', value: 1_000_000 },
  license_warning_days: {
    label: 'Days before expiry to warn',
    unit: 'days',
    value: [90, 60, 30, 7] as number[],
  },
  min_payment: { label: 'Smallest payment', unit: '$', value: 25 },
  bank_change_hold_days: { label: 'Hold after a bank change', unit: 'days', value: 3 },
  auto_adjust_limit: {
    label: 'AI may post dispute corrections up to',
    unit: '$',
    value: 0,
  },
  dispute_due_days: { label: 'Days to answer a dispute', unit: 'days', value: 5 },
  dispute_reopen_days: { label: 'Days a dispute can be reopened', unit: 'days', value: 30 },
  ai_confidence_min: { label: 'Confidence needed to skip a person', unit: '0 to 1', value: 0.95 },
  unusual_payment_factor: {
    label: 'Flag payments this many times above normal',
    unit: 'times',
    value: 5,
  },
  auto_approve_clean_cases: {
    label: 'Approve clean onboarding cases without a person',
    unit: 'yes or no',
    value: false,
  },
  review_days: { label: 'Working days we take to review an application', unit: 'days', value: 2 },
  withholding_pct: {
    label: 'Tax withheld from pay when no W-9 is accepted, or when a producer is set to withhold',
    unit: 'percent',
    value: 0,
  },
  tax_report_from: {
    label: 'Report a payee for tax once their year reaches',
    unit: '$',
    value: 0,
  },
  adverse_wait_days: {
    label: 'Working days between a first notice and turning someone down',
    unit: 'days',
    value: 5,
  },
} as const satisfies Record<
  string,
  { label: string; unit: string; value: number | boolean | number[] }
>;

export type ParameterKey = keyof typeof PARAMETERS;
export type ParameterValues = {
  [K in ParameterKey]: (typeof PARAMETERS)[K]['value'] extends number[]
    ? number[]
    : (typeof PARAMETERS)[K]['value'] extends boolean
      ? boolean
      : number;
};

export const loadParameters = async (ctx: Ctx): Promise<ParameterValues> => {
  const rows = await ctx.tx.query<{ key: string; value: unknown }>(
    'SELECT key, value FROM parameter',
  );
  const defaults = Object.fromEntries(
    Object.entries(PARAMETERS).map(([key, definition]) => [key, definition.value]),
  );
  const saved = Object.fromEntries(rows.map((row) => [row.key, row.value]));
  return { ...defaults, ...saved } as ParameterValues;
};
