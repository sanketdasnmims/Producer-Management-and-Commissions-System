import { type Configuration, Field } from '@pmc/ui';
import type { Sale } from './what-if.js';
import { useSellers } from './what-if.js';

/** The pretend sale behind the plan's flow and its "Try it" tab. */
export const SaleFields = ({
  config,
  basis,
  sale,
  change,
}: {
  readonly config: Configuration;
  readonly basis: string;
  readonly sale: Sale;
  readonly change: (next: Partial<Sale>) => void;
}) => {
  const sellers = useSellers();
  const [first] = sale.sellers;
  return (
    <div className="form-grid">
      {sale.sellers.length === 1 && first ? (
        <Field label="Producer">
          <select
            value={first.partyId}
            onChange={(event) => change({ sellers: [{ ...first, partyId: event.target.value }] })}
          >
            {sellers.map((seller) => (
              <option key={seller.id} value={seller.id}>
                {seller.name}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
      <Field label="Product">
        <select
          value={sale.productCode}
          onChange={(event) => change({ productCode: event.target.value })}
        >
          {config.products.map((product) => (
            <option key={product.code} value={product.code}>
              {product.name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="State">
        <input
          value={sale.state}
          maxLength={2}
          onChange={(event) => change({ state: event.target.value.toUpperCase() })}
        />
      </Field>
      {basis === 'LIVES' ? (
        <Field label="Employees">
          <input
            inputMode="numeric"
            value={sale.employees}
            onChange={(event) => change({ employees: event.target.value.replace(/\D/g, '') })}
          />
        </Field>
      ) : (
        <Field label={basis === 'ACCOUNT_VALUE' ? 'Account value' : 'Yearly premium'}>
          <input
            inputMode="decimal"
            value={sale.premium}
            onChange={(event) => change({ premium: event.target.value.replace(/[^\d.]/g, '') })}
          />
        </Field>
      )}
      {config.rates.some((rate) => rate.ageFrom !== null) ? (
        <Field label="Insured’s age">
          <input
            type="number"
            min={0}
            max={120}
            value={sale.insuredAge ?? ''}
            onChange={(event) =>
              change({ insuredAge: event.target.value ? Number(event.target.value) : null })
            }
          />
        </Field>
      ) : null}
      {config.rates.some((rate) => rate.amountFrom !== null) ? (
        <Field label="Face amount">
          <input
            inputMode="decimal"
            value={sale.faceAmount ?? ''}
            onChange={(event) => change({ faceAmount: event.target.value.replace(/[^\d.]/g, '') })}
          />
        </Field>
      ) : null}
      <Field label="Policy year">
        <input
          type="number"
          min={1}
          max={30}
          value={sale.policyYear}
          onChange={(event) =>
            change({ policyYear: Math.min(30, Math.max(1, Number(event.target.value) || 1)) })
          }
        />
      </Field>
    </div>
  );
};
