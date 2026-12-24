import { type ProgramLevel, addMonths, dec, formatMoney } from '@pmc/domain';
import {
  type Configuration,
  Field,
  Figure,
  FormDrawer,
  Load,
  Money,
  Page,
  Pills,
  Problem,
  Section,
  Table,
  Tag,
  api,
  post,
  showDate,
  useAct,
  useSession,
  useLevelName,
} from '@pmc/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { LevelsEditor } from '../levels.js';

interface Comparison {
  readonly name: string;
  readonly actual: string;
  readonly scenario: string;
  readonly difference: string;
}
interface Band {
  readonly upTo: string | null;
  readonly ratePct: string;
}
type ScenarioChange =
  | {
      readonly type: 'RATE';
      readonly planCode: string;
      readonly productCode: string | null;
      readonly state: string | null;
      readonly level: string;
      readonly yearFrom: number;
      readonly yearTo: number;
      readonly value: number;
    }
  | { readonly type: 'TIERS'; readonly planCode: string; readonly bands: Band[] }
  | { readonly type: 'BONUS'; readonly programId: string; readonly levels: ProgramLevel[] };
interface Assumptions {
  readonly months: number;
  readonly growthPct: number;
  readonly lapsePct: number;
}
interface Scenario {
  readonly id: string;
  readonly name: string;
  readonly periodFrom: string;
  readonly periodTo: string;
  readonly changes: ScenarioChange[];
  readonly assumptions: Assumptions;
  readonly result: {
    readonly events: number;
    readonly total: Comparison;
    readonly commission: Comparison;
    readonly bonus: Comparison;
    readonly byLine: Comparison[];
    readonly byLevel: Comparison[];
    readonly producers: Comparison[];
    readonly posted: string;
    readonly reproduces: boolean;
    readonly forecast: { readonly actual: string; readonly scenario: string; readonly how: string };
  } | null;
  readonly createdBy: string;
  readonly createdAt: string;
}

const Difference = ({ value }: { readonly value: string }) =>
  dec(value).isZero() ? (
    <span className="quiet">No change</span>
  ) : (
    <strong>
      {dec(value).isPositive() ? '+' : ''}
      {formatMoney(value)}
    </strong>
  );

export const ScenariosPage = () => {
  const { today } = useSession();
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  return (
    <Page
      title="Scenarios"
      lead="Work out a past period again under other rates or bonuses. Live plans never change."
      actions={
        <button type="button" className="button main" onClick={() => setAdding(true)}>
          New scenario
        </button>
      }
    >
      <Load<Scenario[]> path="/scenarios">
        {(rows) => (
          <Table
            label="Scenarios"
            empty="No scenario yet. Make one to see what a change would have cost."
            rows={rows}
            rowKey={(row) => row.id}
            open={(row) => void navigate(`/production/scenarios/${row.id}`)}
            columns={[
              { name: 'Name', show: (row) => row.name },
              {
                name: 'Period',
                show: (row) => `${showDate(row.periodFrom)} to ${showDate(row.periodTo)}`,
              },
              { name: 'Changes', number: true, show: (row) => row.changes.length },
              { name: 'By', show: (row) => row.createdBy },
              {
                name: 'Difference',
                number: true,
                show: (row) =>
                  row.result ? <Difference value={row.result.total.difference} /> : 'Not run yet',
              },
            ]}
          />
        )}
      </Load>
      {adding ? (
        <FormDrawer
          title="New scenario"
          button="Create scenario"
          close={() => setAdding(false)}
          save={async (form) => {
            const { id } = await post<{ id: string }>('/scenarios', {
              name: form.text('name'),
              periodFrom: form.text('periodFrom'),
              periodTo: form.text('periodTo'),
            });
            await navigate(`/production/scenarios/${id}`);
            return 'Scenario created';
          }}
        >
          <Field label="Name">
            <input name="name" required minLength={2} placeholder="Higher first-year Life rates" />
          </Field>
          <div className="form-grid">
            <Field label="Period from">
              <input
                name="periodFrom"
                type="date"
                required
                max={today}
                defaultValue={`${addMonths(today, -6).slice(0, 7)}-01`}
              />
            </Field>
            <Field label="To">
              <input name="periodTo" type="date" required max={today} defaultValue={today} />
            </Field>
          </div>
        </FormDrawer>
      ) : null}
    </Page>
  );
};

const describe = (
  change: ScenarioChange,
  config: Configuration,
  levelName: (code: string) => string,
): string => {
  if (change.type === 'BONUS') {
    const program = config.programs.find((item) => item.id === change.programId);
    return `${program?.name ?? 'Bonus'}: ${change.levels.map((level) => `${level.name} pays ${level.bonusPct}%`).join(', ')}`;
  }
  const plan = config.plans.find((item) => item.code === change.planCode)?.name ?? change.planCode;
  return change.type === 'TIERS'
    ? `${plan}: ${change.bands.map((band) => `${band.upTo ? `up to ${formatMoney(band.upTo)}` : 'above'} ${band.ratePct}%`).join(', ')}`
    : `${plan}, ${levelName(change.level)}${change.state ? ` in ${change.state}` : ''}, ${change.yearFrom === change.yearTo ? `year ${change.yearFrom}` : `years ${change.yearFrom} to ${change.yearTo === 99 ? 'the end' : change.yearTo}`}: ${change.value}`;
};

type Kind = ScenarioChange['type'];

const ChangeDrawer = ({
  config,
  add,
  close,
}: {
  readonly config: Configuration;
  readonly add: (change: ScenarioChange) => Promise<unknown>;
  readonly close: () => void;
}) => {
  const levelName = useLevelName();
  const [kind, setKind] = useState<Kind>('RATE');
  const tiered = config.plans.filter((plan) => plan.bands && plan.bands.length > 0);
  const rated = config.plans.filter((plan) => !tiered.includes(plan));
  const plans = kind === 'TIERS' ? tiered : rated;
  const [planCode, setPlan] = useState('');
  const plan = plans.find((item) => item.code === planCode) ?? plans[0];
  const rates = config.rates.filter((rate) => rate.planCode === plan?.code);
  const [programId, setProgram] = useState(config.programs[0]?.id ?? '');
  const program = config.programs.find((item) => item.id === programId);
  const [levels, setLevels] = useState<ProgramLevel[] | null>(null);
  return (
    <FormDrawer
      title="Try a change"
      button="Add to scenario"
      wide
      close={close}
      save={async (form) => {
        if (kind === 'BONUS') {
          await add({ type: kind, programId, levels: levels ?? program?.levels ?? [] });
        } else if (kind === 'TIERS') {
          await add({
            type: kind,
            planCode: plan?.code ?? '',
            bands: (plan?.bands ?? []).map((band, index) => ({
              upTo: band.upTo,
              ratePct: form.text(`band${index}`),
            })),
          });
        } else {
          const rate = rates.find((item) => item.id === form.text('rate'));
          if (!rate) throw new Error('Choose a rate.');
          await add({
            type: kind,
            planCode: rate.planCode,
            productCode: rate.productCode,
            state: rate.state,
            level: rate.level,
            yearFrom: rate.yearFrom,
            yearTo: rate.yearTo,
            value: Number(form.text('value')),
          });
        }
        return 'Added. Run the scenario to see the effect.';
      }}
    >
      <Pills<Kind>
        label="What to change"
        value={kind}
        choose={(next) => {
          setKind(next);
          setPlan('');
        }}
        options={[
          { key: 'RATE', label: 'A rate' },
          ...(tiered.length > 0 ? [{ key: 'TIERS' as const, label: 'Tiers' }] : []),
          ...(config.programs.length > 0 ? [{ key: 'BONUS' as const, label: 'A bonus' }] : []),
        ]}
      />
      {kind === 'BONUS' ? (
        <>
          <Field label="Program">
            <select
              value={programId}
              onChange={(event) => {
                setProgram(event.target.value);
                setLevels(null);
              }}
            >
              {config.programs.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </Field>
          <LevelsEditor levels={levels ?? program?.levels ?? []} change={setLevels} />
        </>
      ) : (
        <Field label="Plan">
          <select value={plan?.code} onChange={(event) => setPlan(event.target.value)}>
            {plans.map((item) => (
              <option key={item.code} value={item.code}>
                {item.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      {kind === 'TIERS' && plan ? (
        <div className="form-grid">
          {(plan.bands ?? []).map((band, index) => (
            <Field
              key={`${plan.code}${index}`}
              label={`${band.upTo ? `Up to ${formatMoney(band.upTo)}` : 'Above'}, percent`}
            >
              <input
                name={`band${index}`}
                inputMode="decimal"
                pattern="\d+(\.\d+)?"
                required
                defaultValue={band.ratePct}
              />
            </Field>
          ))}
        </div>
      ) : null}
      {kind === 'RATE' ? (
        <div className="form-grid">
          <Field label="Rate">
            <select name="rate" key={plan?.code}>
              {rates.map((rate) => (
                <option key={rate.id} value={rate.id}>
                  {levelName(rate.level)}
                  {rate.state ? `, ${rate.state}` : ''}
                  {rate.yearFrom === 1 && rate.yearTo === 99
                    ? ''
                    : `, year ${rate.yearFrom}${rate.yearTo === rate.yearFrom ? '' : ` to ${rate.yearTo === 99 ? 'the end' : rate.yearTo}`}`}{' '}
                  (now {Number(rate.value)})
                </option>
              ))}
            </select>
          </Field>
          <Field label="New value">
            <input name="value" type="number" step="any" min={0} max={200} required />
          </Field>
        </div>
      ) : null}
    </FormDrawer>
  );
};

const CompareTable = ({
  label,
  rows,
  first,
}: {
  readonly label: string;
  readonly rows: Comparison[];
  readonly first: string;
}) => (
  <Table
    label={label}
    empty="Nothing was earned in this period."
    rows={rows}
    rowKey={(row) => row.name}
    columns={[
      { name: first, show: (row) => row.name },
      { name: 'As it was', number: true, show: (row) => <Money value={row.actual} /> },
      { name: 'In this scenario', number: true, show: (row) => <Money value={row.scenario} /> },
      { name: 'Difference', number: true, show: (row) => <Difference value={row.difference} /> },
    ]}
  />
);

const ScenarioView = ({
  scenario,
  config,
}: {
  readonly scenario: Scenario;
  readonly config: Configuration;
}) => {
  const levelName = useLevelName();
  const navigate = useNavigate();
  const client = useQueryClient();
  const act = useAct();
  const [adding, setAdding] = useState(false);
  const path = `/scenarios/${scenario.id}`;
  const save = async (next: Partial<Pick<Scenario, 'changes' | 'assumptions'>>): Promise<void> => {
    await api('PUT', path, {
      changes: scenario.changes,
      assumptions: scenario.assumptions,
      ...next,
    });
    await client.invalidateQueries();
  };
  const change = useMutation({ mutationFn: save });
  const { result } = scenario;
  return (
    <Page
      title={scenario.name}
      back={{ to: '/production/scenarios', label: 'scenarios' }}
      tags={<Tag tone="plain">Nothing here is live</Tag>}
      facts={[
        ['Period', `${showDate(scenario.periodFrom)} to ${showDate(scenario.periodTo)}`],
        ['Made by', scenario.createdBy],
      ]}
      actions={
        <>
          <button
            type="button"
            className="button"
            onClick={() =>
              act.mutate(
                { method: 'DELETE', path, said: 'Scenario deleted' },
                { onSuccess: () => void navigate('/production/scenarios') },
              )
            }
          >
            Delete
          </button>
          <button
            type="button"
            className="button main"
            disabled={act.isPending}
            onClick={() => act.mutate({ path: `${path}/run`, said: 'Worked out' })}
          >
            {act.isPending ? 'Working it out' : 'Run scenario'}
          </button>
        </>
      }
    >
      <Problem error={act.error ?? change.error} />
      <div className="columns">
        <div>
          <Section
            title="Changes to try"
            icon="plan"
            actions={
              <button type="button" className="button" onClick={() => setAdding(true)}>
                Add a change
              </button>
            }
          >
            {scenario.changes.length === 0 ? (
              <p className="quiet">None yet. Without a change, both sides come out the same.</p>
            ) : (
              <ul className="rows">
                {scenario.changes.map((item, index) => (
                  <li key={index}>
                    <span className="grow">{describe(item, config, levelName)}</span>
                    <button
                      type="button"
                      className="link-button"
                      onClick={() =>
                        change.mutate({
                          changes: scenario.changes.filter((_, at) => at !== index),
                        })
                      }
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Section>
          {result ? (
            <>
              <div className="figures">
                <Figure
                  label="As it was"
                  value={<Money value={result.total.actual} />}
                  note={`${result.events.toLocaleString('en-US')} events worked out again`}
                />
                <Figure
                  label="In this scenario"
                  value={<Money value={result.total.scenario} />}
                  note="commission and bonuses"
                />
                <Figure
                  label="Difference"
                  value={<Difference value={result.total.difference} />}
                  note={`bonuses: ${formatMoney(result.bonus.difference)}`}
                />
              </div>
              <Section title="By product line">
                <CompareTable label="By product line" first="Line" rows={result.byLine} />
              </Section>
              <Section title="By level">
                <CompareTable label="By level" first="Level" rows={result.byLevel} />
              </Section>
              <Section title="By producer" about="Biggest difference first">
                <CompareTable label="By producer" first="Producer" rows={result.producers} />
              </Section>
            </>
          ) : (
            <p className="note quiet">Run the scenario to compare it with what really happened.</p>
          )}
        </div>
        <div>
          {result ? (
            <Section title="Is it right?" icon="scale">
              <Tag tone={result.reproduces ? 'good' : 'bad'}>
                {result.reproduces ? 'Matches what was posted' : 'Does not match what was posted'}
              </Tag>
              <p className="quiet">
                {formatMoney(result.posted)} was really posted for these events. The calculation
                gave {formatMoney(result.commission.actual)} for the same events and terms.
              </p>
            </Section>
          ) : null}
          <Section title="Looking ahead" icon="chart">
            <form
              className="stack"
              key={JSON.stringify(scenario.assumptions)}
              onSubmit={(event) => {
                event.preventDefault();
                const form = new FormData(event.currentTarget);
                change.mutate({
                  assumptions: {
                    months: Number(form.get('months')),
                    growthPct: Number(form.get('growthPct')),
                    lapsePct: Number(form.get('lapsePct')),
                  },
                });
              }}
            >
              <Field label="Months ahead">
                <input
                  name="months"
                  type="number"
                  min={1}
                  max={60}
                  required
                  defaultValue={scenario.assumptions.months}
                />
              </Field>
              <Field label="Growth in sales, percent a year">
                <input
                  name="growthPct"
                  type="number"
                  step="any"
                  min={-100}
                  max={500}
                  required
                  defaultValue={scenario.assumptions.growthPct}
                />
              </Field>
              <Field label="Premium lost, percent a year">
                <input
                  name="lapsePct"
                  type="number"
                  step="any"
                  min={0}
                  max={100}
                  required
                  defaultValue={scenario.assumptions.lapsePct}
                />
              </Field>
              <button className="button">Save, then run again</button>
            </form>
            {result ? (
              <>
                <p>
                  <strong>{formatMoney(result.forecast.scenario)}</strong> in this scenario, against{' '}
                  {formatMoney(result.forecast.actual)} as it is.
                </p>
                <p className="quiet small">{result.forecast.how}</p>
              </>
            ) : null}
          </Section>
        </div>
      </div>
      {adding ? (
        <ChangeDrawer
          config={config}
          close={() => setAdding(false)}
          add={(item) => save({ changes: [...scenario.changes, item] })}
        />
      ) : null}
    </Page>
  );
};

export const ScenarioPage = () => {
  const { id = '' } = useParams();
  return (
    <Load<Configuration> path="/configuration">
      {(config) => (
        <Load<Scenario> path={`/scenarios/${id}`}>
          {(scenario) => <ScenarioView scenario={scenario} config={config} />}
        </Load>
      )}
    </Load>
  );
};
