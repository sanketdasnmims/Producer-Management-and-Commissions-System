import {
  ClearanceMap,
  type Configuration,
  Drawer,
  Field,
  LINE_NAMES,
  type Line,
  Load,
  Page,
  type Policy,
  PolicyTable,
  Problem,
  type Producer,
  Section,
  Table,
  Tag,
  post,
  showDate,
  useSession,
  useToast,
  words,
} from '@pmc/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { NavLink, Navigate, useParams } from 'react-router';
import { EditButton, useNextMonth } from '../configuration/shared.js';
import { Tray } from '../configuration/draft.js';
import { LineTable } from './producers.js';

type Opened =
  | { readonly kind: 'contract' }
  | { readonly kind: 'appoint' }
  | { readonly kind: 'end'; readonly id: string; readonly state: string };

const TITLES = {
  contract: 'Change contract terms',
  appoint: 'Appoint in a state',
  end: 'End this appointment',
} as const;

const ActionDrawer = ({
  producer,
  opened,
  close,
}: {
  readonly producer: Producer;
  readonly opened: Opened;
  readonly close: () => void;
}) => {
  const { today } = useSession();
  const client = useQueryClient();
  const toast = useToast();
  const [contract] = producer.contracts;
  const save = useMutation({
    mutationFn: async (form: FormData): Promise<string> => {
      const text = (name: string): string => String(form.get(name) ?? '');
      switch (opened.kind) {
        case 'contract':
          await post(`/producers/${producer.id}/contract`, {
            level: text('level').toUpperCase(),
            advanceMonths: Number(text('advanceMonths')),
            recoveryPct: Number(text('recoveryPct')),
            effectiveFrom: text('effectiveFrom'),
          });
          return 'New contract terms saved';
        case 'appoint': {
          const answer = await post<{ filed: boolean; reason: string }>(
            `/producers/${producer.id}/appointments`,
            { state: text('state').toUpperCase(), lineOfAuthority: text('lineOfAuthority') },
          );
          return answer.reason;
        }
        case 'end':
          await post(`/appointments/${opened.id}/end`, {
            forCause: form.get('forCause') !== null,
            reason: text('reason'),
          });
          return 'Appointment ended';
      }
    },
    onSuccess: async (said) => {
      toast(said);
      close();
      await client.invalidateQueries();
    },
  });
  return (
    <Drawer title={TITLES[opened.kind]} close={close}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate(new FormData(event.currentTarget));
        }}
      >
        {opened.kind === 'contract' ? (
          <div className="form-grid">
            <Field label="Level">
              <input name="level" required defaultValue={contract?.level ?? ''} />
            </Field>
            <Field label="Starts" hint="Earlier sales keep the old terms.">
              <input name="effectiveFrom" type="date" required defaultValue={today} />
            </Field>
            <Field label="Months of commission paid early">
              <input
                name="advanceMonths"
                type="number"
                min={0}
                max={12}
                required
                defaultValue={contract?.advanceMonths ?? 0}
              />
            </Field>
            <Field label="Most to recover from other pay, percent">
              <input
                name="recoveryPct"
                type="number"
                min={0}
                max={100}
                required
                defaultValue={Number(contract?.recoveryPct ?? 50)}
              />
            </Field>
          </div>
        ) : null}
        {opened.kind === 'appoint' ? (
          <div className="form-grid">
            <Field label="State">
              <input name="state" maxLength={2} required />
            </Field>
            <Field label="For">
              <select name="lineOfAuthority">
                <option value="LIFE">Life and annuities</option>
                <option value="PROPERTY_CASUALTY">Property and casualty</option>
                <option value="HEALTH">Health and group</option>
              </select>
            </Field>
          </div>
        ) : null}
        {opened.kind === 'end' ? (
          <>
            <p>They can no longer sell in {opened.state}. Pay already earned is not touched.</p>
            <Field label="Reason">
              <textarea name="reason" rows={3} required minLength={3} />
            </Field>
            <label className="check">
              <input type="checkbox" name="forCause" />
              For cause. Most states must be told why.
            </label>
          </>
        ) : null}
        <Problem error={save.error} />
        <div>
          <button className="button main" disabled={save.isPending}>
            {opened.kind === 'end'
              ? 'End appointment'
              : opened.kind === 'appoint'
                ? 'Appoint'
                : 'Save terms'}
          </button>
        </div>
      </form>
    </Drawer>
  );
};

const RESULT: Record<string, 'good' | 'wait' | 'bad'> = { CLEAR: 'good', FAILED: 'bad' };

const Compliance = ({
  producer,
  open,
}: {
  readonly producer: Producer;
  readonly open: (opened: Opened) => void;
}) => (
  <div className="stack wide">
    <Section title="Where they can sell">
      <ClearanceMap cells={producer.clearance} />
    </Section>
    <Section
      title="Appointments"
      actions={
        <button type="button" className="button" onClick={() => open({ kind: 'appoint' })}>
          Appoint in a state
        </button>
      }
    >
      <Table
        label="Appointments"
        empty="No appointments."
        rows={producer.appointments}
        rowKey={(row) => row.id}
        columns={[
          { name: 'State', show: (row) => row.state },
          { name: 'For', show: (row) => words(row.lineOfAuthority) },
          {
            name: 'Status',
            show: (row) => (
              <Tag tone={row.status === 'ACTIVE' ? 'good' : 'plain'}>{words(row.status)}</Tag>
            ),
          },
          { name: 'From', show: (row) => showDate(row.effectiveFrom) },
          {
            name: 'Action',
            show: (row) =>
              row.status === 'ACTIVE' ? (
                <button
                  type="button"
                  className="link-button"
                  onClick={() => open({ kind: 'end', id: row.id, state: row.state })}
                >
                  End {row.state}
                </button>
              ) : null,
          },
        ]}
      />
    </Section>
    <div className="even">
      <Section title="Licenses">
        <Table
          label="Licenses"
          empty="No license on file."
          rows={producer.licenses}
          rowKey={(row) => row.id}
          columns={[
            { name: 'State', show: (row) => row.state },
            { name: 'For', show: (row) => words(row.lineOfAuthority) },
            { name: 'Expires', show: (row) => showDate(row.expiresOn) },
          ]}
        />
      </Section>
      <Section title="Checks and training">
        <Table
          label="Checks and training"
          empty="Nothing on file."
          rows={[
            ...producer.checks.map((check) => ({
              key: check.kind,
              name: words(check.kind),
              tone: RESULT[check.result] ?? 'wait',
              status: words(check.result),
              detail: check.expiresOn ? `Until ${showDate(check.expiresOn)}` : check.detail,
            })),
            ...producer.training.map((course) => ({
              key: course.id,
              name: course.course,
              tone: course.verified ? ('good' as const) : ('wait' as const),
              status: course.verified ? 'Verified' : 'To check',
              detail: showDate(course.completedOn),
            })),
          ]}
          rowKey={(row) => row.key}
          columns={[
            { name: 'What', show: (row) => row.name },
            { name: 'Result', show: (row) => <Tag tone={row.tone}>{row.status}</Tag> },
            { name: 'Detail', show: (row) => row.detail },
          ]}
        />
      </Section>
    </div>
  </div>
);

const Overview = ({
  producer,
  open,
}: {
  readonly producer: Producer;
  readonly open: (opened: Opened) => void;
}) => {
  const [contract] = producer.contracts;
  const next = useNextMonth();
  return (
    <div className="stack wide">
      <dl className="facts">
        {[
          ['NPN', producer.npn],
          ['Email', producer.email],
          ['Paid', words(producer.payFrequency)],
          ['Bank account', producer.bankLast4 ? `Ending ${producer.bankLast4}` : 'Not on file'],
          ['Under', producer.uplines.map((upline) => upline.name).join(', ') || 'No one'],
        ].map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value ?? 'None'}</dd>
          </div>
        ))}
      </dl>
      <div className="even">
        <Section
          title="Contract"
          actions={
            <button type="button" className="button" onClick={() => open({ kind: 'contract' })}>
              Change terms
            </button>
          }
        >
          {contract ? (
            <dl className="pairs">
              <div>
                <dt>Level</dt>
                <dd>{contract.level}</dd>
              </div>
              <div>
                <dt>Since</dt>
                <dd>{showDate(contract.effectiveFrom)}</dd>
              </div>
              <div>
                <dt>Commission paid early</dt>
                <dd>{contract.advanceMonths > 0 ? `${contract.advanceMonths} months` : 'None'}</dd>
              </div>
              <div>
                <dt>Most recovered from other pay</dt>
                <dd>{Number(contract.recoveryPct)}%</dd>
              </div>
            </dl>
          ) : (
            <p className="quiet">No contract yet.</p>
          )}
        </Section>
        <Load<Configuration> path="/configuration">
          {(config) => (
            <Section
              title="Commission plans"
              actions={
                config.plans[0] ? (
                  <EditButton
                    anchor="assign"
                    change={{
                      type: 'ASSIGN_PLAN',
                      partyId: producer.id,
                      partyName: producer.name,
                      productLine: 'LIFE',
                      planCode: '',
                      plans: config.plans.map(({ code, name }) => ({ code, name })),
                      effectiveFrom: next,
                    }}
                  >
                    Set a plan
                  </EditButton>
                ) : null
              }
            >
              <Table
                label="Commission plans"
                empty="No plan yet. A sale must name one."
                rows={config.assignments.filter(
                  (item) => item.partyId === producer.id && item.effectiveTo === null,
                )}
                rowKey={(item) => item.id}
                columns={[
                  { name: 'For', show: (item) => LINE_NAMES[item.productLine] },
                  {
                    name: 'Plan',
                    show: (item) => config.plans.find((plan) => plan.code === item.planCode)?.name,
                  },
                  { name: 'From', show: (item) => showDate(item.effectiveFrom) },
                ]}
              />
            </Section>
          )}
        </Load>
      </div>
    </div>
  );
};

const TABS = [
  ['overview', 'Overview'],
  ['compliance', 'Compliance'],
  ['policies', 'Policies'],
  ['commission', 'Commission'],
  ['activity', 'Activity'],
] as const;

export const ProducerPage = () => {
  const { id = '', tab } = useParams();
  const [opened, setOpened] = useState<Opened | null>(null);
  if (!tab) return <Navigate to={`/production/producers/${id}/overview`} replace />;
  return (
    <>
      <Load<Producer> path={`/producers/${id}`}>
        {(producer) => (
          <Page
            title={producer.name}
            lead={producer.kind === 'PERSON' ? 'Producer' : 'Agency'}
            actions={
              <Tag tone={producer.status === 'ACTIVE' ? 'good' : 'wait'}>
                {words(producer.status)}
              </Tag>
            }
          >
            <nav className="tabs" aria-label="Producer">
              {TABS.map(([key, label]) => (
                <NavLink key={key} to={`/production/producers/${id}/${key}`}>
                  {label}
                </NavLink>
              ))}
            </nav>
            {tab === 'overview' ? <Overview producer={producer} open={setOpened} /> : null}
            {tab === 'compliance' ? <Compliance producer={producer} open={setOpened} /> : null}
            {tab === 'policies' ? (
              <Load<Policy[]> path={`/policies?partyId=${id}`}>
                {(policies) => <PolicyTable policies={policies} />}
              </Load>
            ) : null}
            {tab === 'commission' ? (
              <Load<Line[]> path={`/lines?partyId=${id}`}>
                {(lines) => <LineTable lines={lines} />}
              </Load>
            ) : null}
            {tab === 'activity' ? (
              <Table
                label="Activity"
                empty="Nothing recorded yet."
                rows={producer.timeline.map((event, index) => ({ ...event, index }))}
                rowKey={(event) => String(event.index)}
                columns={[
                  { name: 'What', show: (event) => event.summary },
                  {
                    name: 'Who',
                    show: (event) =>
                      event.via === 'AGENT' ? `${event.actor}, using the agent` : event.actor,
                  },
                  { name: 'When', show: (event) => showDate(event.at) },
                ]}
              />
            ) : null}
            {opened ? (
              <ActionDrawer producer={producer} opened={opened} close={() => setOpened(null)} />
            ) : null}
          </Page>
        )}
      </Load>
      <Tray />
    </>
  );
};
