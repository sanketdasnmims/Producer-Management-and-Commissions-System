import {
  type AppointmentFact,
  type AppointmentRule,
  type CheckResult,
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

const loadFacts = async (ctx: Ctx, partyId: string): Promise<Facts> => {
  const { tx } = ctx;
  const licenses = await tx.query<LicenseFact>(
    `SELECT state, line_of_authority AS "lineOfAuthority", status,
            effective_from AS "effectiveFrom", expires_on AS "expiresOn"
     FROM license WHERE party_id = $1`,
    [partyId],
  );
  const appointments = await tx.query<AppointmentFact>(
    `SELECT state, line_of_authority AS "lineOfAuthority", status, effective_from AS "effectiveFrom"
     FROM appointment WHERE party_id = $1`,
    [partyId],
  );
  const training = await tx.query<TrainingFact>(
    `SELECT course, completed_on AS "completedOn", verified FROM training_record WHERE party_id = $1`,
    [partyId],
  );
  const checks = await tx.query<{
    kind: string;
    result: CheckResult;
    limit: string | null;
    expiresOn: string | null;
  }>(
    `SELECT kind, result, limit_amount AS "limit", expires_on AS "expiresOn"
     FROM credential_check WHERE party_id = $1`,
    [partyId],
  );
  const contracts = await tx.query<{ effectiveFrom: IsoDate; effectiveTo: IsoDate | null }>(
    `SELECT effective_from AS "effectiveFrom", effective_to AS "effectiveTo"
     FROM contract WHERE party_id = $1`,
    [partyId],
  );
  const stateRules = await tx.query<{ state: string; rule: AppointmentRule; filingDays: number }>(
    'SELECT state, appointment_rule AS rule, filing_days AS "filingDays" FROM state_rule',
  );
  const trainingRules = await tx.query<Facts['trainingRules'][number]>(
    'SELECT product_line AS "productLine", state, course FROM training_rule',
  );
  return {
    licenses,
    appointments,
    training,
    checks: new Map(checks.map((check) => [check.kind, check])),
    contracts,
    stateRules: new Map(stateRules.map((row) => [row.state, row])),
    trainingRules,
    minimumInsurance: (await loadParameters(ctx)).eo_limit_min,
  };
};

const decide = (
  facts: Facts,
  key: { productLine: ProductLine; lineOfAuthority: string; state: string; date: IsoDate },
): EligibilityResult => {
  const insurance = facts.checks.get('INSURANCE');
  return checkEligibility({
    ...key,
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
    insuranceLimit: insurance?.limit ?? null,
    insuranceExpiresOn: insurance?.expiresOn ?? null,
    minimumInsurance: facts.minimumInsurance,
    appointmentRule: (facts.stateRules.get(key.state) ?? DEFAULT_STATE_RULE).rule,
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
  key: { productLine: ProductLine; lineOfAuthority: string; state: string; date: IsoDate },
): Promise<EligibilityResult> => decide(await loadFacts(ctx, partyId), key);

export interface ClearanceCell extends EligibilityResult {
  readonly state: string;
  readonly productLine: ProductLine;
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

/** Every state the producer is licensed in, against every product line the carrier sells. */
export const clearanceMap = async (ctx: Ctx, partyId: string): Promise<ClearanceCell[]> => {
  const facts = await loadFacts(ctx, partyId);
  const lines = await ctx.tx.query<{ product_line: ProductLine }>(
    'SELECT DISTINCT product_line FROM product ORDER BY product_line',
  );
  const states = [...new Set(facts.licenses.map((license) => license.state))].sort();
  return states.flatMap((state) =>
    lines.map(({ product_line: productLine }) => ({
      state,
      productLine,
      ...decide(facts, {
        productLine,
        lineOfAuthority: AUTHORITY[productLine],
        state,
        date: ctx.today,
      }),
    })),
  );
};
