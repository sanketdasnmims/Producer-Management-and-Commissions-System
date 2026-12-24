/** The ready-made reports, by the name in their address. */
export const REPORTS: Record<string, readonly [title: string, about: string]> = {
  'commission-by-line': [
    'Commission by line',
    'Earned by product line, checked against the ledger.',
  ],
  persistency: ['Persistency', 'How much premium lasted 13 months.'],
  chargebacks: ['Chargebacks', 'Commission taken back, and why.'],
  'advances-owed': ['Advances owed', 'Paid early and not yet earned back.'],
  'expiring-licenses': ['Expiring licenses', 'Licenses, cover and documents that end soon.'],
  'time-to-onboard': ['Time to onboard', 'How long applications take.'],
  'year-end': ['Year-end totals', 'Cash paid to each payee, for 1099 preparation.'],
};
