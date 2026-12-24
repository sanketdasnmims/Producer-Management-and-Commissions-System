import {
  type Configuration,
  LINE_NAMES,
  MEASURE_NAMES,
  Load,
  Money,
  Section,
  StandingNote,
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
} from '@pmc/ui';
import { useState } from 'react';
import { useDraft } from './draft.js';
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
      <Table
        label="Products"
        empty="No products yet. Add the first one to start recording sales."
        rows={config.products}
        rowKey={(product) => product.code}
        columns={[
          { name: 'Product', show: (product) => product.name },
          { name: 'Code', show: (product) => product.code },
          { name: 'Line', show: (product) => LINE_NAMES[product.productLine] },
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
                      ? `${rule.educationHours} hours every ${rule.educationMonths} months`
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
          { name: 'Bonus', number: true, show: (level) => `${Number(level.bonusPct)}% of premium` },
        ]}
      />
    </Section>
  ) : null;

export const ProgramsPage = () => {
  const next = useNextMonth();
  const [chosen, setChosen] = useState<string | null>(null);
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
        <Load<Program[]> path="/programs">
          {(programs) => {
            const id = chosen ?? programs[0]?.id;
            return (
              <>
                <Table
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
