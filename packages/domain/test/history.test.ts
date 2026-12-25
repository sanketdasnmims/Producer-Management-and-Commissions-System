import { describe, expect, it } from 'vitest';
import { changedValues, spokenText } from '../src/index.js';

describe('history in plain words (UX-06)', () => {
  it('writes dates and amounts as everywhere else', () => {
    expect(spokenText('lapsed on 2026-12-05')).toBe('Lapsed on Dec 5, 2026');
    expect(spokenText('monthly run to 2026-07-31, 2 people')).toBe(
      'Monthly run to Jul 31, 2026, 2 people',
    );
    expect(spokenText('Cover of 1000000.00 until 2027-01-31')).toBe(
      'Cover of $1,000,000.00 until Jan 31, 2027',
    );
    expect(spokenText('$1,581.00 released')).toBe('$1,581.00 released');
    expect(spokenText('NL-200038, Whole Life 10, TX')).toBe('NL-200038, Whole Life 10, TX');
  });

  it('shows what changed, and not the same amount written another way', () => {
    expect(
      changedValues(
        { limit: '1000000.00', expiresOn: '2026-12-24', carrier: 'A', partyId: '1' },
        { limit: 1000000, expiresOn: '2027-12-24', carrier: 'A', partyId: '2' },
      ),
    ).toEqual([{ name: 'Expires on', from: 'Dec 24, 2026', to: 'Dec 24, 2027' }]);
    expect(
      changedValues(
        {
          limit: 1000000,
          maxRecoveryPct: '50.00',
          rule: 'FIRST_BUSINESS',
          on: true,
          states: ['TX'],
        },
        { limit: 2000000, maxRecoveryPct: '25', rule: 'NONE', on: false, states: [] },
      ),
    ).toEqual([
      { name: 'Limit', from: '$1,000,000', to: '$2,000,000' },
      { name: 'Max recovery', from: '50%', to: '25%' },
      { name: 'Rule', from: 'first business', to: 'none' },
      { name: 'On', from: 'yes', to: 'no' },
      { name: 'States', from: 'TX', to: 'none' },
    ]);
  });
});
