import { addMonths } from '@pmc/domain';
import type { Ports } from './registry.js';

/**
 * Stand-ins used until real connections exist. They are deterministic, so tests and demos repeat,
 * and they send nothing anywhere. The last digit of the NPN chooses the case:
 * 7 has a possible background finding, 8 has a regulatory action, 9 is unknown to the registry.
 */
export const samplePorts = (today: () => string): Ports => ({
  registry: {
    find: async (npn) => {
      if (npn.endsWith('9')) return null;
      const from = addMonths(today(), -30);
      const to = addMonths(today(), 14);
      const states = ['TX', 'OH', 'FL'];
      return {
        name: '',
        licenses: states.flatMap((state, index) =>
          ['LIFE', 'HEALTH', 'PROPERTY_CASUALTY'].map((lineOfAuthority, line) => ({
            state,
            number: `${state}-${npn}-${index}${line}`,
            lineOfAuthority,
            status: 'ACTIVE' as const,
            effectiveFrom: from,
            expiresOn: to,
          })),
        ),
        regulatoryActions: npn.endsWith('8') ? ['Fine for late address change, OH, 2023'] : [],
      };
    },
  },
  appointments: {
    file: async ({ npn, state }) => ({
      accepted: true,
      reference: `SAMPLE-${state}-${npn}`,
      note: 'Sample filing. Nothing was sent to NIPR.',
    }),
  },
  screening: {
    order: async ({ npn }) => ({
      background: npn.endsWith('7')
        ? { result: 'REVIEW', detail: 'A possible felony record needs a compliance decision.' }
        : { result: 'CLEAR', detail: 'No records found.' },
      sanctions: { result: 'CLEAR', detail: 'No match.' },
    }),
  },
});
