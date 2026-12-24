import { Details, Load, Money, Page, Section, Table, showDate, METHODS, PAID_ON } from '@pmc/ui';
import { formatMoney } from '@pmc/domain';
import { usePageLabel } from '../settings.js';

interface Rate {
  readonly productCode: string | null;
  readonly state: string | null;
  readonly yearFrom: number;
  readonly yearTo: number;
  readonly value: string;
}
interface Contract {
  readonly since: string | null;
  readonly level: string | null;
  readonly words: string[];
  readonly uplines: { readonly name: string; readonly line: string }[];
  readonly places: { readonly line: string; readonly states: string[] }[];
  readonly plans: {
    readonly line: string;
    readonly name: string;
    readonly method: string;
    readonly basis: string;
    readonly bands: { readonly upTo: string | null; readonly ratePct: string }[];
    readonly excessRatePct: string | null;
    readonly rates: Rate[];
  }[];
  readonly upcoming: { readonly on: string; readonly text: string }[];
  readonly signed: { readonly id: string; readonly name: string } | null;
}

const years = ({ yearFrom, yearTo }: Rate): string =>
  yearFrom === yearTo
    ? `Year ${yearFrom}`
    : yearTo >= 99
      ? `Year ${yearFrom} and later`
      : `Years ${yearFrom} to ${yearTo}`;

/** FIX-41: what this producer is paid and under which terms, from the values pay is worked out with. */
export const ContractPage = () => {
  const title = usePageLabel('contract');
  return (
    <Load<Contract> path="/me/contract">
      {(contract) => (
        <Page
          title={title}
          lead="Your level, rates and terms today."
          actions={
            contract.signed ? (
              <a className="button" href={`/api/me/documents/${contract.signed.id}/file`}>
                Open my signed contract
              </a>
            ) : null
          }
        >
          <Section title="Your terms">
            <Details
              rows={[
                ['Commission level', contract.level ?? 'No contract today'],
                ['With us since', showDate(contract.since)],
                [
                  'Upline',
                  contract.uplines
                    .map((item) =>
                      item.line === 'every line' ? item.name : `${item.name} for ${item.line}`,
                    )
                    .join(', ') || 'None. You deal with us directly.',
                ],
                ...contract.places.map(
                  (place) => [`${place.line} approved in`, place.states.join(', ')] as const,
                ),
              ]}
            />
            <ul className="stack tight">
              {contract.words.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </Section>
          {contract.upcoming.length > 0 ? (
            <Section title="What changes next">
              <ul className="rows">
                {contract.upcoming.map((item) => (
                  <li key={`${item.on}${item.text}`}>
                    <span className="grow">{item.text}</span>
                    <span className="quiet">{showDate(item.on)}</span>
                  </li>
                ))}
              </ul>
            </Section>
          ) : null}
          {contract.plans.map((plan) => (
            <Section
              key={plan.line}
              title={`${plan.line}: ${plan.name}`}
              about={`${METHODS[plan.method] ?? ''}. ${PAID_ON[plan.basis] ?? ''}.`}
            >
              {plan.bands.length > 0 ? (
                <Table
                  label={`Tiers for ${plan.line}`}
                  empty=""
                  rows={plan.bands.map((band, index) => ({
                    ...band,
                    from: plan.bands[index - 1]?.upTo ?? '0',
                  }))}
                  rowKey={(band) => band.upTo ?? 'last'}
                  columns={[
                    {
                      name: 'Premium this year',
                      show: (band) =>
                        band.upTo
                          ? `${formatMoney(band.from)} to ${formatMoney(band.upTo)}`
                          : `Above ${formatMoney(band.from)}`,
                    },
                    { name: 'Your rate', number: true, show: (band) => `${Number(band.ratePct)}%` },
                  ]}
                />
              ) : (
                <Table
                  label={`Rates for ${plan.line}`}
                  empty="No rate is set for your level yet. Ask us about it."
                  rows={plan.rates}
                  rowKey={(rate) => JSON.stringify(rate)}
                  columns={[
                    { name: 'Policy year', show: years },
                    { name: 'State', show: (rate) => rate.state ?? 'Every state' },
                    ...(plan.rates.some((rate) => rate.productCode)
                      ? [
                          {
                            name: 'Product',
                            show: (rate: Rate) => rate.productCode ?? 'Every product',
                          },
                        ]
                      : []),
                    {
                      name: 'Your rate',
                      number: true,
                      show: (rate) =>
                        plan.method === 'FLAT_AMOUNT' || plan.method === 'PEPM' ? (
                          <Money value={rate.value} />
                        ) : (
                          `${Number(rate.value)}%`
                        ),
                    },
                  ]}
                />
              )}
            </Section>
          ))}
        </Page>
      )}
    </Load>
  );
};
