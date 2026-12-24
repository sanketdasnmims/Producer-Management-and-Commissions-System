import {
  DOCUMENT_NAMES,
  Details,
  Drawer,
  ExportLink,
  Field,
  Figure,
  FormDrawer,
  LINE_NAMES,
  Load,
  Meters,
  type OnboardingView,
  Page,
  Pills,
  Problem,
  Section,
  Stages,
  type StoredDocument,
  Table,
  Tag,
  plural,
  post,
  showDate,
  useAct,
  useToast,
} from '@pmc/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { DocumentTable } from './credentials.js';
import { Find, Notes, Sim } from './parts.js';

interface Funnel {
  readonly stages: { readonly key: string; readonly label: string; readonly count: number }[];
  readonly averageDays: string | null;
  readonly stuck: number;
}
interface Invitation {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly invitedBy: string;
  readonly invitedAt: string;
  readonly expiresOn: string;
  readonly caseId: string | null;
  readonly state: 'WAITING' | 'STARTED' | 'EXPIRED' | 'WITHDRAWN';
}
interface Colleague {
  readonly id: string;
  readonly name: string;
}

const isOpen = (row: OnboardingView): boolean => !['APPROVED', 'DECLINED'].includes(row.status);
const CaseTag = ({ row }: { readonly row: OnboardingView }) =>
  row.status === 'APPROVED' ? (
    <Tag tone="good">Approved</Tag>
  ) : row.status === 'DECLINED' ? (
    <Tag tone="bad">Closed</Tag>
  ) : (
    <Tag tone={row.waitingOn === 'CARRIER' ? 'wait' : 'plain'}>
      {row.waitingOn === 'CARRIER' ? 'With us' : 'With the producer'}
    </Tag>
  );

/** The invitation link is shown once, so it can be copied when email is only simulated. */
const LinkNote = ({ path }: { readonly path: string }) => {
  const toast = useToast();
  const link = `${window.location.origin}${path}`;
  return (
    <div className="note accent stack tight">
      <p>
        <strong>Their private link</strong> <Sim />
      </p>
      <p className="small" style={{ overflowWrap: 'anywhere' }}>
        {link}
      </p>
      <div className="row">
        <button
          type="button"
          className="button"
          onClick={() => void navigator.clipboard.writeText(link).then(() => toast('Link copied'))}
        >
          Copy link
        </button>
        <a className="button text" href={path} target="_blank" rel="noreferrer">
          Open it as the producer
        </a>
      </div>
      <p className="quiet small">Demo emails are not really sent. This link is shown only now.</p>
    </div>
  );
};

const InviteDrawer = ({ close }: { readonly close: () => void }) => {
  const client = useQueryClient();
  const [way, setWay] = useState<'ONE' | 'FILE'>('ONE');
  const [link, setLink] = useState<string | null>(null);
  const [rows, setRows] = useState<
    { line: number; email: string; problem: string | null }[] | null
  >(null);
  const one = useMutation({
    mutationFn: (body: object) => post<{ path: string }>('/invitations', body),
    onSuccess: async ({ path }) => {
      setLink(path);
      await client.invalidateQueries();
    },
  });
  if (way === 'FILE' && !rows) {
    return (
      <FormDrawer
        title="Invite many producers"
        button="Send invitations"
        close={close}
        done={() => undefined}
        save={async (form) => {
          const sent = await post<{ line: number; email: string; problem: string | null }[]>(
            '/invitations/file',
            await form.file(),
          );
          setRows(sent);
          return `${plural(sent.filter((row) => !row.problem).length, 'invitation')} sent`;
        }}
      >
        <Field label="CSV file" hint="Two columns with these headings: name, email.">
          <input name="file" type="file" accept=".csv" required />
        </Field>
        <div>
          <button type="button" className="button text" onClick={() => setWay('ONE')}>
            Invite one person
          </button>
        </div>
      </FormDrawer>
    );
  }
  return (
    <Drawer title={rows ? 'Invitations sent' : 'Invite a producer'} close={close}>
      {rows ? (
        <Table
          label="Invitations"
          empty="The file was empty."
          rows={rows}
          rowKey={(row) => String(row.line)}
          columns={[
            { name: 'Email', show: (row) => row.email || `Row ${row.line}` },
            {
              name: 'Result',
              show: (row) =>
                row.problem ? <span className="debit">{row.problem}</span> : 'Invited',
            },
          ]}
        />
      ) : link ? (
        <LinkNote path={link} />
      ) : (
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            one.mutate(Object.fromEntries(new FormData(event.currentTarget)));
          }}
        >
          <Field label="Name">
            <input name="name" />
          </Field>
          <Field label="Email">
            <input name="email" type="email" required />
          </Field>
          <p className="quiet">
            They get a private link. It fills in their name and email and works for 30 days.
          </p>
          <Problem error={one.error} />
          <div className="row">
            <button className="button main" disabled={one.isPending}>
              Send invitation
            </button>
            <button type="button" className="button text" onClick={() => setWay('FILE')}>
              Invite many from a file
            </button>
          </div>
        </form>
      )}
    </Drawer>
  );
};

type Show = 'OPEN' | 'PRODUCER' | 'CARRIER' | 'APPROVED' | 'DECLINED' | 'INVITED';
const matches = (row: OnboardingView, show: Show): boolean =>
  show === 'OPEN'
    ? isOpen(row)
    : show === 'PRODUCER' || show === 'CARRIER'
      ? isOpen(row) && row.waitingOn === show
      : row.status === show;

const Invitations = ({ rows }: { readonly rows: Invitation[] }) => {
  const navigate = useNavigate();
  const act = useAct();
  return (
    <>
      <Problem error={act.error} />
      <Table
        label="Invitations"
        empty="No one has been invited yet."
        rows={rows}
        rowKey={(row) => row.id}
        columns={[
          { name: 'Invited', show: (row) => row.name || row.email },
          { name: 'Email', show: (row) => row.email },
          { name: 'By', show: (row) => row.invitedBy },
          { name: 'On', show: (row) => showDate(row.invitedAt) },
          {
            name: 'Status',
            show: (row) => (
              <Tag
                tone={
                  (
                    {
                      WAITING: 'wait',
                      STARTED: 'good',
                      EXPIRED: 'bad',
                      WITHDRAWN: 'plain',
                    } as const
                  )[row.state]
                }
              >
                {
                  {
                    WAITING: 'Not opened yet',
                    STARTED: 'Applied',
                    EXPIRED: 'Link has ended',
                    WITHDRAWN: 'Withdrawn',
                  }[row.state]
                }
              </Tag>
            ),
          },
          {
            name: 'Action',
            show: (row) =>
              row.caseId ? (
                <button
                  type="button"
                  className="link-button"
                  onClick={() => void navigate(`/production/onboarding/${row.caseId}`)}
                >
                  Open application
                </button>
              ) : row.state === 'WAITING' ? (
                <button
                  type="button"
                  className="link-button"
                  disabled={act.isPending}
                  onClick={() =>
                    act.mutate({
                      method: 'DELETE',
                      path: `/invitations/${row.id}`,
                      said: 'Invitation withdrawn',
                    })
                  }
                >
                  Withdraw
                </button>
              ) : null,
          },
        ]}
      />
    </>
  );
};

export const OnboardingPage = () => {
  const [show, setShow] = useState<Show>('OPEN');
  const [search, setSearch] = useState('');
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const inviting = params.has('invite');
  return (
    <Page
      title="Onboarding"
      lead="From invitation to ready to sell."
      actions={
        <>
          <Find label="Find an applicant" hint="Name or NPN" value={search} change={setSearch} />
          <ExportLink href="/export/applications" />
          <button type="button" className="button main" onClick={() => setParams({ invite: '1' })}>
            Invite a producer
          </button>
        </>
      }
    >
      <Load<Funnel> path="/onboarding/funnel">
        {(funnel) => (
          <div className="two">
            <Section title="Where applications are" icon="chart">
              <Meters
                rows={funnel.stages.map((stage) => ({
                  label: stage.label,
                  value: stage.count,
                  text: String(stage.count),
                }))}
              />
            </Section>
            <div className="figures">
              <Figure
                label="Days to approval"
                value={funnel.averageDays ?? '–'}
                note="on average, from applying"
              />
              <Figure label="Waiting long" value={funnel.stuck} note="more than 7 days" />
            </div>
          </div>
        )}
      </Load>
      <Load<OnboardingView[]> path="/applications">
        {(cases) => (
          <Load<Invitation[]> path="/invitations">
            {(invitations) => (
              <>
                <Pills
                  label="Status"
                  value={show}
                  choose={setShow}
                  options={[
                    ...(
                      [
                        ['OPEN', 'All open'],
                        ['PRODUCER', 'With the producer'],
                        ['CARRIER', 'With us'],
                        ['APPROVED', 'Approved'],
                        ['DECLINED', 'Closed'],
                      ] as const
                    ).map(([key, label]) => ({
                      key,
                      label,
                      count: cases.filter((row) => matches(row, key)).length,
                    })),
                    { key: 'INVITED', label: 'Invitations', count: invitations.length },
                  ]}
                />
                {show === 'INVITED' ? (
                  <Invitations rows={invitations} />
                ) : (
                  <Table
                    label="Applications"
                    empty="No application here."
                    rows={cases.filter(
                      (row) =>
                        matches(row, show) &&
                        `${row.name} ${row.npn}`.toLowerCase().includes(search.toLowerCase()),
                    )}
                    rowKey={(row) => row.id}
                    open={(row) => void navigate(`/production/onboarding/${row.id}`)}
                    columns={[
                      { name: 'Applicant', show: (row) => row.name },
                      { name: 'Status', show: (row) => <CaseTag row={row} /> },
                      {
                        name: 'Next',
                        show: (row) => (isOpen(row) ? row.nextAction : showDate(row.decidedAt)),
                      },
                      {
                        name: 'Wants to sell',
                        show: (row) =>
                          `${row.lines.map((line) => LINE_NAMES[line]).join(', ')} in ${row.states.join(', ')}`,
                      },
                      {
                        name: 'Owner',
                        show: (row) => row.owner ?? <span className="quiet">No one yet</span>,
                      },
                      {
                        name: 'Came from',
                        show: (row) => (row.source === 'INVITATION' ? 'Invitation' : 'Public link'),
                      },
                      { name: 'Days', number: true, show: (row) => row.daysOpen },
                    ]}
                  />
                )}
              </>
            )}
          </Load>
        )}
      </Load>
      {inviting ? <InviteDrawer close={() => setParams({}, { replace: true })} /> : null}
    </Page>
  );
};

interface CaseDetail extends OnboardingView {
  readonly stages: Parameters<typeof Stages>[0]['stages'];
  readonly answers: { readonly question: string; readonly answer: string }[];
}
const tone = { DONE: 'good', WAITING: 'wait', TODO: 'plain' } as const;
const state = { DONE: 'Done', WAITING: 'With us', TODO: 'With the producer' } as const;

const Owner = ({ row }: { readonly row: CaseDetail }) => {
  const act = useAct();
  return (
    <Load<Colleague[]> path="/colleagues">
      {(people) => (
        <>
          <Field label="Owner">
            <select
              value={row.ownerId ?? ''}
              disabled={act.isPending}
              onChange={(event) =>
                act.mutate({
                  path: `/applications/${row.id}/owner`,
                  body: { ownerId: event.target.value },
                  said: 'Owner changed',
                })
              }
            >
              {row.ownerId ? null : <option value="">No one yet</option>}
              {people.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.name}
                </option>
              ))}
            </select>
          </Field>
          <Problem error={act.error} />
        </>
      )}
    </Load>
  );
};

/** ONB-15: one application on one page, with where it stands and what is still open. */
export const ApplicationPage = () => {
  const { id = '' } = useParams();
  const act = useAct();
  const [closing, setClosing] = useState(false);
  return (
    <Load<CaseDetail> path={`/applications/${id}`}>
      {(row) => {
        const done = row.steps.filter((step) => step.state === 'DONE').length;
        return (
          <Page
            title={row.name}
            back={{ to: '/production/onboarding', label: 'onboarding' }}
            tags={<CaseTag row={row} />}
            facts={[
              ['NPN', row.npn],
              ['Started', showDate(row.startedAt)],
              ['Days', row.daysOpen],
              ['Came from', row.source === 'INVITATION' ? 'Invitation' : 'Public link'],
            ]}
            actions={
              isOpen(row) ? (
                <>
                  <button type="button" className="button" onClick={() => setClosing(true)}>
                    Close application
                  </button>
                  <button
                    type="button"
                    className="button main"
                    disabled={act.isPending || done < row.steps.length}
                    title={done === row.steps.length ? undefined : row.nextAction}
                    onClick={() =>
                      act.mutate({ path: `/onboarding/${id}/approve`, said: 'Approved' })
                    }
                  >
                    Approve and appoint
                  </button>
                </>
              ) : (
                <Link className="button main" to={`/production/producers/${row.partyId}`}>
                  Open producer
                </Link>
              )
            }
          >
            <Problem error={act.error} />
            <Section title="Progress" icon="chart">
              <Stages stages={row.stages} />
              {isOpen(row) ? (
                <p className="note accent">
                  <strong>Next:</strong> {row.nextAction}
                </p>
              ) : row.decisionReason ? (
                <p className="note hold">{row.decisionReason}</p>
              ) : null}
            </Section>
            <div className="columns">
              <div>
                <Section
                  title="Checklist"
                  icon="tasks"
                  about={`${done} of ${plural(row.steps.length, 'step')} done`}
                >
                  <ul className="rows">
                    {row.steps.map((step) => (
                      <li key={step.key}>
                        <div className="grow">
                          <strong>{step.label}</strong>
                          <p className="quiet small">{step.detail}</p>
                        </div>
                        <Tag tone={tone[step.state]}>{state[step.state]}</Tag>
                      </li>
                    ))}
                  </ul>
                </Section>
                <Section title="Documents" icon="file">
                  <Load<StoredDocument[]> path={`/documents?partyId=${row.partyId}`}>
                    {(documents) => <DocumentTable documents={documents} />}
                  </Load>
                  <p className="quiet small">
                    The signed contract and {DOCUMENT_NAMES.INSURANCE} are added here as they
                    arrive.
                  </p>
                </Section>
              </div>
              <div>
                <Section title="Application" icon="people">
                  <Owner row={row} />
                  <Details
                    rows={[
                      ['Wants to sell', row.lines.map((line) => LINE_NAMES[line]).join(', ')],
                      ['In', row.states.join(', ')],
                      ['Sent to us', showDate(row.submittedAt)],
                      ['Decided', showDate(row.decidedAt)],
                      ...row.answers.map((item) => [item.question, item.answer] as const),
                    ]}
                  />
                  <Link to={`/production/producers/${row.partyId}`}>Open producer record</Link>
                </Section>
                <Section title="Notes" icon="note">
                  <Notes type="onboarding_case" id={id} />
                </Section>
              </div>
            </div>
            {closing ? (
              <FormDrawer
                title="Close this application"
                button="Close and tell them"
                close={() => setClosing(false)}
                save={async (form) => {
                  await post(`/applications/${id}/close`, { reason: form.text('reason') });
                  return 'Application closed';
                }}
              >
                <Field label="Reason" hint="It is emailed to the producer. They can apply again.">
                  <textarea name="reason" rows={3} required minLength={3} />
                </Field>
              </FormDrawer>
            ) : null}
          </Page>
        );
      }}
    </Load>
  );
};
