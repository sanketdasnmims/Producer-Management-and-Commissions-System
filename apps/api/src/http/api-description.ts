const date = { type: 'string', format: 'date', example: '2026-12-01' } as const;
const amount = {
  type: 'string',
  pattern: '^\\d{1,12}(\\.\\d{1,2})?$',
  example: '125.50',
  description: 'A string, so no cent is lost on the way.',
} as const;
const body = (schema: object): object => ({
  required: true,
  content: { 'application/json': { schema } },
});
const answers = (ok: string, properties: object): object => ({
  200: {
    description: ok,
    content: { 'application/json': { schema: { type: 'object', properties } } },
  },
  401: { description: 'The API key is missing, wrong or no longer valid.' },
  409: { description: 'Refused because of what is already recorded. The message says why.' },
  422: { description: 'A value is missing or wrong. The message names it.' },
});

/** The published description of the API for other systems, in OpenAPI 3.1. */
export const API_DESCRIPTION = {
  openapi: '3.1.0',
  info: {
    title: 'Producer management and commissions: policy and premium events',
    version: '1',
    description:
      'Send each policy once, then each event that can pay commission. Sending the same event ID again changes nothing.',
  },
  components: { securitySchemes: { key: { type: 'http', scheme: 'bearer' } } },
  security: [{ key: [] }],
  paths: {
    '/api/v1/policies': {
      post: {
        summary: 'Record a policy and who sold it',
        requestBody: body({
          type: 'object',
          required: [
            'number',
            'productCode',
            'state',
            'customer',
            'saleDate',
            'effectiveOn',
            'termEndsOn',
            'annualPremium',
            'monthlyPremium',
            'sellers',
          ],
          properties: {
            number: { type: 'string', maxLength: 60 },
            productCode: { type: 'string' },
            state: { type: 'string', pattern: '^[A-Z]{2}$' },
            customer: { type: 'string', maxLength: 120 },
            saleDate: date,
            effectiveOn: date,
            termEndsOn: date,
            annualPremium: amount,
            monthlyPremium: amount,
            targetPremium: amount,
            insuredAge: { type: 'integer', description: 'Needed when rates depend on age.' },
            faceAmount: amount,
            sellers: {
              type: 'array',
              minItems: 1,
              maxItems: 10,
              description: 'Shares must total exactly 100.',
              items: {
                type: 'object',
                required: ['partyId', 'premiumPct'],
                properties: {
                  partyId: { type: 'string', format: 'uuid' },
                  premiumPct: { type: 'string', example: '60' },
                  planCode: {
                    type: 'string',
                    description: 'Left out, the plan assigned to the producer is used.',
                  },
                },
              },
            },
          },
        }),
        responses: answers('Recorded.', { id: { type: 'string', format: 'uuid' } }),
      },
    },
    '/api/v1/applications': {
      post: {
        summary: 'Report a new application, before the policy is issued',
        description:
          'Sends the appointment that waited for the first application in this state. Safe to repeat.',
        requestBody: body({
          type: 'object',
          required: ['npn', 'state', 'productLine'],
          properties: {
            npn: { type: 'string', pattern: '^\\d{5,10}$' },
            state: { type: 'string', pattern: '^[A-Z]{2}$' },
            productLine: { type: 'string', enum: ['PC', 'LIFE', 'ANNUITY', 'GROUP'] },
          },
        }),
        responses: answers('Received. The reason says what happened.', {
          filed: { type: 'boolean' },
          reason: { type: 'string' },
        }),
      },
    },
    '/api/v1/events': {
      post: {
        summary: 'Record a premium event or the end of a policy',
        requestBody: body({
          type: 'object',
          required: ['sourceEventId', 'policyNumber', 'date', 'kind'],
          properties: {
            sourceEventId: {
              type: 'string',
              maxLength: 120,
              description: 'Your own ID for this event. It must never be used for another one.',
            },
            policyNumber: { type: 'string', maxLength: 60 },
            date,
            kind: {
              type: 'string',
              enum: ['ISSUED', 'COLLECTED', 'ENROLLMENT', 'ACCOUNT_VALUE', 'ENDED'],
            },
            amount: { ...amount, description: 'Needed for every kind except ENDED.' },
            reason: {
              type: 'string',
              description: 'Needed for ENDED only.',
              enum: [
                'FREE_LOOK',
                'RESCINDED',
                'LAPSED',
                'CANCELLED',
                'SURRENDERED',
                'DEATH',
                'CARRIER_ERROR',
              ],
            },
          },
        }),
        responses: answers('Received. The outcome says what happened.', {
          outcome: {
            type: 'string',
            enum: ['POSTED', 'ALREADY_RECORDED', 'DIFFERENT', 'SUSPENSE'],
            description:
              'POSTED: commission was worked out. ALREADY_RECORDED: a repeat, nothing changed. DIFFERENT: the ID was used before with other contents, so nothing was paid and staff were told. SUSPENSE: no open policy has this number, so staff will match it.',
          },
        }),
      },
    },
  },
} as const;
