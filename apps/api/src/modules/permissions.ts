/**
 * Two roles. A producer or agency sees their own records and team. Operations runs everything.
 * Money still needs two people: whoever prepares a payment run cannot approve it (PAY-4).
 */
export const ROLES = {
  PRODUCER: 'Producer or agency',
  OPERATIONS: 'Operations',
} as const;

export type Role = keyof typeof ROLES;
