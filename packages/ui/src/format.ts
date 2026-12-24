import { type ProductLine, formatDate } from '@pmc/domain';

export const LINE_NAMES: Record<ProductLine, string> = {
  PC: 'P&C',
  LIFE: 'Life',
  ANNUITY: 'Annuities',
  GROUP: 'Group',
};

export const PAID_ON: Record<string, string> = {
  COLLECTED: 'Premium as it is collected',
  WRITTEN: 'Premium when the policy is issued',
  LIVES: 'Covered employees each month',
  ACCOUNT_VALUE: 'Account value',
};
export const METHODS: Record<string, string> = {
  PERCENT: 'Percent by policy year',
  FLAT_AMOUNT: 'Flat amount',
  MARGINAL_TIER: 'Tiers, each band at its own rate',
  WHOLE_TIER: 'Tiers, one rate for everything',
  PEPM: 'Dollars per employee',
  TRAIL: 'Trail on account value',
  TARGET_EXCESS: 'Target and excess premium',
};

/** What a license covers, in the words people use. */
const AUTHORITY_NAMES: Record<string, string> = {
  LIFE: 'Life and annuities',
  HEALTH: 'Health and group',
  PROPERTY_CASUALTY: 'Property and casualty',
};
export const authorityName = (code: string): string => AUTHORITY_NAMES[code] ?? words(code);

const KIND_NAMES: Record<string, string> = {
  COMMISSION: 'Commission',
  OVERRIDE: 'Override',
  ADVANCE: 'Advance',
  RECOVERY: 'Advance repaid',
  CHARGEBACK: 'Chargeback',
  ADJUSTMENT: 'Adjustment',
  BONUS: 'Bonus',
  LOAN: 'Loan paid to you',
  LOAN_REPAID: 'Loan repaid',
  DRAW: 'Topped up to your guarantee',
  DRAW_REPAID: 'Guarantee earned back',
  TOP_UP: 'Topped up, yours to keep',
  CARRIED: 'Carried from last time',
};
/** Short meanings for insurance words, shown on hover, tap or focus. One wording everywhere. */
export const MEANINGS: Readonly<Record<string, string>> = {
  OVERRIDE: 'What an agency earns on a sale made by someone below it.',
  ADVANCE: 'Commission paid before the premium that earns it has come in.',
  RECOVERY: 'Money paid early that is now earned back or taken from other pay.',
  CHARGEBACK: 'Commission taken back because a policy ended early.',
  UPLINE: 'The agency above a producer. It earns an override on their sales.',
  APPOINTMENT: 'The state’s record that a producer may sell for this insurance company.',
  PERSISTENCY: 'How much of the premium sold is still in force after 13 months.',
  NPN: 'National Producer Number. It identifies a licensed producer in every state.',
  E_AND_O:
    'Errors and omissions cover. It pays if a producer makes a mistake that costs a customer.',
  FACE_AMOUNT: 'What a life policy pays when the insured person dies.',
  PREMIUM_IN_FORCE: 'Yearly premium of every policy that has not ended.',
};
/** "at 3:20 PM" today, otherwise the date and the time. */
export const showWhen = (at: string): string => {
  const then = new Date(at);
  const time = then.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return then.toDateString() === new Date().toDateString()
    ? `today at ${time}`
    : `${then.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} at ${time}`;
};
export const kindName = (kind: string): string => KIND_NAMES[kind] ?? words(kind);

/** Turns a stored code such as FIRST_BUSINESS into "First business". */
export const words = (code: string): string => {
  const text = code.toLowerCase().replaceAll('_', ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
};

export const showDate = (value: string | null | undefined): string =>
  value ? formatDate(value.slice(0, 10)).replaceAll(' ', '\u00a0') : '';

export const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;
