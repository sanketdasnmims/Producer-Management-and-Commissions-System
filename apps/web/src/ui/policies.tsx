import type { Policy } from '../types.js';
import { LINE_NAMES, showDate, words } from './format.js';
import { Ledger, Money, Tag } from './ui.js';

export const PolicyLedger = ({
  policies,
  open,
}: {
  readonly policies: readonly Policy[];
  readonly open?: (policy: Policy) => void;
}) => (
  <Ledger
    label="Policies"
    empty="No policy matches."
    rows={policies}
    rowKey={(policy) => policy.id}
    {...(open ? { open } : {})}
    columns={[
      { name: 'Policy', show: (policy) => policy.number },
      { name: 'Customer', show: (policy) => policy.customer },
      {
        name: 'Product',
        show: (policy) => (
          <>
            {policy.product}
            <br />
            <span className="quiet small">
              {LINE_NAMES[policy.productLine]}, {policy.state}
            </span>
          </>
        ),
      },
      {
        name: 'Sellers',
        show: (policy) =>
          policy.sellers.map((seller) => (
            <div key={seller.name}>
              {seller.name} {policy.sellers.length > 1 ? `${seller.pct}%` : ''}
            </div>
          )),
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
    ]}
  />
);
