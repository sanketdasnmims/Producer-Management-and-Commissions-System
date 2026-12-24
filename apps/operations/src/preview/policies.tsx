import {
  type Configuration,
  ExportLink,
  LINE_NAMES,
  Load,
  Page,
  Pills,
  type Policy,
  PolicyTable,
} from '@pmc/ui';
import type { ProductLine } from '@pmc/domain';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { Find } from './parts.js';
import { SaleDrawer } from './sale.js';

export const PoliciesPage = () => {
  const [search, setSearch] = useState('');
  const [selling, setSelling] = useState(false);
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const asked = params.get('line') ?? '';
  const line = asked in LINE_NAMES ? (asked as ProductLine) : 'ALL';
  const query = `search=${encodeURIComponent(search)}`;
  return (
    <Page
      title="Policies"
      actions={
        <>
          <Find
            label="Find a policy or customer"
            hint="Policy or customer"
            value={search}
            change={setSearch}
          />
          <ExportLink href={`/export/policies?${query}`} />
          <button type="button" className="button main" onClick={() => setSelling(true)}>
            Record a sale
          </button>
        </>
      }
    >
      <Pills<ProductLine | 'ALL'>
        label="Product line"
        value={line}
        choose={(key) => setParams(key === 'ALL' ? {} : { line: key }, { replace: true })}
        options={[
          { key: 'ALL', label: 'All' },
          ...Object.entries(LINE_NAMES).map(([key, label]) => ({
            key: key as ProductLine,
            label,
          })),
        ]}
      />
      <Load<Policy[]> path={`/policies?${query}${line === 'ALL' ? '' : `&line=${line}`}`}>
        {(policies) => (
          <>
            <PolicyTable
              policies={policies}
              open={(policy) => void navigate(`/production/policies/${policy.id}`)}
            />
            {policies.length >= 300 ? (
              <p className="quiet">These are the newest 300. Search to find older ones.</p>
            ) : null}
          </>
        )}
      </Load>
      {selling ? (
        <Load<Configuration> path="/configuration">
          {(config) => <SaleDrawer config={config} close={() => setSelling(false)} />}
        </Load>
      ) : null}
    </Page>
  );
};
