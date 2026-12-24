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
