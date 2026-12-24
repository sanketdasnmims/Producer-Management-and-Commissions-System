import {
  type AppointmentFact,
  type AppointmentRule,
  type CheckResult,
  type EligibilityInput,
  type EligibilityResult,
  type IsoDate,
  type LicenseFact,
  type ProductLine,
  type TrainingFact,
  checkEligibility,
} from '@pmc/domain';
import type { Ctx } from './context.js';
import { loadParameters } from './parameters.js';

interface Facts {
  readonly licenses: LicenseFact[];
  readonly appointments: AppointmentFact[];
  readonly training: TrainingFact[];
  readonly checks: Map<
    string,
    { result: CheckResult; limit: string | null; expiresOn: string | null }
  >;
  readonly contracts: { effectiveFrom: IsoDate; effectiveTo: IsoDate | null }[];
  readonly stateRules: Map<string, { rule: AppointmentRule; filingDays: number }>;
  readonly trainingRules: { productLine: string; state: string | null; course: string }[];
  readonly minimumInsurance: number;
  readonly authority: Map<string, NonNullable<EligibilityInput['authority']>>;
  readonly late: { readonly label: string; readonly dueOn: IsoDate }[];
}

const DEFAULT_STATE_RULE = { rule: 'BEFORE_SALE' as AppointmentRule, filingDays: 15 };

export const stateRule = async (
  ctx: Ctx,
  state: string,
): Promise<{ rule: AppointmentRule; filingDays: number }> => {
  const [row] = await ctx.tx.query<{ appointment_rule: AppointmentRule; filing_days: number }>(
    'SELECT appointment_rule, filing_days FROM state_rule WHERE state = $1',
    [state],
  );
  return row ? { rule: row.appointment_rule, filingDays: row.filing_days } : DEFAULT_STATE_RULE;
};

const emptyFacts = (): Pick<
  Facts,
  'licenses' | 'appointments' | 'training' | 'contracts' | 'checks' | 'authority' | 'late'
> => ({
  licenses: [],
  appointments: [],
  training: [],
  contracts: [],
  checks: new Map(),
  authority: new Map(),
  late: [],
});

/** What clearance needs to know, for any number of producers in the same few queries. */
const loadFactsFor = async (ctx: Ctx, ids: readonly string[]): Promise<Map<string, Facts>> => {
  const { tx } = ctx;
  const shared = {
    stateRules: new Map(
      (
        await tx.query<{ state: string; rule: AppointmentRule; filingDays: number }>(
          'SELECT state, appointment_rule AS rule, filing_days AS "filingDays" FROM state_rule',
        )
      ).map((row) => [row.state, row]),
    ),
    trainingRules: await tx.query<Facts['trainingRules'][number]>(
      'SELECT product_line AS "productLine", state, course FROM training_rule',
    ),
    minimumInsurance: (await loadParameters(ctx)).eo_limit_min,
  };
  const all = new Map(ids.map((id) => [id, { ...shared, ...emptyFacts() }]));
  const read = async <T extends object>(
    sql: string,
    add: (facts: ReturnType<typeof emptyFacts>, row: T) => void,
  ): Promise<void> => {
    for (const { owner, ...row } of await tx.query<T & { readonly owner: string }>(sql, [ids])) {
      const facts = all.get(owner);
      if (facts) add(facts, row as unknown as T);
    }
  };
  await read<LicenseFact>(
    `SELECT party_id AS owner, state, line_of_authority AS "lineOfAuthority", status,
            effective_from AS "effectiveFrom", expires_on AS "expiresOn" FROM license WHERE party_id = ANY($1)`,
    (facts, row) => facts.licenses.push(row),
  );
  await read<AppointmentFact>(
    `SELECT party_id AS owner, state, line_of_authority AS "lineOfAuthority", status, effective_from AS "effectiveFrom",
            entity_id AS "entityId" FROM appointment WHERE party_id = ANY($1)`,
    (facts, row) => facts.appointments.push(row),
  );
  await read<TrainingFact>(
    `SELECT party_id AS owner, course, completed_on AS "completedOn", verified FROM training_record WHERE party_id = ANY($1)`,
    (facts, row) => facts.training.push(row),
  );
  await read<{ kind: string; result: CheckResult; limit: string | null; expiresOn: string | null }>(
    `SELECT party_id AS owner, kind, result, limit_amount AS "limit", expires_on AS "expiresOn"
     FROM credential_check WHERE party_id = ANY($1)`,
    (facts, row) => facts.checks.set(row.kind, row),
  );
  await read<Facts['contracts'][number]>(
    `SELECT party_id AS owner, effective_from AS "effectiveFrom", effective_to AS "effectiveTo" FROM contract WHERE party_id = ANY($1)`,
    (facts, row) => facts.contracts.push(row),
  );
  await read<{ key: string; status: NonNullable<EligibilityInput['authority']> }>(
    `SELECT party_id AS owner, state || ':' || product_line AS key, status FROM selling_authority WHERE party_id = ANY($1)`,
    (facts, row) => facts.authority.set(row.key, row.status),
  );
  await read<Facts['late'][number]>(
    `SELECT party_id AS owner, label, due_on AS "dueOn" FROM approval_condition WHERE party_id = ANY($1) AND met_at IS NULL`,
    (facts, row) => facts.late.push(row),
  );
  return all;
};

const loadFacts = async (ctx: Ctx, partyId: string): Promise<Facts> => {
  const facts = (await loadFactsFor(ctx, [partyId])).get(partyId);
  if (!facts) throw new Error('Every producer asked about has facts.');
  return facts;
};

const decide = (
  facts: Facts,
  key: {
    productLine: ProductLine;
    lineOfAuthority: string;
    state: string;
    date: IsoDate;
    entityId?: string | null;
  },
): EligibilityResult => {
  const insurance = facts.checks.get('INSURANCE');
  return checkEligibility({
    ...key,
    authority: facts.authority.get(`${key.state}:${key.productLine}`) ?? null,
    licenses: facts.licenses,
    appointments: facts.appointments,
    training: facts.training,
    requiredCourses: facts.trainingRules
      .filter(
        (rule) =>
          rule.productLine === key.productLine && (rule.state === null || rule.state === key.state),
      )
      .map((rule) => rule.course),
    background: facts.checks.get('BACKGROUND')?.result ?? 'PENDING',
    sanctions: facts.checks.get('SANCTIONS')?.result ?? 'PENDING',
    insuranceUnderReview: insurance?.result === 'REVIEW',
    insuranceLimit: insurance?.limit ?? null,
    insuranceExpiresOn: insurance?.expiresOn ?? null,
    minimumInsurance: facts.minimumInsurance,
    appointmentRule: (facts.stateRules.get(key.state) ?? DEFAULT_STATE_RULE).rule,
    lateCondition: facts.late.find((item) => item.dueOn < key.date)?.label ?? null,
    hasContract: facts.contracts.some(
      (contract) =>
        contract.effectiveFrom <= key.date &&
        (contract.effectiveTo === null || key.date <= contract.effectiveTo),
    ),
  });
};

/** CON-6: one answer, with every rule's reason, for one party, product, state and date. */
export const eligibilityFor = async (
  ctx: Ctx,
  partyId: string,
  key: Parameters<typeof decide>[1],
): Promise<EligibilityResult> => decide(await loadFacts(ctx, partyId), key);

export interface ClearanceCell extends EligibilityResult {
  readonly state: string;
  readonly productLine: ProductLine;
  /** Null when nobody has asked for it, so it is shown as held and never as work to do. */
  readonly authority: EligibilityInput['authority'];
}

export const LINE_LABELS: Record<ProductLine, string> = {
  PC: 'P&C',
  LIFE: 'Life',
  ANNUITY: 'Annuities',
  GROUP: 'Group',
};

/** The license authority each product line needs. */
export const AUTHORITY: Record<ProductLine, string> = {
  PC: 'PROPERTY_CASUALTY',
  LIFE: 'LIFE',
  ANNUITY: 'LIFE',
  GROUP: 'HEALTH',
};

/** Every state each producer is licensed in, against every product line the carrier sells. */
export const clearanceMaps = async (
  ctx: Ctx,
  ids: readonly string[],
): Promise<Map<string, ClearanceCell[]>> => {
  const lines = await ctx.tx.query<{ product_line: ProductLine }>(
    'SELECT DISTINCT product_line FROM product ORDER BY product_line',
  );
  const maps = new Map<string, ClearanceCell[]>();
  for (const [id, facts] of await loadFactsFor(ctx, ids)) {
    const states = [
      ...new Set([
        ...facts.licenses.map((license) => license.state),
        ...[...facts.authority.keys()].map((key) => key.slice(0, 2)),
      ]),
    ].sort();
    maps.set(
      id,
      states.flatMap((state) =>
        lines.map(({ product_line: productLine }) => ({
          state,
          productLine,
          authority: facts.authority.get(`${state}:${productLine}`) ?? null,
          ...decide(facts, {
            productLine,
            lineOfAuthority: AUTHORITY[productLine],
            state,
            date: ctx.today,
          }),
        })),
      ),
    );
  }
  return maps;
};

export const clearanceMap = async (ctx: Ctx, partyId: string): Promise<ClearanceCell[]> =>
  (await clearanceMaps(ctx, [partyId])).get(partyId) ?? [];
