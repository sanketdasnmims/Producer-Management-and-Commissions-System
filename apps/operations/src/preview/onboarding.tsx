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
  useLevelName,
  useToast,
} from '@pmc/ui';
import type { ProductLine } from '@pmc/domain';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { DocumentTable } from './credentials.js';
import { SavedViews, useFilter } from '../lists.js';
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
      {row.corrections.length > 0
        ? 'Needs a correction'
        : row.waitingOn === 'CARRIER'
          ? 'In review'
          : 'Waiting on producer'}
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

interface Terms {
  readonly level?: string;
  readonly uplineId?: string;
  readonly plans?: Partial<Record<ProductLine, string>>;
}
interface Choices {
  readonly levels: Record<string, string>;
  readonly uplines: { readonly id: string; readonly name: string }[];
  readonly plans: { readonly code: string; readonly name: string }[];
  readonly usual: Partial<Record<ProductLine, string>>;
}

const termsOf = (form: FormData): Terms => {
  const read = (name: string): string => {
    const value = form.get(name);
    return typeof value === 'string' ? value : '';
  };
  const plans = Object.fromEntries(
    Object.keys(LINE_NAMES).flatMap((line) => {
      const code = read(`plan.${line}`);
      return code ? [[line, code]] : [];
    }),
  );
  return {
    ...(read('level') ? { level: read('level') } : {}),
    ...(read('uplineId') ? { uplineId: read('uplineId') } : {}),
    ...(Object.keys(plans).length > 0 ? { plans } : {}),
  };
};
const inviteBody = (form: FormData): object => ({
  name: form.get('name'),
  email: form.get('email'),
  terms: termsOf(form),
});

/** Who they work under and what they are paid, set once, up front. Only the lines they apply for count. */
const TermFields = ({ now }: { readonly now?: Terms }) => (
  <Load<Choices> path="/term-choices">
    {(choices) => (
      <>
        <div className="form-grid">
          <Field label="Upline">
            <select name="uplineId" defaultValue={now?.uplineId ?? ''}>
              <option value="">None, or decide later</option>
              {choices.uplines.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Commission level">
            <select name="level" defaultValue={now?.level ?? ''}>
              <option value="">Usual starting level</option>
              {Object.entries(choices.levels).map(([code, name]) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <details>
          <summary>Commission plans, set to the usual one for each line</summary>
          <div className="form-grid" style={{ marginTop: '0.75rem' }}>
            {(Object.entries(LINE_NAMES) as [ProductLine, string][]).map(([line, label]) => (
              <Field key={line} label={label}>
                <select
                  name={`plan.${line}`}
                  defaultValue={now?.plans?.[line] ?? choices.usual[line] ?? ''}
                >
                  <option value="">Decide later</option>
                  {choices.plans.map((plan) => (
                    <option key={plan.code} value={plan.code}>
                      {plan.name}
                    </option>
                  ))}
                </select>
              </Field>
            ))}
          </div>
        </details>
      </>
    )}
  </Load>
);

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
            one.mutate(inviteBody(new FormData(event.currentTarget)));
          }}
        >
          <Field label="Name">
            <input name="name" />
          </Field>
          <Field label="Email">
            <input name="email" type="email" required />
          </Field>
          <TermFields />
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

const SHOWS: readonly Show[] = ['OPEN', 'PRODUCER', 'CARRIER', 'APPROVED', 'DECLINED', 'INVITED'];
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
  const [show, setShow] = useFilter<Show>('show', 'OPEN', SHOWS);
  const [search, setSearch] = useFilter<string>('find', '');
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const inviting = params.has('invite');
  return (
    <Page
      title="Onboarding"
      lead="From invitation to ready to sell."
      actions={
        <button type="button" className="button main" onClick={() => setParams({ invite: '1' })}>
          Invite a producer
        </button>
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
                <div className="toolbar">
                  <Find
                    label="Find an applicant"
                    hint="Name or NPN"
                    value={search}
                    change={setSearch}
                  />
                  <Pills
                    label="Status"
                    value={show}
                    choose={setShow}
                    options={[
                      ...(
                        [
                          ['OPEN', 'All open'],
                          ['PRODUCER', 'Waiting on producer'],
                          ['CARRIER', 'In review'],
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
                  <span className="push row">
                    <SavedViews />
                    <ExportLink href="/export/applications" />
                  </span>
                </div>
                {show === 'INVITED' ? (
                  <Invitations rows={invitations} />
                ) : (
                  <Table
                    label="Applications"
                    empty={
                      <>
                        No application here.
                        <Link to="/production/onboarding?invite=1">Invite a producer</Link>
                      </>
                    }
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
  readonly terms: Terms;
  /** Why this one needs a person, whatever the setting for automatic approval. */
  readonly needsPerson: string[];
  readonly nameProblem: { readonly invited: string; readonly found: string } | null;
  readonly nameConfirmed: boolean;
  readonly signature: {
    readonly signed: string;
    readonly legal: string;
    readonly reason: string;
  } | null;
  readonly disclosures: {
    readonly question: string;
    readonly answer: boolean;
    readonly explanation: string;
    readonly details: { readonly on?: string; readonly state?: string; readonly outcome?: string };
  }[];
}
/** What an applicant can put right. The rest is the carrier's own work. */
const OURS = new Set(['checks']);
/** Steps that may stay open after an approval. The server keeps the same list. */
const MAY_FOLLOW = new Set(['training', 'payment', 'insurance', 'tax']);
const tone = { DONE: 'good', WAITING: 'wait', TODO: 'plain' } as const;
const state = { DONE: 'Done', WAITING: 'In review', TODO: 'Waiting on producer' } as const;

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

/** FIX-39: asks for one or more sections again. Everything else stays as it is. */
const ReturnDrawer = ({ row, close }: { readonly row: CaseDetail; readonly close: () => void }) => {
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const sections = row.steps.filter((step) => !OURS.has(step.key));
  return (
    <FormDrawer
      title="Send it back for a correction"
      button="Send back and tell them"
      close={close}
      save={async (form) => {
        await post(`/applications/${row.id}/return`, {
          corrections: [...chosen].map((step) => ({ step, note: form.text(`note.${step}`) })),
        });
        return 'Sent back. They see only what needs fixing.';
      }}
    >
      <p>Choose what needs fixing. They keep every other answer.</p>
      {sections.map((step) => (
        <div key={step.key} className="stack tight">
          <label className="check">
            <input
              type="checkbox"
              checked={chosen.has(step.key)}
              onChange={() => {
                const next = new Set(chosen);
                if (!next.delete(step.key)) next.add(step.key);
                setChosen(next);
              }}
            />
            {step.label}
          </label>
          {chosen.has(step.key) ? (
            <Field label="What is needed" hint="They see these words.">
              <input name={`note.${step.key}`} required minLength={5} maxLength={400} />
            </Field>
          ) : null}
        </div>
      ))}
    </FormDrawer>
  );
};

/** ONB-15: one application on one page, with where it stands and what is still open. */
export const ApplicationPage = () => {
  const { id = '' } = useParams();
  const act = useAct();
  const [closing, setClosing] = useState<'CLOSE' | 'RETURN' | 'TERMS' | 'CONDITIONS' | null>(null);
  const levelName = useLevelName();
  return (
    <Load<CaseDetail> path={`/applications/${id}`}>
      {(row) => {
        const done = row.steps.filter((step) => step.state === 'DONE').length;
        const canWait = row.steps.filter((step) => step.state !== 'DONE' && step.optional);
        const noTaxForm = row.steps.some((step) => step.key === 'tax' && step.state !== 'DONE');
        const left = row.steps.filter((step) => step.state !== 'DONE' && !step.optional);
        const later = left.filter((step) => MAY_FOLLOW.has(step.key));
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
                  <button type="button" className="button" onClick={() => setClosing('CLOSE')}>
                    Close application
                  </button>
                  {row.submittedAt ? (
                    <button type="button" className="button" onClick={() => setClosing('RETURN')}>
                      Send back
                    </button>
                  ) : null}
                  {row.steps.some((step) => step.key === 'checks' && step.state === 'DONE') &&
                  !row.stages.some((stage) => stage.key === 'filed') ? (
                    <button
                      type="button"
                      className="button"
                      disabled={act.isPending}
                      onClick={() =>
                        act.mutate({
                          path: `/onboarding/${id}/pre-appoint`,
                          said: 'Appointments requested. See State filings.',
                        })
                      }
                    >
                      Appoint before approval
                    </button>
                  ) : null}
                  {left.length > 0 && later.length === left.length ? (
                    <button
                      type="button"
                      className="button"
                      onClick={() => setClosing('CONDITIONS')}
                    >
                      Approve with conditions
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="button main"
                    disabled={act.isPending || left.length > 0}
                    title={left.length === 0 ? undefined : row.nextAction}
                    onClick={() =>
                      act.mutate({ path: `/onboarding/${id}/approve`, said: 'Approved' })
                    }
                  >
                    Approve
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
            {row.nameProblem ? (
              <p className="note hold">
                <strong>Check the NPN.</strong> They were invited as {row.nameProblem.invited}, but
                NPN {row.npn} belongs to {row.nameProblem.found}.{' '}
                {row.nameConfirmed
                  ? 'The applicant says the number is theirs.'
                  : 'The applicant has not answered yet.'}
              </p>
            ) : null}
            {row.signature ? (
              <p className="note hold">
                <strong>Check the signature.</strong> The contract is signed as{' '}
                {row.signature.signed}, but the application is for {row.signature.legal}. They say:{' '}
                {row.signature.reason} <Link to="/production/tasks">Decide in Tasks</Link>
              </p>
            ) : null}
            <Section title="Progress" icon="chart">
              <Stages stages={row.stages} />
              {isOpen(row) ? (
                <p className="note accent">
                  <strong>Next:</strong> {row.nextAction}
                  {row.needsPerson.length > 0 && row.submittedAt
                    ? `. A person decides because: ${row.needsPerson.join(' ')}`
                    : ''}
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
                  about={`${done} of ${plural(row.steps.length, 'step')} done${canWait.length > 0 ? `. ${canWait.map((step) => step.label).join(', ')} can follow` : ''}`}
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
                {row.disclosures.length > 0 ? (
                  <Section title="Background answers" icon="shield">
                    <ul className="rows">
                      {row.disclosures.map((item) => (
                        <li key={item.question}>
                          <div className="grow">
                            {item.question}
                            {item.explanation ? (
                              <p className="quiet">
                                {[
                                  showDate(item.details.on),
                                  item.details.state,
                                  item.details.outcome,
                                ]
                                  .filter(Boolean)
                                  .join(', ')}
                                . {item.explanation}
                              </p>
                            ) : null}
                          </div>
                          <Tag tone={item.answer ? 'wait' : 'plain'}>
                            {item.answer ? 'Yes' : 'No'}
                          </Tag>
                        </li>
                      ))}
                    </ul>
                  </Section>
                ) : null}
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
                      ['Applies as', row.kind === 'PERSON' ? 'A person' : 'An agency'],
                      ...(row.principal ? [['Principal', row.principal] as const] : []),
                      ...row.answers.map((item) => [item.question, item.answer] as const),
                    ]}
                  />
                  <Link to={`/production/producers/${row.partyId}`}>Open producer record</Link>
                </Section>
                <Section
                  title="Contract terms"
                  icon="money"
                  actions={
                    isOpen(row) ? (
                      <button type="button" className="button" onClick={() => setClosing('TERMS')}>
                        Change
                      </button>
                    ) : null
                  }
                >
                  <Load<Choices> path="/term-choices">
                    {(choices) => (
                      <Details
                        rows={[
                          [
                            'Upline',
                            choices.uplines.find((item) => item.id === row.terms.uplineId)?.name ??
                              'None set',
                          ],
                          ['Level', levelName(row.terms.level) || 'Usual starting level'],
                          ...row.lines.map(
                            (line) =>
                              [
                                `${LINE_NAMES[line]} plan`,
                                choices.plans.find((plan) => plan.code === row.terms.plans?.[line])
                                  ?.name ?? 'None set',
                              ] as const,
                          ),
                        ]}
                      />
                    )}
                  </Load>
                </Section>
                <Section title="Notes" icon="note">
                  <Notes type="onboarding_case" id={id} />
                </Section>
              </div>
            </div>
            {closing === 'RETURN' ? (
              <ReturnDrawer row={row} close={() => setClosing(null)} />
            ) : null}
            {closing === 'CONDITIONS' ? (
              <FormDrawer
                title="Approve with conditions"
                button="Approve now"
                close={() => setClosing(null)}
                save={async (form) => {
                  await post(`/onboarding/${id}/approve`, {
                    conditions: later.map((step) => ({
                      step: step.key,
                      dueOn: form.text(step.key),
                    })),
                    reason: form.optional('reason') ?? '',
                  });
                  return 'Approved. We remind you if something is late.';
                }}
              >
                <p>
                  They join now and finish these later. Commission still waits for whatever the
                  selling rules need. After the last day they cannot sell until it is done.
                </p>
                {later.map((step) => (
                  <Field key={step.key} label={`${step.label}, last day`} hint={step.detail}>
                    <input name={step.key} type="date" required />
                  </Field>
                ))}
                {noTaxForm ? (
                  <Field
                    label="Why it cannot wait for the W-9"
                    hint="Nobody has accepted it yet. Your reason is kept in History."
                  >
                    <textarea name="reason" rows={2} required minLength={5} maxLength={400} />
                  </Field>
                ) : null}
              </FormDrawer>
            ) : null}
            {closing === 'TERMS' ? (
              <FormDrawer
                title="Level, upline and plans"
                button="Save terms"
                close={() => setClosing(null)}
                save={async (form) => {
                  await post(`/applications/${id}/terms`, termsOf(form.data));
                  return 'Terms saved';
                }}
              >
                <p>They are put in place when the application is approved.</p>
                <TermFields now={row.terms} />
              </FormDrawer>
            ) : null}
            {closing === 'CLOSE' ? (
              <FormDrawer
                title="Close this application"
                button="Close and tell them"
                close={() => setClosing(null)}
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
