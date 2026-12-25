import {
  courseKind,
  type Configuration,
  LINE_NAMES,
  MEASURE_NAMES,
  Load,
  Money,
  Section,
  StandingLine,
  Table,
  Tag,
  showDate,
  showMeasure,
  type Program,
  type Standing,
  plural,
  useSession,
  Page,
  FormDrawer,
  api,
  Field,
  ConfirmButton,
  Problem,
  post,
  useAct,
} from '@pmc/ui';
import { formatMoney } from '@pmc/domain';
import { useState } from 'react';
import { HOLD_KINDS } from './change-form.js';
import { useDraft } from './draft.js';
import { ProfitPrograms } from './profit.js';
import { EditButton, Setup, useNextMonth } from './shared.js';

export const ProductsPage = () => (
  <Setup
    title="Products"
    lead="What the carrier sells."
    actions={
      <EditButton
        anchor="new-product"
        change={{ type: 'CREATE_PRODUCT', productLine: 'LIFE', termMonths: 12, chargeback: 'NONE' }}
      >
        New product
      </EditButton>
    }
  >
    {(config) => (
      <>
        <Table
          label="Products"
          empty="No products yet. Add the first one to start recording sales."
          rows={config.products}
          rowKey={(product) => product.code}
          columns={[
            { name: 'Product', show: (product) => product.name },
            { name: 'Code', show: (product) => product.code },
            { name: 'Line', show: (product) => LINE_NAMES[product.productLine] },
            ...(config.entities.length > 0
              ? [
                  {
                    name: 'Company',
                    show: (product: Configuration['products'][number]) =>
                      config.entities.find((item) => item.code === product.entityCode)?.name,
                  },
                ]
              : []),
            {
              name: 'Paid early',
              show: (product) =>
                product.advanceMonths === null
                  ? 'As in each contract'
                  : product.advanceMonths === 0
                    ? 'Never'
                    : plural(product.advanceMonths, 'month'),
            },
            {
              name: 'Action',
              show: (product) => (
                <EditButton
                  anchor={`product:${product.code}`}
                  change={{
                    type: 'SET_PRODUCT',
                    productCode: product.code,
                    name: product.name,
                    advanceMonths: product.advanceMonths,
                  }}
                >
                  Change
                </EditButton>
              ),
            },
          ]}
        />
        <Section
          title="Insurance companies"
          about="Only when you sell for more than one legal entity. States appoint producers to each."
          actions={
            <EditButton anchor="new-company" change={{ type: 'SET_ENTITY', productCodes: [] }}>
              Add a company
            </EditButton>
          }
        >
          <Table
            label="Insurance companies"
            empty="You sell for one company, so appointments need no company."
            rows={config.entities}
            rowKey={(row) => row.code}
            columns={[
              { name: 'Company', show: (row) => row.name },
              { name: 'NAIC code', show: (row) => row.naic },
              {
                name: 'Products',
                show: (row) =>
                  config.products
                    .filter((product) => product.entityCode === row.code)
                    .map((product) => product.name)
                    .join(', '),
              },
              {
                name: 'Action',
                show: (row) => (
                  <EditButton
                    anchor={`company:${row.code}`}
                    change={{
                      type: 'SET_ENTITY',
                      ...row,
                      existing: true,
                      productCodes: config.products
                        .filter((product) => product.entityCode === row.code)
                        .map((product) => product.code),
                    }}
                  >
                    Change
                  </EditButton>
                ),
              },
            ]}
          />
        </Section>
      </>
    )}
  </Setup>
);

const APPOINT: Record<string, string> = {
  BEFORE_SALE: 'Before the first sale',
  FIRST_BUSINESS: 'With the first sale',
  NONE: 'Not required',
};

export const RulesPage = () => {
  const { edit } = useDraft();
  return (
    <Setup title="Selling rules" lead="What a producer needs before a sale can be paid.">
      {(config) => (
        <>
          <Section
            title="Rules by state"
            actions={
              <EditButton
                anchor="state:new"
                change={{ type: 'SET_STATE_RULE', appointmentRule: 'BEFORE_SALE', filingDays: 15 }}
              >
                Add a state
              </EditButton>
            }
          >
            <Table
              label="Appointment rules"
              empty="No state has its own rule yet. Every state appoints before the first sale."
              rows={config.stateRules}
              rowKey={(rule) => rule.state}
              columns={[
                { name: 'State', show: (rule) => rule.state },
                { name: 'Appoint', show: (rule) => APPOINT[rule.appointmentRule] },
                { name: 'Days to file', number: true, show: (rule) => rule.filingDays },
                {
                  name: 'Fee to appoint',
                  number: true,
                  show: (rule) =>
                    rule.appointmentFee ? <Money value={rule.appointmentFee} /> : 'Not set',
                },
                {
                  name: 'Fee to renew',
                  number: true,
                  show: (rule) => (rule.renewalFee ? <Money value={rule.renewalFee} /> : 'Not set'),
                },
                {
                  name: 'Education',
                  show: (rule) =>
                    rule.educationHours
                      ? `${rule.educationHours} hours every ${rule.educationMonths} months${Object.entries(
                          rule.educationKinds,
                        )
                          .map(([kind, hours]) => `, ${hours} ${courseKind(kind).toLowerCase()}`)
                          .join('')}`
                      : 'None',
                },
                {
                  name: 'Edit',
                  show: (rule) => (
                    <button
                      type="button"
                      className="button text"
                      data-agent={`state:${rule.state}`}
                      onClick={() => edit({ type: 'SET_STATE_RULE', ...rule })}
                    >
                      Change {rule.state}
                    </button>
                  ),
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
            <Table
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
    </Setup>
  );
};

export const LimitsPage = () => {
  const { edit } = useDraft();
  return (
    <Setup title="Limits">
      {(config) => (
        <Table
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
                return (
                  <button
                    type="button"
                    className="cell-button"
                    data-agent={`parameter:${item.key}`}
                    title={`Change ${item.label}`}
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
                );
              },
            },
            { name: 'Unit', show: (item) => (item.unit === '$' ? 'dollars' : item.unit) },
          ]}
        />
      )}
    </Setup>
  );
};

export const HoldsPage = () => {
  const { edit } = useDraft();
  const { levels } = useSession();
  return (
    <Setup
      title="Payment holds and tax"
      lead="When a payment waits, and how much tax is withheld. Checked each time a run is prepared."
      actions={
        <EditButton anchor="hold:new" change={{ type: 'SET_HOLD_RULE', isOn: true }}>
          New hold
        </EditButton>
      }
    >
      {(config) => {
        const value = (key: string): number =>
          Number(config.parameters.find((item) => item.key === key)?.value ?? 0);
        const change = (key: string) => {
          const item = config.parameters.find((other) => other.key === key);
          return item
            ? () =>
                edit({
                  type: 'SET_PARAMETER',
                  key,
                  value: item.value,
                  label: item.label,
                  unit: item.unit,
                })
            : undefined;
        };
        return (
          <>
            <Table
              label="Holds"
              empty="No hold of your own yet. Bank, sanctions and payee checks always apply."
              rows={config.holdRules}
              rowKey={(rule) => rule.code}
              columns={[
                {
                  name: 'A payment waits when',
                  show: (rule) =>
                    `${HOLD_KINDS[rule.kind] ?? rule.kind}${
                      rule.value === null
                        ? rule.states.length > 0
                          ? `: ${rule.states.join(', ')}`
                          : ''
                        : rule.kind === 'NEW_PRODUCER'
                          ? `: ${plural(rule.value, 'day')}`
                          : `: ${formatMoney(rule.value)}`
                    }`,
                },
                {
                  name: 'For',
                  show: (rule) =>
                    rule.levels.length > 0
                      ? rule.levels.map((code) => levels[code] ?? code).join(', ')
                      : 'Everyone',
                },
                { name: 'What the producer reads', show: (rule) => rule.reason },
                {
                  name: 'Status',
                  show: (rule) => (
                    <Tag tone={rule.isOn ? 'good' : 'plain'}>{rule.isOn ? 'On' : 'Off'}</Tag>
                  ),
                },
                {
                  name: 'Action',
                  show: (rule) => (
                    <EditButton
                      anchor={`hold:${rule.code}`}
                      change={{ type: 'SET_HOLD_RULE', ...rule }}
                    >
                      Change
                    </EditButton>
                  ),
                },
              ]}
            />
            <Section title="Tax" about="Your tax adviser decides these. We only follow them.">
              <ul className="rows">
                <li>
                  <div className="grow">
                    <strong>
                      Withhold {value('withholding_pct')}% when no W-9 is accepted, or when a
                      producer is set to withhold
                    </strong>
                    <p className="quiet small">
                      It is taken when a payment run is prepared and shown on the statement.
                    </p>
                  </div>
                  <button type="button" className="button" onClick={change('withholding_pct')}>
                    Change
                  </button>
                </li>
                <li>
                  <div className="grow">
                    <strong>
                      Report a payee once their year reaches {formatMoney(value('tax_report_from'))}
                    </strong>
                    <p className="quiet small">
                      Used in Year-end totals. Set each producer’s own treatment on their page.
                    </p>
                  </div>
                  <button type="button" className="button" onClick={change('tax_report_from')}>
                    Change
                  </button>
                </li>
              </ul>
            </Section>
          </>
        );
      }}
    </Setup>
  );
};

const PAYS = {
  ONCE: 'Pays once, at the end',
  MONTHLY: 'Pays every month what was earned so far',
  QUARTERLY: 'Pays every quarter what was earned so far',
} as const;
const sayFilters = ({ filters }: Program): string => {
  const parts = [
    filters.levels.length > 0 ? plural(filters.levels.length, 'level') : '',
    filters.productCodes.length > 0 ? plural(filters.productCodes.length, 'product') : '',
    filters.states.length > 0 ? filters.states.join(', ') : '',
    filters.npns.length > 0 ? plural(filters.npns.length, 'named producer') : '',
  ].filter(Boolean);
  return parts.length > 0 ? `Only for ${parts.join(', ')}.` : 'For everyone.';
};

const ExceptionDrawer = ({
  programId,
  program,
  row,
  close,
}: {
  readonly programId: string;
  readonly program: Configuration['programs'][number] | undefined;
  readonly row: Standing;
  readonly close: () => void;
}) => {
  const [kind, setKind] = useState<'LEAVE_OUT' | 'LEVEL' | 'AMOUNT'>('LEVEL');
  return (
    <FormDrawer
      title={`Exception for ${row.partyName}`}
      button="Ask for it"
      close={close}
      save={async (form) => {
        await post(`/programs/${programId}/exceptions`, {
          partyId: row.partyId,
          kind,
          value: form.text('value'),
          reason: form.text('reason'),
        });
        return 'Asked. A second person decides.';
      }}
    >
      <Field label="What should happen">
        <select value={kind} onChange={(event) => setKind(event.target.value as typeof kind)}>
          <option value="LEVEL">Put them on a level</option>
          <option value="AMOUNT">Pay a set amount</option>
          <option value="LEAVE_OUT">Leave them out</option>
        </select>
      </Field>
      {kind === 'LEVEL' ? (
        <Field label="Level">
          <select name="value">
            {program?.levels.map((level) => (
              <option key={level.name}>{level.name}</option>
            ))}
          </select>
        </Field>
      ) : null}
      {kind === 'AMOUNT' ? (
        <Field label="Amount, dollars">
          <input name="value" required inputMode="decimal" pattern="\d{1,9}(\.\d{1,2})?" />
        </Field>
      ) : null}
      <Field label="Reason" hint="The second person and History see it.">
        <textarea name="reason" rows={3} required minLength={3} />
      </Field>
    </FormDrawer>
  );
};

const LevelTable = ({
  program,
}: {
  readonly program: Configuration['programs'][number] | undefined;
}) =>
  program ? (
    <Section title={`Levels of ${program.name}`}>
      <Table
        label="Levels"
        empty="No levels."
        rows={program.levels}
        rowKey={(level) => level.name}
        columns={[
          { name: 'Level', show: (level) => level.name },
          {
            name: 'Needs',
            show: (level) =>
              level.gates.map((gate) => (
                <div key={gate.measure}>
                  {MEASURE_NAMES[gate.measure]}: {showMeasure(gate.measure, gate.atLeast)} or more
                </div>
              )),
          },
          {
            name: 'Bonus',
            number: true,
            show: (level) =>
              level.flatAmount ? (
                <Money value={level.flatAmount} />
              ) : (
                `${Number(level.bonusPct)}% of premium`
              ),
          },
        ]}
      />
      <p className="quiet">
        {PAYS[program.paySchedule]}. Results are final{' '}
        {program.finalAfterDays === 0
          ? 'when the period ends'
          : `${plural(program.finalAfterDays, 'day')} after the period ends`}
        . {sayFilters(program)}
      </p>
    </Section>
  ) : null;

export const ProgramsPage = () => {
  const next = useNextMonth();
  const [chosen, setChosen] = useState<string | null>(null);
  const [exception, setException] = useState<Standing | null>(null);
  const act = useAct();
  return (
    <Setup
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
      {(config) => (
        <>
          <Load<Program[]> path="/programs">
            {(programs) => {
              const id = chosen ?? programs[0]?.id;
              return (
                <>
                  <Table
                    label="Programs"
                    empty="No bonus program yet. Add one with levels, and it measures producers by itself."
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
                  <LevelTable program={config.programs.find((program) => program.id === id)} />
                  {id ? (
                    <Load<Standing[]> path={`/programs/${id}`}>
                      {(standings) => (
                        <Section title="Where everyone stands">
                          <Table
                            label="Standings"
                            empty="No one has sold in this program."
                            rows={standings}
                            rowKey={(row) => row.partyId}
                            columns={[
                              { name: 'Producer', show: (row) => row.partyName },
                              {
                                name: 'Standing',
                                tall: true,
                                show: (row) => <StandingLine standing={row} />,
                              },
                              {
                                name: 'Bonus so far',
                                number: true,
                                show: (row) => <Money value={row.payout} />,
                              },
                              {
                                name: 'Already paid',
                                number: true,
                                show: (row) => <Money value={row.paidSoFar} />,
                              },
                              {
                                name: 'Exception',
                                show: (row) =>
                                  row.exception ? (
                                    <span title={row.exception.reason}>
                                      <Tag
                                        tone={row.exception.status === 'APPROVED' ? 'good' : 'wait'}
                                      >
                                        {row.exception.status === 'APPROVED'
                                          ? 'Agreed'
                                          : 'Waits for a second person'}
                                      </Tag>
                                    </span>
                                  ) : programs.find((program) => program.id === id)
                                      ?.finalizedOn ? null : (
                                    <button
                                      type="button"
                                      className="link-button"
                                      onClick={() => setException(row)}
                                    >
                                      Ask for one
                                    </button>
                                  ),
                              },
                            ]}
                          />
                          <Problem error={act.error} />
                          {programs.find((program) => program.id === id)?.finalizedOn ? null : (
                            <div>
                              <ConfirmButton
                                label="Make results final"
                                title="Make these results final?"
                                confirm="Make them final"
                                busy={act.isPending}
                                act={() =>
                                  act.mutate({
                                    path: `/programs/${id}/finalize`,
                                    said: 'Results are final and wait for a payment run',
                                  })
                                }
                              >
                                <p>
                                  Everyone keeps the level they have now, and what is left to pay
                                  joins the next payment run. This cannot be undone.
                                </p>
                              </ConfirmButton>
                            </div>
                          )}
                          {exception ? (
                            <ExceptionDrawer
                              programId={id}
                              program={config.programs.find((program) => program.id === id)}
                              row={exception}
                              close={() => setException(null)}
                            />
                          ) : null}
                        </Section>
                      )}
                    </Load>
                  ) : null}
                </>
              );
            }}
          </Load>
          <ProfitPrograms config={config} />
        </>
      )}
    </Setup>
  );
};

/** UX-06: the carrier's own words for each level. Codes stay the same underneath. */
export const LevelsPage = () => {
  const { levels } = useSession();
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Page title="Commission levels" lead="What each level is called on every page.">
      <Table
        label="Commission levels"
        empty="Levels appear here once a contract or rate uses them."
        rows={Object.entries(levels).map(([code, name]) => ({ code, name }))}
        rowKey={(row) => row.code}
        open={(row) => setOpen(row.code)}
        columns={[
          { name: 'Name', show: (row) => row.name },
          { name: 'Code in files', show: (row) => row.code },
        ]}
      />
      {open ? (
        <FormDrawer
          title="Rename this level"
          button="Save name"
          close={() => setOpen(null)}
          save={async (form) => {
            await api('PUT', `/levels/${open}`, { name: form.text('name') });
            return 'Level renamed everywhere';
          }}
        >
          <p>Only the name changes. Rates and pay stay as they are.</p>
          <Field label="Name">
            <input name="name" required minLength={2} maxLength={40} defaultValue={levels[open]} />
          </Field>
        </FormDrawer>
      ) : null}
    </Page>
  );
};
