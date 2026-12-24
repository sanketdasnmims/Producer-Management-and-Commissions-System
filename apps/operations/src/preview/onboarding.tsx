import {
  Drawer,
  LINE_NAMES,
  Load,
  Meters,
  type OnboardingView,
  Page,
  Section,
  Table,
  Tag,
  plural,
  words,
} from '@pmc/ui';
import { useState } from 'react';

export interface Funnel {
  readonly stages: { readonly key: string; readonly label: string; readonly count: number }[];
  readonly averageDays: string | null;
  readonly stuck: number;
}

export const FunnelMeters = ({ funnel }: { readonly funnel: Funnel }) => (
  <Meters
    rows={funnel.stages.map((stage) => ({
      label: stage.label,
      value: stage.count,
      text: String(stage.count),
    }))}
  />
);

const tone = { DONE: 'good', WAITING: 'wait', TODO: 'plain' } as const;
const state = { DONE: 'Done', WAITING: 'With us', TODO: 'With the applicant' } as const;

export const OnboardingPage = () => {
  const [open, setOpen] = useState<OnboardingView | null>(null);
  return (
    <Page
      title="Onboarding"
      lead="From NPN to ready to sell."
      actions={
        <a className="button" href="/portal/configuration/onboarding">
          Change the steps
        </a>
      }
    >
      <Load<Funnel> path="/onboarding/funnel">
        {(funnel) => (
          <div className="two">
            <FunnelMeters funnel={funnel} />
            <dl className="facts large">
              <div>
                <dt>Days from applying to approval</dt>
                <dd>{funnel.averageDays ?? 'None yet'}</dd>
              </div>
              <div>
                <dt>Waiting more than 7 days</dt>
                <dd>{funnel.stuck}</dd>
              </div>
            </dl>
          </div>
        )}
      </Load>
      <Load<OnboardingView[]> path="/onboarding">
        {(cases) => (
          <Section title="In progress">
            <Table
              label="Applications"
              empty="No open applications."
              rows={cases}
              rowKey={(row) => row.id}
              open={setOpen}
              columns={[
                { name: 'Applicant', show: (row) => row.name },
                { name: 'NPN', show: (row) => row.npn },
                {
                  name: 'Wants to sell',
                  show: (row) =>
                    `${row.lines.map((line) => LINE_NAMES[line]).join(', ')} in ${row.states.join(', ')}`,
                },
                { name: 'Stage', show: (row) => <Tag tone="wait">{words(row.status)}</Tag> },
                {
                  name: 'Steps done',
                  show: (row) =>
                    `${row.steps.filter((step) => step.state === 'DONE').length} of ${plural(row.steps.length, 'step')}`,
                },
              ]}
            />
          </Section>
        )}
      </Load>
      {open ? (
        <Drawer title={open.name} close={() => setOpen(null)}>
          <ol className="stack">
            {open.steps.map((step) => (
              <li key={step.key} className="note stack tight">
                <div className="row between">
                  <h3>{step.label}</h3>
                  <Tag tone={tone[step.state]}>{state[step.state]}</Tag>
                </div>
                <p className="quiet">{step.detail}</p>
              </li>
            ))}
          </ol>
        </Drawer>
      ) : null}
    </Page>
  );
};
