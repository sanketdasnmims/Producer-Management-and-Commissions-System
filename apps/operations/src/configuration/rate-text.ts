import { formatMoney } from '@pmc/domain';
import type { Rate } from '@pmc/ui';

export const yearsOf = (rate: Pick<Rate, 'yearFrom' | 'yearTo'>): string =>
  rate.yearTo >= 99
    ? `Year ${rate.yearFrom} on`
    : rate.yearFrom === rate.yearTo
      ? `Year ${rate.yearFrom}`
      : `Years ${rate.yearFrom} to ${rate.yearTo}`;

type Banded = Pick<Rate, 'ageFrom' | 'ageTo' | 'amountFrom' | 'amountTo'>;
const dollars = (value: string): string => formatMoney(value).replace(/\.00$/, '');
/** Age and face amount in words. Empty when the rate is for everyone. */
export const bandOf = (rate: Banded): { readonly ages: string; readonly amounts: string } => ({
  ages:
    rate.ageFrom === null
      ? ''
      : Number(rate.ageTo) >= 120
        ? `${rate.ageFrom} and over`
        : `${rate.ageFrom} to ${rate.ageTo}`,
  amounts:
    rate.amountFrom === null
      ? ''
      : Number(rate.amountTo) >= 99_999_999_999
        ? `${dollars(rate.amountFrom)} and over`
        : `${dollars(rate.amountFrom)} to ${dollars(rate.amountTo ?? '0')}`,
});

const number = (value: string | number | null): string =>
  value === null ? '' : String(Number(value));
/** Rates with the same key sit on one row of the grid. */
export const keyOf = (rate: Banded & Pick<Rate, 'level' | 'state' | 'productCode'>): string =>
  [
    rate.level,
    rate.state ?? '',
    rate.productCode ?? '',
    number(rate.ageFrom),
    number(rate.ageTo),
    number(rate.amountFrom),
    number(rate.amountTo),
  ].join('|');
