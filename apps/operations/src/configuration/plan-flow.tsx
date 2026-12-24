import { formatMoney } from '@pmc/domain';
import { type Configuration, Problem, Trace } from '@pmc/ui';
import { type ReactNode, useState } from 'react';
import { Link } from 'react-router';
import { useDraft } from './draft.js';
import { SaleFields } from './sale-fields.js';
import { useNextMonth } from './shared.js';
import { type WhatIfLine, useSale, useWhatIf } from './what-if.js';

type Plan = Configuration['plans'][number];
type Tone = 'plain' | 'rule' | 'money';

interface FlowNode {
  readonly key: string;
  readonly column: number;
  readonly row: number;
  readonly tone: Tone;
  readonly title: string;
  readonly value: string;
  readonly note: string;
  /** The nodes that feed this one. */
  readonly from: readonly string[];
}

const [WIDTH, HEIGHT, GAP_X, GAP_Y] = [152, 88, 26, 18];
const left = (node: FlowNode): number => node.column * (WIDTH + GAP_X);
const top = (node: FlowNode): number => node.row * (HEIGHT + GAP_Y);

const perUnit = (plan: Plan): boolean => plan.method === 'PEPM' || plan.method === 'FLAT_AMOUNT';
const rateText = (plan: Plan, rate: string): string =>
  perUnit(plan) ? formatMoney(rate) : `${Number(rate)}%`;

const buildNodes = (
  plan: Plan,
  sale: { readonly premium: string; readonly employees: string; readonly policyYear: number },
  own: WhatIfLine | undefined,
  overrides: readonly WhatIfLine[],
  problems: readonly string[],
): FlowNode[] => {
  const basis =
    plan.basis === 'LIVES' ? `${sale.employees} employees` : formatMoney(sale.premium || '0');
  const total = [own, ...overrides].reduce((sum, line) => sum + Number(line?.amount ?? 0), 0);
  const nodes: FlowNode[] = [
    {
      key: 'sale',
      column: 0,
      row: 0,
      tone: 'plain',
      title: 'Sale',
      value: basis,
      note: `Policy year ${sale.policyYear}`,
      from: [],
    },
    {
      key: 'cleared',
      column: 1,
      row: 0,
      tone: 'rule',
      title: 'Cleared to sell?',
      value: problems.length === 0 ? 'Yes' : 'Not yet',
      note: problems.length === 0 ? 'Every rule is met' : 'Pay would be held',
      from: ['sale'],
    },
    {
      key: 'share',
      column: 2,
      row: 0,
      tone: 'plain',
      title: 'Share of the sale',
      value: plan.basis === 'LIVES' ? basis : formatMoney(own?.basisAmount ?? '0'),
      note: '100% of the sale',
      from: ['cleared'],
    },
    {
      key: 'rate',
      column: 3,
      row: 0,
      tone: 'rule',
      title: plan.bands.length > 0 ? 'Tiers' : 'Rate',
      value: own ? rateText(plan, own.rate) : 'None',
      note: plan.bands.length > 0 ? `${plan.bands.length} bands` : 'By level and year',
      from: ['share'],
    },
    {
      key: 'commission',
      column: 4,
      row: 0,
      tone: 'money',
      title: own?.partyName ?? 'Commission',
      value: formatMoney(own?.amount ?? '0'),
      note: 'Commission',
      from: ['rate'],
    },
    ...overrides.flatMap((line, index): FlowNode[] => [
      {
        key: `gap-${line.partyId}`,
        column: 3,
        row: index + 1,
        tone: 'rule',
        title: 'Level difference',
        value: rateText(plan, line.rate),
        note: 'Override',
        from: ['share'],
      },
      {
        key: `override-${line.partyId}`,
        column: 4,
        row: index + 1,
        tone: 'money',
        title: line.partyName,
        value: formatMoney(line.amount),
        note: 'Override',
        from: [`gap-${line.partyId}`],
      },
    ]),
  ];
  return [
    ...nodes,
    {
      key: 'pay',
      column: 5,
      row: 0,
      tone: 'plain',
      title: 'Next payment run',
      value: formatMoney(total),
      note: 'After advances',
      from: ['commission', ...overrides.map((line) => `override-${line.partyId}`)],
    },
  ];
};

/**
 * CFG-6: the whole plan as a picture, with a real calculation running through it. Choosing a step
 * explains it and opens the setting behind it.
 */
export const PlanFlow = ({
  config,
  plan,
}: {
  readonly config: Configuration;
  readonly plan: Plan;
}) => {
  const { sale, loading, change } = useSale(config, plan.code);
  const { data, error } = useWhatIf(sale);
  const [chosen, setChosen] = useState('rate');
  if (loading) return <p className="quiet">Loading</p>;
  if (!sale) return <p className="note">Add a product and a producer first.</p>;
  const seller = sale.sellers[0]?.partyId;
  const outcome = data?.withChanges ?? data?.now;
  const own = outcome?.lines.find((line) => line.partyId === seller && line.kind === 'COMMISSION');
  const overrides = outcome?.lines.filter((line) => line.kind === 'OVERRIDE') ?? [];
  const nodes = buildNodes(plan, sale, own, overrides, data?.notes ?? []);
  const byKey = new Map(nodes.map((node) => [node.key, node]));
  const selected = byKey.get(chosen) ?? nodes[0];
  const rows = Math.max(...nodes.map((node) => node.row)) + 1;
  const line =
    selected?.key === 'rate' || selected?.key === 'commission'
      ? own
      : overrides.find((item) => selected?.key.endsWith(item.partyId));
  return (
    <div className="stack wide">
      <SaleFields config={config} basis={plan.basis} sale={sale} change={change} />
      <Problem error={error} />
      {own?.holdReason ? <p className="note hold">{own.holdReason}</p> : null}
      {data?.withChanges ? (
        <p className="note accent">This includes your changes that are not live yet.</p>
      ) : null}
      <div className="flow" tabIndex={0} role="region" aria-label="How the plan works">
        <div
          className="flow-canvas"
          style={{ width: 6 * WIDTH + 5 * GAP_X, height: rows * (HEIGHT + GAP_Y) - GAP_Y }}
        >
          <svg aria-hidden width="100%" height="100%">
            {nodes.flatMap((node) =>
              node.from.map((key) => {
                const source = byKey.get(key);
                if (!source) return null;
                const [x1, y1] = [left(source) + WIDTH, top(source) + HEIGHT / 2];
                const [x2, y2] = [left(node), top(node) + HEIGHT / 2];
                const middle = (x1 + x2) / 2;
                return (
                  <path
                    key={`${key}-${node.key}`}
                    d={`M${x1} ${y1} C${middle} ${y1} ${middle} ${y2} ${x2} ${y2}`}
                  />
                );
              }),
            )}
          </svg>
          {nodes.map((node) => (
            <button
              key={node.key}
              type="button"
              className={`flow-node ${node.tone}`}
              aria-pressed={selected?.key === node.key}
              style={{ left: left(node), top: top(node), width: WIDTH, height: HEIGHT }}
              onClick={() => setChosen(node.key)}
            >
              <span className="small">{node.title}</span>
              <strong>{node.value}</strong>
              <span className="small quiet">{node.note}</span>
            </button>
          ))}
        </div>
      </div>
      {selected ? (
        <section className="note stack" aria-live="polite">
          <h2>{selected.title}</h2>
          <NodeDetail config={config} plan={plan} node={selected.key} notes={data?.notes ?? []} />
          {line ? <Trace steps={line.trace} /> : null}
        </section>
      ) : null}
    </div>
  );
};

const NodeDetail = ({
  config,
  plan,
  node,
  notes,
}: {
  readonly config: Configuration;
  readonly plan: Plan;
  readonly node: string;
  readonly notes: readonly string[];
}): ReactNode => {
  const { edit } = useDraft();
  const next = useNextMonth();
  if (node === 'sale') {
    return (
      <p>
        This plan pays on {plan.basis === 'LIVES' ? 'covered employees' : 'premium'}. What a plan
        pays on never changes, so past pay can always be explained. To pay on something else, copy
        the plan.
      </p>
    );
  }
  if (node === 'cleared') {
    return (
      <>
        {notes.length > 0 ? (
          <p>{notes.join(' ')}</p>
        ) : (
          <p>License, appointment, training, checks and cover are all in place.</p>
        )}
        <p>
          <Link to="/configuration/rules">Change the selling rules</Link>
        </p>
      </>
    );
  }
  if (node === 'share') {
    return (
      <p>
        A sale can be split between producers, each on a different plan. Shares must total 100%.{' '}
        <Link to={`/configuration/plans/${plan.code}/try`}>Try a split</Link>
      </p>
    );
  }
  if (node === 'pay') {
    return (
      <p>
        Everything earned waits for the next run, where one person prepares and another approves.{' '}
        <Link to="/production/runs">Open payment runs</Link>
      </p>
    );
  }
  if (node.startsWith('gap') || node.startsWith('override')) {
    return (
      <div className="stack tight">
        <p>
          Each upline earns the difference between its rate and the highest rate below it. On
          renewals this follows{' '}
          {plan.renewalHierarchy === 'AT_ISSUE'
            ? 'the hierarchy on the day of the sale.'
            : "today's hierarchy."}
        </p>
        <div>
          <button
            type="button"
            className="button"
            onClick={() =>
              edit({
                type: 'SET_PLAN',
                planCode: plan.code,
                name: plan.name,
                renewalHierarchy: plan.renewalHierarchy,
                advanceCap: plan.advanceCap,
              })
            }
          >
            Change who earns on renewals
          </button>
        </div>
      </div>
    );
  }
  if (plan.bands.length > 0) {
    return (
      <p>
        {plan.method === 'WHOLE_TIER'
          ? 'Reaching a tier pays its rate on everything.'
          : 'Each part of the premium earns the rate of the tier it falls in.'}{' '}
        <Link to={`/configuration/plans/${plan.code}/rates`}>See the tiers</Link>
      </p>
    );
  }
  return (
    <div className="row">
      <Link className="button" to={`/configuration/plans/${plan.code}/rates`}>
        See every rate
      </Link>
      <button
        type="button"
        className="button"
        onClick={() =>
          edit({
            type: 'SET_RATE',
            planCode: plan.code,
            productCode: null,
            level: config.rates.find((rate) => rate.planCode === plan.code)?.level ?? '',
            yearFrom: 1,
            yearTo: 99,
            effectiveFrom: next,
          })
        }
      >
        Add a rate
      </button>
    </div>
  );
};
