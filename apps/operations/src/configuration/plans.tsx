import {
  type Assignment,
  type Configuration,
  LINE_NAMES,
  Page,
  Table,
  plural,
  showDate,
  words,
} from '@pmc/ui';
import { useState } from 'react';
import { NavLink, Navigate, useNavigate, useParams } from 'react-router';
import { PlanFlow } from './plan-flow.js';
import { PlanTry } from './plan-try.js';
import { RateGrid, ScheduleUpload } from './rates.js';
import { EditButton, Setup, useNextMonth } from './shared.js';
import { useDraft } from './draft.js';

type Plan = Configuration['plans'][number];

export const PAID_ON: Record<string, string> = {
  COLLECTED: 'Premium as it is collected',
  WRITTEN: 'Premium when the policy is issued',
  LIVES: 'Covered employees each month',
  ACCOUNT_VALUE: 'Account value',
};
export const METHODS: Record<string, string> = {
  PERCENT: 'Percent by policy year',
  FLAT_AMOUNT: 'Flat amount',
  MARGINAL_TIER: 'Tiers, each band at its own rate',
  WHOLE_TIER: 'Tiers, one rate for everything',
  PEPM: 'Dollars per employee',
  TRAIL: 'Trail on account value',
  TARGET_EXCESS: 'Target and excess premium',
};

export const onPlan = (config: Configuration, code: string): Assignment[] =>
  config.assignments.filter((item) => item.planCode === code && item.effectiveTo === null);

export const PlansPage = () => {
  const navigate = useNavigate();
  return (
    <Setup
      title="Commission plans"
      lead="How each producer is paid. Open one to see how it works, change rates or try it."
      actions={
        <EditButton
          anchor="new-plan"
          change={{ type: 'CREATE_PLAN', method: 'PERCENT', basis: 'COLLECTED' }}
        >
          New plan
        </EditButton>
      }
    >
      {(config) => (
        <Table
          label="Commission plans"
          empty="No plans yet. Add the first one, then its rates."
          rows={config.plans}
          rowKey={(plan) => plan.code}
          open={(plan) => void navigate(`/configuration/plans/${plan.code}/flow`)}
          columns={[
            { name: 'Plan', show: (plan) => plan.name },
            { name: 'How it pays', show: (plan) => METHODS[plan.method] ?? words(plan.method) },
            { name: 'Paid on', show: (plan) => PAID_ON[plan.basis] ?? words(plan.basis) },
            {
              name: 'Producers',
              number: true,
              show: (plan) => onPlan(config, plan.code).length,
            },
            {
              name: 'Policies',
              number: true,
              show: (plan) =>
                config.policiesByPlan.find((item) => item.planCode === plan.code)?.policies ?? 0,
            },
          ]}
        />
      )}
    </Setup>
  );
};

const PlanProducers = ({
  config,
  plan,
}: {
  readonly config: Configuration;
  readonly plan: Plan;
}) => {
  const { edit } = useDraft();
  const next = useNextMonth();
  const [chosen, setChosen] = useState('');
  const people = [
    ...new Map(config.assignments.map((item) => [item.partyId, item.partyName])).entries(),
  ];
  const line = onPlan(config, plan.code)[0]?.productLine ?? 'LIFE';
  return (
    <div className="stack">
      <Table
        label="Producers on this plan"
        empty="No one is on this plan yet."
        rows={config.assignments.filter((item) => item.planCode === plan.code)}
        rowKey={(item) => item.id}
        columns={[
          { name: 'Producer', show: (item) => item.partyName },
          { name: 'For', show: (item) => LINE_NAMES[item.productLine] },
          { name: 'From', show: (item) => showDate(item.effectiveFrom) },
          { name: 'To', show: (item) => (item.effectiveTo ? showDate(item.effectiveTo) : 'Now') },
        ]}
      />
      <div className="row end">
        <label className="field">
          Put a producer on this plan
          <select value={chosen} onChange={(event) => setChosen(event.target.value)}>
            <option value="">Choose</option>
            {people.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="button"
          data-agent="ASSIGN_PLAN"
          disabled={!chosen}
          onClick={() =>
            edit({
              type: 'ASSIGN_PLAN',
              partyId: chosen,
              partyName: people.find(([id]) => id === chosen)?.[1] ?? '',
              productLine: line,
              planCode: plan.code,
              effectiveFrom: next,
            })
          }
        >
          Choose a start date
        </button>
      </div>
      <p className="quiet small">
        Two producers on one policy can each be on a different plan. New producers appear here after
        their first plan is set on their profile.
      </p>
    </div>
  );
};

const TABS = [
  ['flow', 'How it works'],
  ['rates', 'Rates'],
  ['producers', 'Producers'],
  ['try', 'Try it'],
] as const;

export const PlanPage = () => {
  const { code = '', tab = 'flow' } = useParams();
  const next = useNextMonth();
  return (
    <Setup>
      {(config) => {
        const plan = config.plans.find((item) => item.code === code);
        if (!plan) return <Navigate to="/configuration/plans" replace />;
        const people = onPlan(config, code).length;
        return (
          <Page
            title={plan.name}
            lead={`${METHODS[plan.method] ?? ''}, paid on ${(PAID_ON[plan.basis] ?? '').toLowerCase()}. ${plural(people, 'producer')}.`}
            actions={
              <>
                <EditButton
                  anchor="copy-plan"
                  change={{
                    type: 'CREATE_PLAN',
                    name: `${plan.name} copy`,
                    method: plan.method,
                    basis: plan.basis,
                    bands: plan.bands,
                  }}
                >
                  Copy plan
                </EditButton>
                <EditButton
                  anchor="SET_PLAN"
                  change={{
                    type: 'SET_PLAN',
                    planCode: code,
                    name: plan.name,
                    renewalHierarchy: plan.renewalHierarchy,
                  }}
                >
                  Plan settings
                </EditButton>
              </>
            }
          >
            <nav className="tabs" aria-label="Plan">
              {TABS.map(([key, label]) => (
                <NavLink key={key} to={`/configuration/plans/${code}/${key}`}>
                  {label}
                </NavLink>
              ))}
            </nav>
            {tab === 'flow' ? <PlanFlow config={config} plan={plan} /> : null}
            {tab === 'rates' ? (
              <div className="stack">
                <p className="quiet">
                  {plan.bands.length > 0
                    ? 'Tiers stay fixed so past pay can always be explained. To change them, copy the plan.'
                    : 'Choose a rate to change it. A change starts on a date you pick; older sales keep their rate.'}
                </p>
                <RateGrid config={config} planCode={code} />
                {plan.bands.length === 0 ? (
                  <>
                    <div>
                      <EditButton
                        anchor="new-rate"
                        change={{
                          type: 'SET_RATE',
                          planCode: code,
                          productCode: null,
                          yearFrom: 1,
                          yearTo: 99,
                          effectiveFrom: next,
                        }}
                      >
                        Add a rate
                      </EditButton>
                    </div>
                    <ScheduleUpload />
                  </>
                ) : null}
              </div>
            ) : null}
            {tab === 'producers' ? <PlanProducers config={config} plan={plan} /> : null}
            {tab === 'try' ? <PlanTry config={config} plan={plan} /> : null}
          </Page>
        );
      }}
    </Setup>
  );
};
