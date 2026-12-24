import { z } from 'zod';
import { changeSchema } from '../modules/changes.js';

/** Someone describing a move uses names. The server finds the records, not the model. */
const moveByName = z.object({
  type: z.literal('MOVE_PRODUCER'),
  partyName: z.string().min(2),
  uplineName: z.string().min(2),
  productLine: z.enum(['PC', 'LIFE', 'ANNUITY', 'GROUP']).nullable().default(null),
  effectiveFrom: z.string(),
});

const assignByName = z.object({
  type: z.literal('ASSIGN_PLAN'),
  partyName: z.string().min(2),
  productLine: z.enum(['PC', 'LIFE', 'ANNUITY', 'GROUP']),
  planCode: z.string().min(1),
  effectiveFrom: z.string(),
});

const [
  setRate,
  createPlan,
  setStateRule,
  setTraining,
  setParameter,
  createIncentive,
  ,
  setEntity,
  createProduct,
  setPlan,
  setProduct,
  ,
  setHoldRule,
  createProfit,
] = changeSchema.options;

export const draftChangeSchema = z.discriminatedUnion('type', [
  setRate,
  createPlan,
  setStateRule,
  setTraining,
  setParameter,
  createIncentive,
  setEntity,
  createProduct,
  setPlan,
  setProduct,
  setHoldRule,
  createProfit,
  moveByName,
  assignByName,
]);

export const draftPlanSchema = z.object({
  title: z.string().describe('Short name for the whole change, in sentence case'),
  changes: z.array(draftChangeSchema).describe('Empty when a question must be answered first'),
  questions: z
    .array(z.string())
    .describe('Only what cannot be known from the request or the setup'),
  refused: z.array(z.string()).describe('Parts of the request that no change type can do, and why'),
});

export type DraftPlan = z.infer<typeof draftPlanSchema>;
export type DraftChange = z.infer<typeof draftChangeSchema>;
