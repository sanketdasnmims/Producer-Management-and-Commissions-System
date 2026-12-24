import { type ProductLine, formatDate } from '@pmc/domain';

export const LINE_NAMES: Record<ProductLine, string> = {
  PC: 'P&C',
  LIFE: 'Life',
  ANNUITY: 'Annuities',
  GROUP: 'Group',
};

const KIND_NAMES: Record<string, string> = {
  COMMISSION: 'Commission',
  OVERRIDE: 'Override',
  ADVANCE: 'Advance',
  RECOVERY: 'Advance repaid',
  CHARGEBACK: 'Chargeback',
  ADJUSTMENT: 'Adjustment',
  BONUS: 'Bonus',
  CARRIED: 'Carried from last time',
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
