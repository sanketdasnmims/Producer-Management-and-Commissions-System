import type { Policy } from './types.js';
import { LINE_NAMES, showDate, words } from './format.js';
import { type Column, Money, Table, Tag } from './ui.js';

export const policyColumns: readonly Column<Policy>[] = [
  { name: 'Policy', show: (policy) => policy.number },
  { name: 'Customer', show: (policy) => policy.customer },
  { name: 'Product', show: (policy) => policy.product },
  { name: 'Line', extra: true, show: (policy) => LINE_NAMES[policy.productLine] },
  { name: 'State', show: (policy) => policy.state },
  {
    name: 'Sellers',
    show: (policy) =>
      policy.sellers
        .map((seller) =>
          policy.sellers.length > 1 ? `${seller.name} ${Number(seller.pct)}%` : seller.name,
        )
        .join(', '),
  },
  { name: 'Sold', show: (policy) => showDate(policy.saleDate) },
  {
    name: 'Status',
    show: (policy) => (
      <Tag tone={policy.status === 'IN_FORCE' ? 'good' : 'plain'}>
        {policy.status === 'IN_FORCE' ? 'In force' : words(policy.endReason ?? policy.status)}
      </Tag>
    ),
  },
  {
    name: 'Yearly premium',
    number: true,
    show: (policy) => <Money value={policy.annualPremium} />,
  },
];

export const PolicyTable = ({
  policies,
  open,
  columns = policyColumns,
}: {
  readonly policies: readonly Policy[];
  readonly open?: (policy: Policy) => void;
  readonly columns?: readonly Column<Policy>[];
}) => (
  <Table
    label="Policies"
    empty="No policy matches."
    rows={policies}
    rowKey={(policy) => policy.id}
    {...(open ? { open } : {})}
    columns={columns}
  />
);
