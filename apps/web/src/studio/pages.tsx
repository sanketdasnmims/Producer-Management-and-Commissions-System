import { addMonths } from '@pmc/domain';
import { useMutation } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { post } from '../api.js';
import { readUpload } from '../ui/upload.js';
import { useCan, useSession } from '../session/session.js';
import type { Change, ChangeSet, Configuration, Program, Rate, Standing } from '../types.js';
import { LINE_NAMES, plural, showDate, words } from '../ui/format.js';
import { StandingNote } from '../ui/standing.js';
import { Ledger, Load, Money, Page, Problem, Section, Tag } from '../ui/ui.js';
import { EffectNote, Tray, useChangeSetAction, useDraft } from './draft.js';

const useNextMonth = (): string => addMonths(`${useSession().today.slice(0, 7)}-01`, 1);

const Studio = ({
  title,
  lead,
  actions,
  children,
}: {
  readonly title: string;
  readonly lead?: string;
  readonly actions?: ReactNode;
  readonly children: (config: Configuration) => ReactNode;
}) => (
  <Load<Configuration> path="/configuration">
    {(config) => (
      <>
        <Page title={title} lead={lead} actions={actions}>
          {children(config)}
        </Page>
        <Tray />
      </>
    )}
  </Load>
);

const EditButton = ({
  anchor,
  change,
  children,
}: {
  readonly anchor: string;
  readonly change: Change;
  readonly children: ReactNode;
}) => {
  const { edit } = useDraft();
  return useCan()('config.edit') ? (
    <button type="button" className="button" data-agent={anchor} onClick={() => edit(change)}>
      {children}
    </button>
  ) : null;
};

const yearsOf = (rate: Rate): string =>
  rate.yearTo >= 99
    ? `Year ${rate.yearFrom} on`
    : rate.yearFrom === rate.yearTo
      ? `Year ${rate.yearFrom}`
      : `Years ${rate.yearFrom} to ${rate.yearTo}`;

/** RAT-6: rates laid out like the spreadsheet they came from, levels down and years across. */
const RateGrid = ({
  config,
  planCode,
}: {
  readonly config: Configuration;
  readonly planCode: string;
}) => {
  const { edit, set } = useDraft();
  const { today } = useSession();
  const can = useCan();
  const next = useNextMonth();
  const plan = config.plans.find((item) => item.code === planCode);
  if (!plan) return null;
  if (plan.bands.length > 0) {
    return (
      <Ledger
        label={`${plan.name} tiers`}
        empty=""
        rows={plan.bands}
        rowKey={(band) => band.upTo ?? 'rest'}
        columns={[
          {
            name: 'Premium in the year',
            show: (band) =>
              band.upTo ? (
                <>
                  Up to <Money value={band.upTo} />
                </>
              ) : (
                'Everything above'
              ),
          },
          { name: 'Rate', number: true, show: (band) => `${band.ratePct}%` },
        ]}
      />
    );
  }
  const current = config.rates.filter(
    (rate) =>
      rate.planCode === planCode &&
      (rate.effectiveTo === null || rate.effectiveTo >= today) &&
      rate.effectiveFrom <= today,
  );
  const coming = config.rates.filter(
    (rate) => rate.planCode === planCode && rate.effectiveFrom > today,
  );
  const columns = [
    ...new Map(current.map((rate) => [`${rate.yearFrom}-${rate.yearTo}`, rate])).values(),
  ].sort((a, b) => a.yearFrom - b.yearFrom);
  const rows = [
    ...new Map(current.map((rate) => [`${rate.level}|${rate.state ?? ''}`, rate])).values(),
  ];
  const unit = plan.method === 'PEPM' || plan.method === 'FLAT_AMOUNT' ? '$' : '%';
  const pending = (rate: Rate): boolean =>
    set?.changes.some(
      (change) =>
        change.type === 'SET_RATE' &&
        change.planCode === planCode &&
        change.level === rate.level &&
        change.state === rate.state &&
        Number(change.yearFrom) === rate.yearFrom,
    ) ?? false;
  return (
    <>
      <div className="ledger-wrap">
        <table className="ledger single">
          <thead>
            <tr>
              <th scope="col">Level</th>
              <th scope="col">State</th>
              {columns.map((column) => (
                <th key={column.id} scope="col" className="number">
                  {yearsOf(column)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <th scope="row">{row.level}</th>
                <td>{row.state ?? <span className="quiet">All</span>}</td>
                {columns.map((column) => {
                  const rate = current.find(
                    (item) =>
                      item.level === row.level &&
                      item.state === row.state &&
                      item.yearFrom === column.yearFrom &&
                      item.yearTo === column.yearTo,
                  );
                  if (!rate) return <td key={column.id} />;
                  const shown =
                    unit === '%' ? `${Number(rate.value)}%` : <Money value={rate.value} />;
                  return (
                    <td key={column.id} className="number">
                      {can('config.edit') ? (
                        <button
                          type="button"
                          className={`cell-button ${pending(rate) ? 'changed' : ''}`}
                          data-agent={
                            rate.state === null
                              ? `${planCode}:${rate.level}:${rate.yearFrom}`
                              : undefined
                          }
                          aria-label={`Change ${rate.level}, ${yearsOf(rate)}, now ${Number(rate.value)}`}
                          onClick={() =>
                            edit({
                              type: 'SET_RATE',
                              planCode,
                              productCode: rate.productCode,
                              state: rate.state,
                              level: rate.level,
                              yearFrom: rate.yearFrom,
                              yearTo: rate.yearTo,
                              value: Number(rate.value),
                              effectiveFrom: next,
                            })
                          }
                        >
                          {shown}
                        </button>
                      ) : (
                        shown
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {coming.length > 0 ? (
        <p className="quiet">
          Coming:{' '}
          {coming
            .map(
              (rate) =>
                `${rate.level} ${yearsOf(rate).toLowerCase()} becomes ${Number(rate.value)} on ${showDate(rate.effectiveFrom)}`,
            )
            .join('; ')}
          .
        </p>
      ) : null}
    </>
  );
};

/** RAT-8: a schedule from a spreadsheet becomes ordinary changes that are checked one by one. */
const ScheduleUpload = () => {
  const { add } = useDraft();
  const read = useMutation({
    mutationFn: async (file: File) => {
      const reading = await post<{
        result: { changes: Change[]; rejected: string[] };
        warnings: string[];
      }>('/configuration/read-schedule', await readUpload(file));
      const refused = [...reading.result.rejected];
      let added = 0;
      for (const change of reading.result.changes) {
        try {
          await add(change);
          added += 1;
        } catch (error) {
          refused.push(
            `${String(change.planCode)}, ${String(change.level)}: ${error instanceof Error ? error.message : ''}`,
          );
        }
      }
      return { added, refused, warnings: reading.warnings };
    },
  });
  return (
    <div className="stack">
      <ScheduleField file={(file) => read.mutate(file)} />
      <Problem error={read.error} />
      {read.data ? (
        <div className="note stack tight" role="status">
          <p>{plural(read.data.added, 'rate')} added to your changes.</p>
          {read.data.refused.length > 0 ? (
            <>
              <p>These rows were not used:</p>
              <ul>
                {read.data.refused.map((row) => (
                  <li key={row}>{row}</li>
                ))}
              </ul>
            </>
          ) : null}
          {read.data.warnings.map((warning) => (
            <p key={warning} className="hold">
              {warning}
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
};
const ScheduleField = ({ file }: { readonly file: (file: File) => void }) => (
  <label className="field">
    Add a rate schedule
    <input
      type="file"
      accept=".csv,.tsv,.txt"
      onChange={(event) => {
        const [chosen] = event.target.files ?? [];
        if (chosen) file(chosen);
      }}
    />
    <small>CSV with the columns plan, level, year and rate. State and from are optional.</small>
  </label>
);

export const RatesPage = () => {
  const next = useNextMonth();
  const [search, setSearch] = useSearchParams();
  const can = useCan();
  return (
    <Studio
      title="Rates"
      lead="Choose a number to change it."
      actions={
        <EditButton
          anchor="new-plan"
          change={{ type: 'CREATE_PLAN', method: 'PERCENT', basis: 'COLLECTED' }}
        >
          New plan
        </EditButton>
      }
    >
      {(config) => {
        const chosen = search.get('plan') ?? config.plans[0]?.code ?? '';
        const plan = config.plans.find((item) => item.code === chosen);
        return (
          <>
            <nav className="nav sub" aria-label="Plans">
              {config.plans.map((item) => (
                <a
                  key={item.code}
                  href={`?plan=${item.code}`}
                  aria-current={item.code === chosen ? 'page' : undefined}
                  onClick={(event) => {
                    event.preventDefault();
                    setSearch({ plan: item.code });
                  }}
                >
                  {item.name}
                </a>
              ))}
            </nav>
            <p className="quiet">
              {plan
                ? `${chosen} pays by ${words(plan.method).toLowerCase()} on ${{ COLLECTED: 'premium as it is collected', WRITTEN: 'premium when the policy is issued', LIVES: 'covered employees', ACCOUNT_VALUE: 'account value' }[plan.basis] ?? plan.basis}.`
                : ''}
            </p>
            {plan ? (
              <RateGrid config={config} planCode={chosen} />
            ) : (
              <p className="note">No plan yet. Add one, then add its rates.</p>
            )}
            {plan && plan.bands.length === 0 ? (
              <div>
                <EditButton
                  anchor="new-rate"
                  change={{
                    type: 'SET_RATE',
                    planCode: chosen,
                    productCode: null,
                    yearFrom: 1,
                    yearTo: 99,
                    effectiveFrom: next,
                  }}
                >
                  Add a rate
                </EditButton>
              </div>
            ) : null}
            {can('config.edit') ? <ScheduleUpload /> : null}
          </>
        );
      }}
    </Studio>
  );
};

const APPOINT: Record<string, string> = {
  BEFORE_SALE: 'Before the first sale',
  FIRST_BUSINESS: 'With the first sale',
  NONE: 'Not required',
};

export const RulesPage = () => {
  const { edit } = useDraft();
  const canEdit = useCan()('config.edit');
  return (
    <Studio
      title="Products and rules"
      lead="What you sell, and what a producer needs before a sale counts."
    >
      {(config) => (
        <>
          <Section
            title="Products"
            actions={
              <EditButton
                anchor="new-product"
                change={{
                  type: 'CREATE_PRODUCT',
                  productLine: 'LIFE',
                  termMonths: 12,
                  chargeback: 'NONE',
                }}
              >
                New product
              </EditButton>
            }
          >
            <Ledger
              label="Products"
              empty="No products yet. Add the first one to start recording sales."
              rows={config.products}
              rowKey={(product) => product.code}
              columns={[
                { name: 'Product', show: (product) => product.name },
                { name: 'Code', show: (product) => product.code },
                { name: 'Line', show: (product) => LINE_NAMES[product.productLine] },
              ]}
            />
          </Section>
          <Section
            title="Appointments by state"
            actions={
              <EditButton
                anchor="state:new"
                change={{ type: 'SET_STATE_RULE', appointmentRule: 'BEFORE_SALE', filingDays: 15 }}
              >
                Add a state
              </EditButton>
            }
          >
            <Ledger
              label="Appointment rules"
              empty="No state has its own rule yet. Every state appoints before the first sale."
              rows={config.stateRules}
              rowKey={(rule) => rule.state}
              columns={[
                { name: 'State', show: (rule) => rule.state },
                { name: 'Appoint', show: (rule) => APPOINT[rule.appointmentRule] },
                { name: 'Days to file', number: true, show: (rule) => rule.filingDays },
                {
                  name: 'Edit',
                  show: (rule) =>
                    canEdit ? (
                      <button
                        type="button"
                        className="button text"
                        data-agent={`state:${rule.state}`}
                        onClick={() => edit({ type: 'SET_STATE_RULE', ...rule })}
                      >
                        Change {rule.state}
                      </button>
                    ) : null,
                },
              ]}
            />
            <p className="quiet small">
              These are a carrier's own settings. Check each state's current law before you rely on
              them.
            </p>
          </Section>
          <Section
            title="Required training"
            actions={
              <EditButton
                anchor="training"
                change={{ type: 'SET_TRAINING_RULE', productLine: 'LIFE', required: true }}
              >
                Add a course
              </EditButton>
            }
          >
            <Ledger
              label="Training rules"
              empty="No course is required."
              rows={config.trainingRules}
              rowKey={(rule) => rule.id}
              columns={[
                { name: 'Course', show: (rule) => rule.course },
                { name: 'Needed for', show: (rule) => LINE_NAMES[rule.productLine] },
                { name: 'State', show: (rule) => rule.state ?? 'All' },
              ]}
            />
          </Section>
        </>
      )}
    </Studio>
  );
};

export const LimitsPage = () => {
  const { edit } = useDraft();
  const canEdit = useCan()('config.edit');
  return (
    <Studio title="Limits">
      {(config) => (
        <Ledger
          label="Limits"
          empty=""
          rows={config.parameters}
          rowKey={(item) => item.key}
          columns={[
            { name: 'Setting', show: (item) => item.label },
            {
              name: 'Value',
              number: true,
              show: (item) => {
                const shown =
                  typeof item.value === 'boolean' ? (
                    item.value ? (
                      'Yes'
                    ) : (
                      'No'
                    )
                  ) : Array.isArray(item.value) ? (
                    item.value.join(', ')
                  ) : item.unit === '$' ? (
                    <Money value={item.value} />
                  ) : (
                    item.value
                  );
                return canEdit ? (
                  <button
                    type="button"
                    className="cell-button"
                    data-agent={`parameter:${item.key}`}
                    aria-label={`Change ${item.label}`}
                    onClick={() =>
                      edit({
                        type: 'SET_PARAMETER',
                        key: item.key,
                        value: item.value,
                        label: item.label,
                        unit: item.unit,
                      })
                    }
                  >
                    {shown}
                  </button>
                ) : (
                  shown
                );
              },
            },
            { name: 'Unit', show: (item) => (item.unit === '$' ? 'dollars' : item.unit) },
          ]}
        />
      )}
    </Studio>
  );
};

export const ProgramsPage = () => {
  const next = useNextMonth();
  const [chosen, setChosen] = useState<string | null>(null);
  return (
    <Studio
      title="Bonus programs"
      actions={
        <EditButton
          anchor="new-program"
          change={{ type: 'CREATE_INCENTIVE', periodStart: next, periodEnd: '' }}
        >
          New program
        </EditButton>
      }
    >
      {() => (
        <Load<Program[]> path="/programs">
          {(programs) => {
            const id = chosen ?? programs[0]?.id;
            return (
              <>
                <Ledger
                  label="Programs"
                  empty="No bonus program yet."
                  rows={programs}
                  rowKey={(program) => program.id}
                  open={(program) => setChosen(program.id)}
                  columns={[
                    { name: 'Program', show: (program) => program.name },
                    {
                      name: 'Line',
                      show: (program) =>
                        program.productLine ? LINE_NAMES[program.productLine] : 'Every line',
                    },
                    {
                      name: 'Period',
                      show: (program) =>
                        `${showDate(program.periodStart)} to ${showDate(program.periodEnd)}`,
                    },
                    {
                      name: 'Status',
                      show: (program) => (
                        <Tag tone={program.finalizedOn ? 'good' : 'wait'}>
                          {program.finalizedOn ? 'Final' : 'Running'}
                        </Tag>
                      ),
                    },
                  ]}
                />
                {id ? (
                  <Load<Standing[]> path={`/programs/${id}`}>
                    {(standings) => (
                      <Section title="Where everyone stands">
                        <Ledger
                          label="Standings"
                          empty="No one has sold in this program."
                          rows={standings}
                          rowKey={(row) => row.partyId}
                          columns={[
                            { name: 'Producer', show: (row) => row.partyName },
                            {
                              name: 'Standing',
                              show: (row) => <StandingNote standing={row} named={false} />,
                            },
                            {
                              name: 'Bonus so far',
                              number: true,
                              show: (row) => <Money value={row.payout} />,
                            },
                          ]}
                        />
                      </Section>
                    )}
                  </Load>
                ) : null}
              </>
            );
          }}
        </Load>
      )}
    </Studio>
  );
};

const SetTag = ({ set }: { readonly set: ChangeSet }) => (
  <Tag tone={set.status === 'LIVE' ? 'good' : set.status === 'UNDONE' ? 'plain' : 'wait'}>
    {
      { DRAFT: 'Not tested', TESTED: 'Tested, not live', LIVE: 'Live', UNDONE: 'Undone' }[
        set.status
      ]
    }
  </Tag>
);
const author = (set: ChangeSet): string =>
  set.byAgent ? `${set.createdBy}, using the agent` : set.createdBy;

export const ChangesPage = () => {
  const navigate = useNavigate();
  return (
    <Page title="Changes" lead="Every change to a setting, newest first.">
      <Load<ChangeSet[]> path="/change-sets">
        {(sets) => (
          <Ledger
            label="Changes"
            empty="No setting has been changed yet."
            rows={sets}
            rowKey={(set) => set.id}
            open={(set) => void navigate(`/studio/changes/${set.id}`)}
            columns={[
              { name: 'Change', show: (set) => set.title },
              { name: 'By', show: author },
              { name: 'When', show: (set) => showDate(set.createdAt) },
              { name: 'Status', show: (set) => <SetTag set={set} /> },
              { name: 'Effect', show: (set) => set.effect?.note ?? '' },
            ]}
          />
        )}
      </Load>
    </Page>
  );
};

export const ChangePage = () => {
  const { id = '' } = useParams();
  const can = useCan();
  const act = useChangeSetAction();
  const button = (label: string, path: string, said: string, main = false) => (
    <button
      className={`button ${main ? 'main' : ''}`}
      disabled={act.isPending}
      onClick={() => act.mutate({ path: `${id}/${path}`, said })}
    >
      {label}
    </button>
  );
  return (
    <Load<ChangeSet> path={`/change-sets/${id}`}>
      {(set) => (
        <Page
          title={set.title}
          lead={`${author(set)}, ${showDate(set.createdAt)}${set.releasedBy ? `. Put live by ${set.releasedBy}` : ''}`}
          actions={
            <>
              <SetTag set={set} />
              {(set.status === 'DRAFT' || set.status === 'TESTED') && can('config.edit')
                ? button('Test changes', 'test', 'Test finished', set.status === 'DRAFT')
                : null}
              {set.status === 'TESTED' && can('config.release')
                ? button('Go live', 'release', 'Changes are live', true)
                : null}
              {set.status === 'LIVE' && can('config.release')
                ? button('Undo', 'undo', 'Undone. Settings and pay are as they were')
                : null}
            </>
          }
        >
          <Problem error={act.error} />
          {set.prompt ? <p className="note ai">Asked: {set.prompt}</p> : null}
          <Ledger
            label="Steps"
            empty="No steps yet."
            rows={set.descriptions.map((text, index) => ({ text, index }))}
            rowKey={(row) => String(row.index)}
            columns={[{ name: 'What changes', show: (row) => row.text }]}
          />
          {set.effect ? <EffectNote effect={set.effect} /> : null}
        </Page>
      )}
    </Load>
  );
};

interface AuditRow {
  readonly id: number;
  readonly at: string;
  readonly actor: string;
  readonly via: string;
  readonly action: string;
  readonly summary: string;
}

export const HistoryPage = () => {
  const [search, setSearch] = useState('');
  return (
    <Page
      title="History"
      lead="Nobody can edit or delete this."
      actions={
        <input
          className="search"
          type="search"
          aria-label="Find in history"
          placeholder="Person or words"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      }
    >
      <Load<AuditRow[]> path={`/audit?search=${encodeURIComponent(search)}`}>
        {(rows) => (
          <Ledger
            label="History"
            empty="Nothing matches."
            rows={rows}
            rowKey={(row) => String(row.id)}
            columns={[
              { name: 'What', show: (row) => row.summary },
              { name: 'Kind', show: (row) => words(row.action) },
              {
                name: 'Who',
                show: (row) => (row.via === 'AGENT' ? `${row.actor}, using the agent` : row.actor),
              },
              { name: 'When', show: (row) => showDate(row.at) },
            ]}
          />
        )}
      </Load>
    </Page>
  );
};
