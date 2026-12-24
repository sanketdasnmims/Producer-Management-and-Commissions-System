import {
  type Configuration,
  ExportLink,
  LINE_NAMES,
  Load,
  Page,
  Pills,
  type Policy,
  PolicyTable,
  plural,
  policyColumns,
  words,
} from '@pmc/ui';
import type { ProductLine } from '@pmc/domain';
import { useNavigate } from 'react-router';
import { SavedViews, useColumns, useFilter, useMoreFilters } from '../lists.js';
import { Find } from './parts.js';
import { SaleDrawer } from './sale.js';

const PolicyList = ({
  policies,
  query,
}: {
  readonly policies: Policy[];
  readonly query: string;
}) => {
  const navigate = useNavigate();
  const more = useMoreFilters(policies, [
    { key: 'state', label: 'State', of: (row) => row.state },
    { key: 'product', label: 'Product', of: (row) => row.product },
    { key: 'seller', label: 'Seller', of: (row) => row.sellers.map((seller) => seller.name) },
    {
      key: 'status',
      label: 'Status',
      of: (row) => (row.status === 'IN_FORCE' ? row.status : (row.endReason ?? row.status)),
      name: words,
    },
  ]);
  const columns = useColumns<Policy>('policies', policyColumns);
  return (
    <>
      <div className="row between">
        <span className="quiet small">{plural(more.rows.length, 'policy', 'policies')}</span>
        <span className="row">
          {more.button}
          {columns.button}
          <SavedViews />
          <ExportLink href={`/export/policies?${query}`} />
        </span>
      </div>
      <PolicyTable
        policies={more.rows}
        columns={columns.columns}
        open={(policy) => void navigate(`/production/policies/${policy.id}`)}
      />
    </>
  );
};

export const PoliciesPage = () => {
  const [search, setSearch] = useFilter<string>('find', '');
  const [asked, setLine] = useFilter<string>('line', 'ALL');
  const [adding, setAdding] = useFilter<string>('new', '');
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
      </div>
      <Load<Policy[]> path={`/policies?${query}${line === 'ALL' ? '' : `&line=${line}`}`}>
        {(policies) => (
          <>
            <PolicyList policies={policies} query={query} />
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
