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
import { useNavigate } from 'react-router';
import { SavedViews, useFilter } from '../lists.js';
import { Find } from './parts.js';
import { SaleDrawer } from './sale.js';

export const PoliciesPage = () => {
  const [search, setSearch] = useFilter<string>('find', '');
  const [asked, setLine] = useFilter<string>('line', 'ALL');
  const [adding, setAdding] = useFilter<string>('new', '');
  const navigate = useNavigate();
  const line = asked in LINE_NAMES ? (asked as ProductLine) : 'ALL';
  const query = `search=${encodeURIComponent(search)}`;
  return (
    <Page
      title="Policies"
      actions={
        <button type="button" className="button main" onClick={() => setAdding('1')}>
          Record a sale
        </button>
      }
    >
      <div className="toolbar">
        <Find
          label="Find a policy or customer"
          hint="Policy or customer"
          value={search}
          change={setSearch}
        />
        <Pills<ProductLine | 'ALL'>
          label="Product line"
          value={line}
          choose={setLine}
          options={[
            { key: 'ALL', label: 'All' },
            ...Object.entries(LINE_NAMES).map(([key, label]) => ({
              key: key as ProductLine,
              label,
            })),
          ]}
        />
        <span className="push row">
          <SavedViews />
          <ExportLink href={`/export/policies?${query}`} />
        </span>
      </div>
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
      {adding ? (
        <Load<Configuration> path="/configuration">
          {(config) => <SaleDrawer config={config} close={() => setAdding('')} />}
        </Load>
      ) : null}
    </Page>
  );
};
