import { isIsoDate } from '@pmc/domain';
import { z } from 'zod';

export const date = z.string().refine(isIsoDate, 'Use a date like 2026-03-01.');
export const amount = z.string().regex(/^-?\d{1,12}(\.\d{1,2})?$/, 'Use an amount like 125.50.');
export const positiveAmount = z
  .string()
  .regex(/^\d{1,12}(\.\d{1,2})?$/, 'Use an amount like 125.50.');
export const percent = z.string().regex(/^\d{1,3}(\.\d{1,4})?$/, 'Use a percent like 60.');
export const productLine = z.enum(['PC', 'LIFE', 'ANNUITY', 'GROUP']);
export const state = z.string().regex(/^[A-Z]{2}$/, 'Use a two-letter state.');
export const frequency = z.enum(['WEEKLY', 'BIWEEKLY', 'MONTHLY', 'QUARTERLY']);
export const reason = z.string().trim().min(3, 'Give a reason.').max(500);
export const document = z.object({
  name: z.string().max(200),
  mediaType: z.enum(['text/plain', 'text/csv', 'application/pdf']),
  base64: z.string().max(7_000_000, 'Use a file under 5 MB.'),
});

export const upload = z.object({
  name: z.string().min(1).max(200),
  mediaType: z.enum(['application/pdf', 'image/png', 'image/jpeg', 'text/plain', 'text/csv']),
  base64: z.string().min(1, 'That file is empty.').max(7_000_000, 'Use a file under 5 MB.'),
});
export const newPassword = z.string().min(12, 'Use at least 12 characters.').max(200);
export const arrival = z.object({
  npn: z.string().regex(/^\d{5,10}$/, 'An NPN has 5 to 10 digits.'),
  state,
  productLine,
  productCode: z.string().max(20).optional(),
});
export const caseTerms = z.object({
  level: z.string().min(1).max(30).optional(),
  uplineId: z.uuid().optional(),
  plans: z.partialRecord(productLine, z.string().min(1).max(40)).optional(),
});
export const contact = z.object({
  email: z.email('Enter a full email address.'),
  phone: z
    .string()
    .trim()
    .max(30)
    .regex(/^[\d\s()+.-]*$/, 'Use a phone number.')
    .default(''),
  addressLine: z.string().trim().max(120).default(''),
  city: z.string().trim().max(60).default(''),
  homeState: z.union([z.literal(''), state]).default(''),
  postalCode: z.string().trim().max(12).default(''),
  mailingAddress: z.string().trim().max(200).optional(),
  contactBy: z.enum(['EMAIL', 'TEXT', 'MAIL']).default('EMAIL'),
});
/** These numbers go to the payment provider only. Nothing here writes them to a log or a table. */
export const bank = z.object({
  bankName: z.string().trim().min(2, 'Enter the bank name.').max(80),
  holder: z.string().trim().min(2, 'Enter the name on the account.').max(120),
  accountType: z.enum(['CHECKING', 'SAVINGS']),
  routing: z.string().regex(/^\d{9}$/, 'A routing number has 9 digits.'),
  account: z.string().regex(/^\d{4,17}$/, 'An account number has 4 to 17 digits.'),
});

/** FIX-44: a wish for the year. Null takes it away. */
export const goal = z.object({
  measure: z.enum(['PREMIUM', 'POLICY_COUNT']),
  target: positiveAmount.nullable(),
});

/** FIX-42: a sale to try out. Nothing is saved. */
export const estimate = z.object({
  productCode: z.string().min(1).max(40),
  state,
  premium: positiveAmount,
  employees: positiveAmount.default('0'),
  insuredAge: z.number().int().min(0).max(120).nullable().optional(),
  faceAmount: z.union([z.literal(''), positiveAmount]).optional(),
});
