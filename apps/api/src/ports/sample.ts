import { randomBytes } from 'node:crypto';
import { addMonths } from '@pmc/domain';
import type { Tx } from '../db/database.js';
import { toCsv } from '../csv.js';
import { demoIdentity } from './identity.js';
import type { Ports, RegistryRecord } from './registry.js';
import { createSealer } from './sealer.js';

/** The course life and annuity producers need before they sell. */
export const AML_COURSE = 'Anti-money laundering';

const NOT_SENT = 'Simulated. Nothing was sent to NIPR.';

/** What the simulator says about an NPN it has not been asked about before. */
const newRecord = (npn: string, today: string): RegistryRecord => ({
  name: `Sample Producer ${npn.slice(-4)}`,
  contact: {
    phone: `(555) 010-${npn.slice(-4).padStart(4, '0')}`,
    addressLine: `${Number(npn.slice(-3)) + 100} Sample Street`,
    city: 'Columbus',
    homeState: 'OH',
    postalCode: '00000',
  },
  licenses: ['TX', 'OH', 'FL'].flatMap((state, index) =>
    ['LIFE', 'HEALTH', 'PROPERTY_CASUALTY'].map((lineOfAuthority, line) => ({
      state,
      number: `${state}-${npn}-${index}${line}`,
      lineOfAuthority,
      status: 'ACTIVE' as const,
      effectiveFrom: addMonths(today, -30),
      expiresOn: addMonths(today, 14),
    })),
  ),
  appointments: [],
  regulatoryActions: npn.endsWith('8') ? ['Fine for late address change, OH, 2023'] : [],
});

/**
 * Stand-ins used until real connections exist. They are deterministic, so tests and demos repeat,
 * and they send nothing anywhere. The last digit of the NPN chooses the case:
 * 6 has no finished training, 7 has a possible background finding, 8 has a regulatory action, 9 is unknown to the registry.
 * The registry remembers its answers in a table, so a license can be made to expire on purpose.
 */
export const samplePorts = (
  today: () => string,
  secret: string = randomBytes(32).toString('hex'),
): Ports => ({
  registry: {
    source: 'NIPR simulator',
    simulated: true,
    find: async (npn, scope: Tx) => {
      const [known] = await scope.query<{ record: RegistryRecord | null; failing: boolean }>(
        'SELECT record, failing FROM simulated_registry WHERE npn = $1',
        [npn],
      );
      if (known?.failing) throw new Error('The license service did not answer.');
      if (known?.record) return known.record;
      if (npn.endsWith('9')) return null;
      const record = newRecord(npn, today());
      await scope.query(
        `INSERT INTO simulated_registry (npn, record) VALUES ($1, $2)
         ON CONFLICT (tenant_id, npn) DO UPDATE SET record = EXCLUDED.record`,
        [npn, JSON.stringify(record)],
      );
      return record;
    },
    updateContact: async (npn) => ({
      reference: `SIM-CONTACT-${npn}-${randomBytes(3).toString('hex')}`,
    }),
  },
  appointments: {
    simulated: true,
    file: async ({ npn, state, action }, scope) => {
      const [setting] = await scope.query<{ filing: 'ACCEPT' | 'REJECT' | 'WAIT' }>(
        'SELECT filing FROM simulated_registry WHERE npn = $1',
        [npn],
      );
      const reference = `SIM-${action}-${state}-${npn}`;
      if (setting?.filing === 'REJECT') {
        return {
          outcome: 'REJECTED',
          reference,
          note: 'The name on the request does not match the license. Correct it and send again.',
        };
      }
      return setting?.filing === 'WAIT'
        ? { outcome: 'SUBMITTED', reference, note: `The state has not answered yet. ${NOT_SENT}` }
        : { outcome: 'ACCEPTED', reference, note: NOT_SENT };
    },
    check: async (reference) => ({ outcome: 'ACCEPTED', reference, note: NOT_SENT }),
  },
  screening: {
    simulated: true,
    order: async ({ npn }) => ({
      background: npn.endsWith('7')
        ? {
            result: 'REVIEW',
            detail: 'A possible felony record needs a compliance decision.',
            findings: [
              {
                what: 'Theft, third degree felony (sample)',
                where: 'Sample County Court, OH',
                on: addMonths(today(), -98),
                outcome: 'Pleaded no contest. Probation finished.',
                caseNumber: 'SAMPLE-CR-0147',
                matchedOn: 'Full name and date of birth. The middle name was not given.',
              },
            ],
          }
        : { result: 'CLEAR', detail: 'No records found.' },
      sanctions: { result: 'CLEAR', detail: 'No match.' },
    }),
  },
  // The numbers are dropped here on purpose. Only the token goes back.
  vault: {
    simulated: true,
    keep: async () => ({ token: `sim_${randomBytes(12).toString('hex')}` }),
  },
  mail: { simulated: true, send: async () => undefined },
  payouts: {
    simulated: true,
    payments: (periodEnd, rows) => ({
      name: `payments-${periodEnd}-sample.csv`,
      mediaType: 'text/csv',
      body: toCsv(
        [
          { key: 'payee', label: 'payee' },
          { key: 'last4', label: 'account_ending' },
          { key: 'amount', label: 'amount' },
          { key: 'date', label: 'period_end' },
        ],
        rows.map((row) => ({ ...row, date: periodEnd })),
      ),
    }),
    ledger: (name, rows) => ({
      name: `ledger-${name}-sample.csv`,
      mediaType: 'text/csv',
      body: toCsv(
        ['date', 'account', 'debit', 'credit', 'memo'].map((key) => ({ key, label: key })),
        rows,
      ),
    }),
  },
  files: createSealer(secret),
  // A tax ID ending in 9 is unknown, as with an NPN.
  businesses: {
    source: 'Business registry simulator',
    simulated: true,
    find: async (taxId) =>
      taxId.endsWith('9')
        ? null
        : {
            name: `Sample Agency ${taxId.slice(-4)} LLC`,
            addressLine: `${Number(taxId.slice(-3)) + 100} Registry Road`,
            city: 'Columbus',
            homeState: 'OH',
            postalCode: '43004',
          },
  },
  training: {
    source: 'Training provider simulator',
    simulated: true,
    completed: async (npn) =>
      npn.endsWith('6')
        ? []
        : [
            {
              course: AML_COURSE,
              provider: 'LIMRA (sample)',
              completedOn: addMonths(today(), -8),
            },
            // An NPN ending in 4 has also done continuing education, with hours for one state.
            ...(npn.endsWith('4')
              ? [
                  {
                    course: 'Ethics refresher (sample)',
                    provider: 'Kaplan (sample)',
                    completedOn: addMonths(today(), -2),
                    hours: 3,
                    state: 'OH',
                    kind: 'ETHICS',
                  },
                ]
              : []),
          ],
  },
  identity: demoIdentity(),
});
