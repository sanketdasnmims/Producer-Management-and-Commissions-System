import {
  ConfirmButton,
  Drawer,
  Field,
  LINE_NAMES,
  Load,
  Page,
  Problem,
  Section,
  Table,
  Tag,
  api,
  post,
  showDate,
  useAct,
  useToast,
} from '@pmc/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { useSellers } from './what-if.js';

interface Step {
  readonly key: string;
  readonly kind: 'TASK' | 'EMAIL';
  readonly label: string;
  readonly help: string;
  readonly ownerId: string | null;
  readonly dueInDays: number;
  readonly after: readonly string[];
  readonly when: string;
}
interface Workflow {
  readonly name: string;
  readonly trigger: string;
  readonly lines: readonly string[];
  readonly who: 'EVERYONE' | 'PERSON' | 'BUSINESS';
  readonly stops: 'NOTHING' | 'APPROVAL' | 'PAY';
  readonly steps: readonly Step[];
}
interface Saved {
  readonly id: string;
  readonly draft: Workflow | null;
  readonly draftBy: string | null;
  readonly tested: boolean;
  readonly live: Workflow | null;
  readonly version: number;
  readonly isOn: boolean;
  readonly running: number;
}
interface All {
  readonly workflows: readonly Saved[];
  readonly templates: readonly Workflow[];
  readonly triggers: Readonly<Record<string, string>>;
  readonly conditions: Readonly<Record<string, string>>;
  readonly people: readonly { readonly id: string; readonly name: string }[];
}
interface Tested {
  readonly starts: boolean;
  readonly because: string;
  readonly steps: readonly {
    readonly key: string;
    readonly label: string;
    readonly kind: Step['kind'];
    readonly needed: boolean;
    readonly startsOn: string;
    readonly dueOn: string;
    readonly owner: string | null;
    readonly why: string;
  }[];
}

const STOPS = {
  NOTHING: 'Nothing waits',
  APPROVAL: 'The approval waits',
  PAY: 'Their pay waits',
} as const;

const StatusTag = ({ workflow }: { readonly workflow: Saved }) => (
  <span className="row">
    {workflow.live ? (
      <Tag tone={workflow.isOn ? 'good' : 'plain'}>{workflow.isOn ? 'Live' : 'Switched off'}</Tag>
    ) : null}
    {workflow.draft ? <Tag tone="wait">{workflow.live ? 'Has changes' : 'Draft'}</Tag> : null}
  </span>
);

export const WorkflowsPage = () => {
  const navigate = useNavigate();
  const client = useQueryClient();
  const [adding, setAdding] = useState(false);
  const create = useMutation({
    mutationFn: (template: number | null) => post<{ id: string }>('/workflows', { template }),
    onSuccess: async ({ id }) => {
      await client.invalidateQueries({ queryKey: ['/workflows'] });
      await navigate(`/configuration/workflows/${id}`);
    },
  });
  return (
    <Page
      title="Workflows"
      lead="Steps your team takes when something happens, such as an approval or a new bank account."
      actions={
        <button type="button" className="button main" onClick={() => setAdding(true)}>
          New workflow
        </button>
      }
    >
      <Load<All> path="/workflows">
        {({ workflows, templates, triggers }) => (
          <>
            <Table
              label="Workflows"
              empty="No workflow yet. Start from a template, test it on a producer, then put it live."
              rows={workflows}
              rowKey={(row) => row.id}
              open={(row) => void navigate(`/configuration/workflows/${row.id}`)}
              columns={[
                { name: 'Workflow', show: (row) => (row.draft ?? row.live)?.name },
                {
                  name: 'Starts when',
                  show: (row) => triggers[(row.live ?? row.draft)?.trigger ?? ''],
                },
                {
                  name: 'What waits',
                  show: (row) => STOPS[(row.live ?? row.draft)?.stops ?? 'NOTHING'],
                },
                { name: 'Running now', number: true, show: (row) => row.running },
                { name: 'Status', show: (row) => <StatusTag workflow={row} /> },
              ]}
            />
            {adding ? (
              <Drawer title="New workflow" close={() => setAdding(false)}>
                <Problem error={create.error} />
                <ul className="rows">
                  {templates.map((template, index) => (
                    <li key={template.name}>
                      <div className="grow">
                        <strong>{template.name}</strong>
                        <p className="quiet small">
                          {triggers[template.trigger]}. {template.steps.length} steps.{' '}
                          {STOPS[template.stops]}.
                        </p>
                      </div>
                      <button
                        type="button"
                        className="button"
                        disabled={create.isPending}
                        onClick={() => create.mutate(index)}
                      >
                        Use this
                      </button>
                    </li>
                  ))}
                  <li>
                    <div className="grow">
                      <strong>Start with one empty step</strong>
                    </div>
                    <button
                      type="button"
                      className="button"
                      disabled={create.isPending}
                      onClick={() => create.mutate(null)}
                    >
                      Use this
                    </button>
                  </li>
                </ul>
              </Drawer>
            ) : null}
          </>
        )}
      </Load>
    </Page>
  );
};

const StepEditor = ({
  step,
  index,
  all,
  steps,
  update,
  move,
  remove,
}: {
  readonly step: Step;
  readonly index: number;
  readonly all: All;
  readonly steps: readonly Step[];
  readonly update: (next: Step) => void;
  readonly move: (by: -1 | 1) => void;
  readonly remove: () => void;
}) => {
  const others = steps.filter((other) => other.key !== step.key);
  return (
    <li className="step-card stack tight">
      <div className="row between">
        <strong>Step {index + 1}</strong>
        <span className="row">
          <button
            type="button"
            className="button small"
            aria-label={`Move ${step.label} up`}
            disabled={index === 0}
            onClick={() => move(-1)}
          >
            Up
          </button>
          <button
            type="button"
            className="button small"
            aria-label={`Move ${step.label} down`}
            disabled={index === steps.length - 1}
            onClick={() => move(1)}
          >
            Down
          </button>
          <button
            type="button"
            className="button small"
            aria-label={`Remove ${step.label}`}
            disabled={steps.length === 1}
            onClick={remove}
          >
            Remove
          </button>
        </span>
      </div>
      <div className="form-grid">
        <Field label={step.kind === 'EMAIL' ? 'Subject' : 'What to do'}>
          <input
            value={step.label}
            required
            minLength={2}
            maxLength={80}
            onChange={(event) => update({ ...step, label: event.target.value })}
          />
        </Field>
        <Field label="Who does it">
          <select
            value={step.kind === 'EMAIL' ? 'EMAIL' : (step.ownerId ?? '')}
            onChange={(event) =>
              update(
                event.target.value === 'EMAIL'
                  ? { ...step, kind: 'EMAIL', ownerId: null }
                  : { ...step, kind: 'TASK', ownerId: event.target.value || null },
              )
            }
          >
            <option value="">Whoever has the least work</option>
            {all.people.map((person) => (
              <option key={person.id} value={person.id}>
                {person.name}
              </option>
            ))}
            <option value="EMAIL">The system, by email to the producer</option>
          </select>
        </Field>
        <Field label="Needed">
          <select
            value={step.when}
            onChange={(event) => update({ ...step, when: event.target.value })}
          >
            {Object.entries(all.conditions).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        {step.kind === 'TASK' ? (
          <Field label="Days to do it">
            <input
              type="number"
              min={0}
              max={365}
              required
              value={step.dueInDays}
              onChange={(event) => update({ ...step, dueInDays: Number(event.target.value) })}
            />
          </Field>
        ) : null}
      </div>
      <Field label={step.kind === 'EMAIL' ? 'Text of the email' : 'Help for whoever does it'}>
        <textarea
          rows={2}
          value={step.help}
          maxLength={1000}
          onChange={(event) => update({ ...step, help: event.target.value })}
        />
      </Field>
      {others.length > 0 ? (
        <fieldset className="stack tight">
          <legend>
            {step.after.length === 0 ? 'Starts at once. Or wait for:' : 'Starts after:'}
          </legend>
          <div className="row">
            {others.map((other) => (
              <label key={other.key} className="check">
                <input
                  type="checkbox"
                  checked={step.after.includes(other.key)}
                  onChange={(event) =>
                    update({
                      ...step,
                      after: event.target.checked
                        ? [...step.after, other.key]
                        : step.after.filter((key) => key !== other.key),
                    })
                  }
                />
                {other.label}
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}
    </li>
  );
};

const TestDrawer = ({ id, close }: { readonly id: string; readonly close: () => void }) => {
  const client = useQueryClient();
  const sellers = useSellers();
  const test = useMutation({
    mutationFn: (partyId: string) => post<Tested>(`/workflows/${id}/test`, { partyId }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['/workflows'] }),
  });
  return (
    <Drawer title="Test it on a producer" close={close} beside>
      <p>Nothing starts and nothing is sent. You see what would happen.</p>
      <Field label="Producer">
        <select
          defaultValue=""
          onChange={(event) => {
            if (event.target.value) test.mutate(event.target.value);
          }}
        >
          <option value="">Choose</option>
          {sellers.map((seller) => (
            <option key={seller.id} value={seller.id}>
              {seller.name}
            </option>
          ))}
        </select>
      </Field>
      <Problem error={test.error} />
      {test.data ? (
        <>
          <p className={test.data.starts ? 'note accent' : 'note hold'} role="status">
            {test.data.because}
          </p>
          <ol className="steps">
            {test.data.steps.map((step, index) => (
              <li key={step.key}>
                <span aria-hidden>{index + 1}</span>
                <span>
                  <strong>{step.label}</strong>
                  <br />
                  <span className="quiet small">
                    {!step.needed
                      ? step.why
                      : step.kind === 'EMAIL'
                        ? `Email goes out ${showDate(step.startsOn)}`
                        : `${step.owner ?? 'Whoever has the least work'}, ${showDate(step.startsOn)} to ${showDate(step.dueOn)}`}
                  </span>
                </span>
              </li>
            ))}
          </ol>
        </>
      ) : null}
    </Drawer>
  );
};

const Editor = ({ saved, all }: { readonly saved: Saved; readonly all: All }) => {
  const toast = useToast();
  const client = useQueryClient();
  const navigate = useNavigate();
  const start = saved.draft ?? saved.live;
  const [workflow, setWorkflow] = useState<Workflow>(start as Workflow);
  const [testing, setTesting] = useState(false);
  const act = useAct();
  const changed = JSON.stringify(workflow) !== JSON.stringify(start);
  const save = useMutation({
    mutationFn: () => api('PUT', `/workflows/${saved.id}`, workflow),
    onSuccess: async () => {
      toast('Draft saved. Test it next.');
      await client.invalidateQueries({ queryKey: ['/workflows'] });
    },
  });
  const set = (next: Partial<Workflow>): void => setWorkflow({ ...workflow, ...next });
  const setStep = (index: number, next: Step): void =>
    set({ steps: workflow.steps.map((step, at) => (at === index ? next : step)) });
  const move = (index: number, by: -1 | 1): void => {
    const steps = [...workflow.steps];
    const [step] = steps.splice(index, 1);
    if (step) steps.splice(index + by, 0, step);
    set({ steps });
  };
  return (
    <Page
      title={workflow.name}
      lead={
        saved.live
          ? `Version ${saved.version}. Work already running keeps the steps it started with.`
          : 'A draft does nothing until you put it live.'
      }
      actions={
        <>
          <StatusTag workflow={saved} />
          {saved.live ? (
            <button
              type="button"
              className="button"
              disabled={act.isPending}
              onClick={() =>
                act.mutate({
                  path: `/workflows/${saved.id}/switch`,
                  body: { on: !saved.isOn },
                  said: saved.isOn ? 'Switched off' : 'Switched on',
                })
              }
            >
              {saved.isOn ? 'Switch off' : 'Switch on'}
            </button>
          ) : null}
        </>
      }
    >
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <Section title="When it runs">
          <div className="form-grid">
            <Field label="Name">
              <input
                value={workflow.name}
                required
                minLength={2}
                maxLength={80}
                onChange={(event) => set({ name: event.target.value })}
              />
            </Field>
            <Field label="Starts when">
              <select
                value={workflow.trigger}
                onChange={(event) =>
                  set({
                    trigger: event.target.value,
                    ...(event.target.value !== 'APPLICATION' && workflow.stops === 'APPROVAL'
                      ? { stops: 'NOTHING' as const }
                      : {}),
                  })
                }
              >
                {Object.entries(all.triggers).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="For">
              <select
                value={workflow.who}
                onChange={(event) => set({ who: event.target.value as Workflow['who'] })}
              >
                <option value="EVERYONE">People and agencies</option>
                <option value="PERSON">People only</option>
                <option value="BUSINESS">Agencies only</option>
              </select>
            </Field>
            <Field
              label="Until it is finished"
              hint={workflow.stops === 'PAY' ? 'A colleague must put this live.' : undefined}
            >
              <select
                value={workflow.stops}
                onChange={(event) => set({ stops: event.target.value as Workflow['stops'] })}
              >
                <option value="NOTHING">{STOPS.NOTHING}</option>
                {workflow.trigger === 'APPLICATION' ? (
                  <option value="APPROVAL">{STOPS.APPROVAL}</option>
                ) : null}
                <option value="PAY">{STOPS.PAY}</option>
              </select>
            </Field>
          </div>
          <fieldset className="stack tight">
            <legend>Product lines. None chosen means every line.</legend>
            <div className="row">
              {Object.entries(LINE_NAMES).map(([line, name]) => (
                <label key={line} className="check">
                  <input
                    type="checkbox"
                    checked={workflow.lines.includes(line)}
                    onChange={(event) =>
                      set({
                        lines: event.target.checked
                          ? [...workflow.lines, line]
                          : workflow.lines.filter((other) => other !== line),
                      })
                    }
                  />
                  {name}
                </label>
              ))}
            </div>
          </fieldset>
        </Section>
        <Section title="Steps" about="Steps that wait for the same thing run at the same time.">
          <ol className="step-cards">
            {workflow.steps.map((step, index) => (
              <StepEditor
                key={step.key}
                step={step}
                index={index}
                all={all}
                steps={workflow.steps}
                update={(next) => setStep(index, next)}
                move={(by) => move(index, by)}
                remove={() =>
                  set({
                    steps: workflow.steps
                      .filter((other) => other.key !== step.key)
                      .map((other) => ({
                        ...other,
                        after: other.after.filter((key) => key !== step.key),
                      })),
                  })
                }
              />
            ))}
          </ol>
          <div>
            <button
              type="button"
              className="button"
              disabled={workflow.steps.length >= 30}
              onClick={() =>
                set({
                  steps: [
                    ...workflow.steps,
                    {
                      key: `s${Date.now().toString(36)}`,
                      kind: 'TASK',
                      label: 'New step',
                      help: '',
                      ownerId: null,
                      dueInDays: 2,
                      after: [],
                      when: 'ALWAYS',
                    },
                  ],
                })
              }
            >
              Add a step
            </button>
          </div>
        </Section>
        <Problem error={save.error ?? act.error} />
        <div className="row">
          <button className="button main" disabled={!changed || save.isPending}>
            Save draft
          </button>
          <button
            type="button"
            className="button"
            disabled={changed || !saved.draft}
            onClick={() => setTesting(true)}
          >
            Test it
          </button>
          {saved.draft && saved.tested && !changed ? (
            <ConfirmButton
              label="Put it live"
              title={`Put "${workflow.name}" live?`}
              className="button main"
              busy={act.isPending}
              act={() =>
                act.mutate({ path: `/workflows/${saved.id}/live`, said: 'The workflow is live' })
              }
            >
              <p>
                It starts the next time this happens:{' '}
                {all.triggers[workflow.trigger]?.toLowerCase()}. Work already running keeps its old
                steps.
              </p>
            </ConfirmButton>
          ) : (
            <span className="quiet small">
              {changed
                ? 'Save your changes, then test.'
                : saved.draft
                  ? 'Test it on a producer before it goes live.'
                  : ''}
            </span>
          )}
          {saved.draft ? (
            <button
              type="button"
              className="button text"
              disabled={act.isPending}
              onClick={() =>
                act.mutate(
                  {
                    method: 'DELETE',
                    path: `/workflows/${saved.id}`,
                    said: 'Draft thrown away',
                  },
                  { onSuccess: () => void navigate('/configuration/workflows') },
                )
              }
            >
              Throw the draft away
            </button>
          ) : null}
        </div>
      </form>
      {testing ? <TestDrawer id={saved.id} close={() => setTesting(false)} /> : null}
    </Page>
  );
};

export const WorkflowPage = () => {
  const { id = '' } = useParams();
  return (
    <Load<All> path="/workflows">
      {(all) => {
        const saved = all.workflows.find((row) => row.id === id);
        return saved ? (
          <Editor
            key={`${id}:${JSON.stringify(saved.draft)}:${saved.version}`}
            saved={saved}
            all={all}
          />
        ) : (
          <Page title="Workflow">
            <p>This workflow no longer exists.</p>
          </Page>
        );
      }}
    </Load>
  );
};
