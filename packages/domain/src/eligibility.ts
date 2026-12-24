import type { Decimal } from 'decimal.js';
import { type IsoDate, addDays, daysBetween, formatDate } from './dates.js';
import { type Numeric, dec, formatMoney } from './money.js';

export type AppointmentRule = 'BEFORE_SALE' | 'FIRST_BUSINESS' | 'NONE';

export interface LicenseFact {
  readonly state: string;
  readonly lineOfAuthority: string;
  readonly status: 'ACTIVE' | 'LAPSED';
  readonly effectiveFrom: IsoDate;
  readonly expiresOn: IsoDate;
}

export interface AppointmentFact {
  readonly state: string;
  readonly lineOfAuthority: string;
  readonly status: 'PENDING' | 'ACTIVE' | 'REJECTED' | 'TERMINATED';
  /** The insurance company that appointed them. Null counts for every company. */
  readonly entityId?: string | null;
  readonly effectiveFrom: IsoDate | null;
}

export interface TrainingFact {
  readonly course: string;
  readonly completedOn: IsoDate;
  readonly verified: boolean;
}

export type CheckResult = 'CLEAR' | 'REVIEW' | 'PENDING' | 'FAILED';

export interface EligibilityInput {
  readonly state: string;
  readonly date: IsoDate;
  readonly lineOfAuthority: string;
  /** The company that issues the product. Null asks about any of them. */
  readonly entityId?: string | null;
  /** Whether the carrier approved this producer for this state and line. */
  readonly authority: 'APPROVED' | 'REQUESTED' | 'DECLINED' | 'ENDED' | null;
  readonly licenses: readonly LicenseFact[];
  readonly appointments: readonly AppointmentFact[];
  readonly training: readonly TrainingFact[];
  readonly requiredCourses: readonly string[];
  readonly background: CheckResult;
  readonly sanctions: CheckResult;
  /** Cover someone typed in, or a certificate that did not match, waits for a person. */
  readonly insuranceUnderReview: boolean;
  readonly insuranceLimit: Numeric | null;
  readonly insuranceExpiresOn: IsoDate | null;
  readonly minimumInsurance: Numeric;
  readonly appointmentRule: AppointmentRule;
  readonly hasContract: boolean;
  /** Something they had to finish after an early approval is late. Null when nothing is. */
  readonly lateCondition?: string | null;
}

export type RequirementCode =
  | 'AUTHORITY'
  | 'LICENSE'
  | 'APPOINTMENT'
  | 'TRAINING'
  | 'BACKGROUND'
  | 'SANCTIONS'
  | 'INSURANCE'
  | 'CONTRACT';

export interface RequirementResult {
  readonly code: RequirementCode;
  readonly met: boolean;
  /** One plain sentence: what was found and, when not met, what fixes it. */
  readonly reason: string;
}

export interface EligibilityResult {
  readonly cleared: boolean;
  readonly requirements: readonly RequirementResult[];
}

/** What a license covers, in the words people use. */
const AUTHORITY_WORDS: Readonly<Record<string, string>> = {
  LIFE: 'life and annuity',
  HEALTH: 'health',
  PROPERTY_CASUALTY: 'property and casualty',
};
const covers = (code: string): string =>
  AUTHORITY_WORDS[code] ?? code.toLowerCase().replaceAll('_', ' ');

const result = (code: RequirementCode, met: boolean, reason: string): RequirementResult => ({
  code,
  met,
  reason,
});

const licenseHeld = (input: EligibilityInput): RequirementResult => {
  const inState = input.licenses.filter((license) => license.state === input.state);
  const matching = inState.filter((license) => license.lineOfAuthority === input.lineOfAuthority);
  const active = matching.find(
    (license) =>
      license.status === 'ACTIVE' &&
      license.effectiveFrom <= input.date &&
      input.date <= license.expiresOn,
  );
  if (active) {
    return result(
      'LICENSE',
      true,
      `Licensed for ${covers(input.lineOfAuthority)} in ${input.state} until ${formatDate(active.expiresOn)}.`,
    );
  }
  if (matching.length > 0) {
    return result(
      'LICENSE',
      false,
      `The ${covers(input.lineOfAuthority)} license in ${input.state} was not active on ${formatDate(input.date)}. Renew it with the state.`,
    );
  }
  return result(
    'LICENSE',
    false,
    inState.length > 0
      ? `Licensed in ${input.state}, but not for ${covers(input.lineOfAuthority)}. Add it to the license with the state.`
      : `No license in ${input.state}. Apply there first.`,
  );
};

/** BR-2: satisfied when none is needed, one is active, or the state allows filing at first business. */
const appointmentSatisfied = (input: EligibilityInput): RequirementResult => {
  if (input.appointmentRule === 'NONE') {
    return result('APPOINTMENT', true, `${input.state} does not require an appointment.`);
  }
  const relevant = input.appointments.filter(
    (appointment) =>
      appointment.state === input.state &&
      appointment.lineOfAuthority === input.lineOfAuthority &&
      (!input.entityId || !appointment.entityId || appointment.entityId === input.entityId),
  );
  const active = relevant.find(
    (appointment) =>
      appointment.status === 'ACTIVE' &&
      appointment.effectiveFrom !== null &&
      appointment.effectiveFrom <= input.date,
  );
  if (active) return result('APPOINTMENT', true, `Appointed in ${input.state}.`);
  const refused = relevant.some(
    (appointment) => appointment.status === 'REJECTED' || appointment.status === 'TERMINATED',
  );
  if (input.appointmentRule === 'FIRST_BUSINESS' && !refused) {
    return result(
      'APPOINTMENT',
      true,
      `${input.state} allows the appointment to be filed with the first sale.`,
    );
  }
  return result(
    'APPOINTMENT',
    false,
    refused
      ? `The appointment in ${input.state} was rejected or ended.`
      : `${input.state} needs an appointment before the first sale.`,
  );
};

/** TRN-5: training counts from the day it was completed, compared with the sale date. */
const trainingComplete = (input: EligibilityInput): RequirementResult => {
  const missing = input.requiredCourses.filter(
    (course) =>
      !input.training.some(
        (record) => record.course === course && record.verified && record.completedOn <= input.date,
      ),
  );
  if (missing.length > 0) {
    return result('TRAINING', false, `Still to complete: ${missing.join(', ')}.`);
  }
  return result(
    'TRAINING',
    true,
    input.requiredCourses.length > 0
      ? 'All required training is complete.'
      : 'No training is required.',
  );
};

const checkPassed = (
  code: 'BACKGROUND' | 'SANCTIONS',
  label: string,
  value: CheckResult,
): RequirementResult => {
  const reasons: Record<CheckResult, string> = {
    CLEAR: `${label} is clear.`,
    PENDING: `${label} is still running.`,
    REVIEW: `${label} is with compliance.`,
    FAILED: `${label} did not pass.`,
  };
  return result(code, value === 'CLEAR', reasons[value]);
};

const insuranceValid = (input: EligibilityInput): RequirementResult => {
  const minimum: Decimal = dec(input.minimumInsurance);
  if (input.insuranceUnderReview) {
    return result('INSURANCE', false, 'Errors and omissions cover is waiting for the carrier.');
  }
  if (input.insuranceLimit === null || input.insuranceExpiresOn === null) {
    return result(
      'INSURANCE',
      false,
      'No errors and omissions cover on file. Upload the certificate.',
    );
  }
  if (dec(input.insuranceLimit).lessThan(minimum)) {
    return result(
      'INSURANCE',
      false,
      `Errors and omissions cover is ${formatMoney(input.insuranceLimit)}; ${formatMoney(minimum)} is needed.`,
    );
  }
  return input.insuranceExpiresOn >= input.date
    ? result(
        'INSURANCE',
        true,
        `Errors and omissions cover runs to ${formatDate(input.insuranceExpiresOn)}.`,
      )
    : result(
        'INSURANCE',
        false,
        `Errors and omissions cover ended on ${formatDate(input.insuranceExpiresOn)}. Upload the renewal.`,
      );
};

/** A license shows what a state allows. Only the carrier's own approval lets someone sell for it. */
const authorityGiven = (input: EligibilityInput): RequirementResult => {
  const where = `this line in ${input.state}`;
  const reasons: Record<NonNullable<EligibilityInput['authority']> | 'NONE', string> = {
    APPROVED: `The carrier approved ${where}.`,
    REQUESTED: `The request for ${where} is waiting for the carrier.`,
    DECLINED: `The carrier did not approve ${where}.`,
    ENDED: `Approval for ${where} has ended.`,
    NONE: `Not approved for ${where}. Ask the carrier to add it.`,
  };
  return result('AUTHORITY', input.authority === 'APPROVED', reasons[input.authority ?? 'NONE']);
};

/** BR-1: may this producer sell this product in this state on this date? Every rule is reported. */
export const checkEligibility = (input: EligibilityInput): EligibilityResult => {
  const requirements = [
    authorityGiven(input),
    licenseHeld(input),
    appointmentSatisfied(input),
    trainingComplete(input),
    checkPassed('BACKGROUND', 'The background check', input.background),
    checkPassed('SANCTIONS', 'Sanctions screening', input.sanctions),
    insuranceValid(input),
    result(
      'CONTRACT',
      input.hasContract && !input.lateCondition,
      input.lateCondition
        ? `${input.lateCondition} was due after the approval and is still open.`
        : input.hasContract
          ? 'A contract is in force.'
          : 'No contract is in force for this product.',
    ),
  ];
  return { cleared: requirements.every((requirement) => requirement.met), requirements };
};

/** BR-3 and R-5: whether to file an appointment now, and by when. */
export const appointmentDecision = (input: {
  readonly rule: AppointmentRule;
  readonly licenseMatches: boolean;
  readonly hasFirstBusiness: boolean;
  readonly triggerDate: IsoDate;
  readonly filingDays: number;
}): { readonly file: boolean; readonly deadline: IsoDate | null; readonly reason: string } => {
  if (input.rule === 'NONE') {
    return { file: false, deadline: null, reason: 'This state does not require an appointment.' };
  }
  if (!input.licenseMatches) {
    return {
      file: false,
      deadline: null,
      reason: 'No active license with the right line of authority, so nothing was filed.',
    };
  }
  if (input.rule === 'FIRST_BUSINESS' && !input.hasFirstBusiness) {
    return { file: false, deadline: null, reason: 'This state files with the first sale.' };
  }
  return {
    file: true,
    deadline: addDays(input.triggerDate, input.filingDays),
    reason: `File within ${input.filingDays} days.`,
  };
};

/** LIC-4: a warning goes out only on the exact days the carrier chose. */
export const isWarningDay = (
  today: IsoDate,
  expiresOn: IsoDate,
  warningDays: readonly number[],
): boolean => warningDays.includes(daysBetween(today, expiresOn));
