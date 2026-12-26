import {
  type Evidence,
  Details,
  Drawer,
  ExportLink,
  Field,
  Icon,
  Load,
  Money,
  Page,
  Pills,
  Problem,
  Table,
  type WorkItem,
  showDate,
  useAct,
  useSession,
} from '@pmc/ui';
import { type ReactNode, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useWorkOn } from '../helper.js';
import { SavedViews, useFilter } from '../lists.js';
import { RepairForm } from './unmatched.js';

interface Colleague {
  readonly id: string;
  readonly name: string;
  readonly seesSensitive: boolean;
}

/** The one thing that finishes this task, with everything needed to decide already on the page. */
const Decision = ({
  item,
  evidence,
  done,
}: {
  readonly item: WorkItem;
  readonly evidence: Evidence;
  readonly done: () => void;
}) => {
  const act = useAct(done);
  const stay = useAct();
  const { seesSensitive, today } = useSession();
  const [reason, setReason] = useState('');
  const missing = reason.trim().length < 3;
  const send = (
    label: string,
    path: string,
    said: string,
    {
      body,
      main = true,
      needsReason = false,
    }: { body?: object; main?: boolean; needsReason?: boolean } = {},
  ) => (
    <button
      type="button"
      className={`button ${main ? 'main' : ''}`}
      disabled={act.isPending || (needsReason && missing)}
      onClick={() => act.mutate({ path, said, ...(body ? { body } : {}) })}
    >
      {label}
    </button>
  );
  const why = (label: string, hint?: string) => (
    <Field label={label} hint={hint}>
      <textarea rows={2} value={reason} onChange={(event) => setReason(event.target.value)} />
    </Field>
  );
  const link = (to: string, label: string) => (
    <div>
      <Link className="button main" to={to}>
        {label}
      </Link>
    </div>
  );
  const action = (): ReactNode => {
    if (item.restricted && !seesSensitive)
      return (
        <p className="note">
          Only a colleague who may open sensitive records can decide this. Pass it on below.
        </p>
      );
    switch (item.type) {
      case 'COMPLIANCE_REVIEW': {
        const kind = item.title.startsWith('Sanctions') ? 'SANCTIONS' : 'BACKGROUND';
        const path = `/producers/${item.subjectId}/checks`;
        const { noticeOn, refuseFrom } = evidence;
        const early = refuseFrom !== null && today < refuseFrom;
        return (
          <>
            {why('Reason for your decision', 'Kept with the record. The producer never sees it.')}
            <div className="row">
              {send('Clear this finding', path, 'Cleared', {
                body: { kind, clear: true, reason },
                needsReason: true,
              })}
            </div>
            <section className="note stack tight">
              <h3>Turning them down takes three steps</h3>
              <ol className="stack tight">
                <li>
                  1. First notice, with a copy of the report.{' '}
                  {noticeOn ? (
                    <strong>Sent {showDate(noticeOn)}.</strong>
                  ) : (
                    <button
                      type="button"
                      className="link-button"
                      disabled={stay.isPending}
                      onClick={() =>
                        stay.mutate({
                          path: `/producers/${item.subjectId}/first-notice`,
                          body: { kind },
                          said: 'First notice sent',
                        })
                      }
                    >
                      Send it now
                    </button>
                  )}
                </li>
                <li>
                  2. Time for them to answer.{' '}
                  {refuseFrom ? `Until ${showDate(refuseFrom)}.` : 'It starts with the notice.'}
                </li>
                <li>
                  3. Final decision and second notice.{' '}
                  {noticeOn && !early
                    ? send('Turn them down', path, 'Turned down, and they were told', {
                        body: { kind, clear: false, reason },
                        main: false,
                        needsReason: true,
                      })
                    : null}
                </li>
              </ol>
              <p className="quiet small">
                The notices use sample wording until compliance supplies its own.
              </p>
              <Problem error={stay.error} />
            </section>
          </>
        );
      }
      case 'INSURANCE_REVIEW':
        return (
          <>
            {why(
              evidence.documentId ? 'Reason, if you turn it down' : 'How you checked it',
              'If you turn it down, the producer sees this.',
            )}
            <div className="row">
              {send(
                'Accept the cover',
                `/producers/${item.subjectId}/insurance`,
                'Cover accepted',
                {
                  body: { accept: true, ...(missing ? {} : { reason }) },
                  needsReason: !evidence.documentId,
                },
              )}
              {send(
                'Ask for it again',
                `/producers/${item.subjectId}/insurance`,
                'Asked for it again',
                {
                  body: { accept: false, reason },
                  main: false,
                  needsReason: true,
                },
              )}
            </div>
          </>
        );
      case 'DOCUMENT':
        return (
          <>
            {why('Reason, if you turn it down', 'The producer sees this.')}
            <div className="row">
              {send('Accept it', `/documents/${item.subjectId}/review`, 'Accepted', {
                body: { accept: true },
              })}
              {send(
                'Ask for it again',
                `/documents/${item.subjectId}/review`,
                'Asked for it again',
                {
                  body: { accept: false, reason },
                  main: false,
                  needsReason: true,
                },
              )}
            </div>
          </>
        );
      case 'SIGNATURE_REVIEW':
        return (
          <>
            {why('Reason for your decision', 'If they must sign again, they see this.')}
            <div className="row">
              {send(
                'Accept the signature',
                `/onboarding/${item.subjectId}/signature`,
                'Signature accepted',
                { body: { accept: true, reason }, needsReason: true },
              )}
              {send(
                'Ask them to sign again',
                `/onboarding/${item.subjectId}/signature`,
                'Asked to sign again',
                { body: { accept: false, reason }, main: false, needsReason: true },
              )}
            </div>
          </>
        );
      case 'AUTHORITY':
        return (
          <>
            {why('Reason, if you say no', 'The producer sees this.')}
            <div className="row">
              {send('Approve', `/authority/${item.subjectId}`, 'Approved', {
                body: { approve: true },
              })}
              {send('Say no', `/authority/${item.subjectId}`, 'Answered', {
                body: { approve: false, reason },
                main: false,
                needsReason: true,
              })}
            </div>
          </>
        );
      case 'RECOVERY_APPROVAL':
        return (
          <div className="row">
            {send('Approve the change', `/recovery/${item.subjectId}`, 'Approved', {
              body: { approve: true },
            })}
            {send('Say no', `/recovery/${item.subjectId}`, 'Left as it was', {
              body: { approve: false },
              main: false,
            })}
          </div>
        );
      case 'PAYEE_REVIEW':
        return (
          <>
            <p className="quiet small">
              Until someone confirms them, payments to this producer wait. To refuse, remove the
              account on the producer’s page.
            </p>
            <div className="row">
              {send('This payee is right', `/payees/${item.subjectId}/confirm`, 'Payee confirmed')}
            </div>
          </>
        );
      case 'BONUS_EXCEPTION':
        return (
          <div className="row">
            {send('Approve', `/program-exceptions/${item.subjectId}/decide`, 'Approved', {
              body: { approve: true },
            })}
            {send('Say no', `/program-exceptions/${item.subjectId}/decide`, 'Declined', {
              body: { approve: false },
              main: false,
            })}
          </div>
        );
      case 'AGREEMENT_APPROVAL':
        return (
          <div className="row">
            {send('Approve', `/agreements/${item.subjectId}/decide`, 'Approved', {
              body: { approve: true },
            })}
            {send('Say no', `/agreements/${item.subjectId}/decide`, 'Declined', {
              body: { approve: false },
              main: false,
            })}
          </div>
        );
      case 'PROFIT_APPROVAL':
        return (
          <>
            <p className="quiet small">
              If a figure is wrong, enter the results again on the program’s page.
            </p>
            <div>
              {send('Approve and pay', `/profit-results/${item.subjectId}/approve`, 'Approved')}
            </div>
          </>
        );
      case 'CONDITION_LATE':
        return evidence.partyId
          ? link(`/production/producers/${evidence.partyId}`, 'Open the producer')
          : null;
      case 'WORKFLOW_STEP':
        return (
          <>
            {why('A note, if you want one')}
            <div>
              {send(
                'Finish this step',
                `/workflow-steps/${item.subjectId}/finish`,
                'Step finished',
                {
                  body: { note: reason },
                },
              )}
            </div>
          </>
        );
      case 'ONBOARDING_REVIEW':
        return link(`/production/onboarding/${item.subjectId}`, 'Review the application');
      case 'SETUP':
        return (
          <>
            {link(`/production/producers/${item.subjectId}/overview`, 'Open the producer')}
            {why('What you did about it')}
            <div>
              {send('Mark it done', `/work-items/${item.id}/done`, 'Task closed', {
                body: { reason },
                main: false,
                needsReason: true,
              })}
            </div>
          </>
        );
      case 'CREDENTIAL':
        return (
          <div>
            {send(
              'I checked it with the provider',
              `/producers/${item.subjectId}/training/verify`,
              'Verified',
            )}
          </div>
        );
      case 'APPOINTMENT':
        return (
          <div className="row">
            {send('Send it to the state', `/filings/${item.subjectId}/submit`, 'Sent')}
            <Link to="/production/filings">All filings</Link>
          </div>
        );
      case 'SYNC_FAILED':
        return <div>{send('Check again', `/producers/${item.subjectId}/sync`, 'Checked')}</div>;
      case 'HELD_COMMISSION':
        return (
          <>
            {evidence.blockers.length > 0 ? (
              <p className="quiet small">
                Once this is fixed, the commission is released by itself.
              </p>
            ) : null}
            <div>
              {send('Try again now', `/policies/${item.subjectId}/retry`, 'Worked out again', {
                main: evidence.blockers.length === 0,
              })}
            </div>
          </>
        );
      case 'DISPUTE':
        return link(`/production/questions/${item.subjectId}`, 'Answer the question');
      case 'SUSPENSE':
        return <RepairForm id={item.subjectId} done={done} />;
      default:
        return (
          <>
            {why('What you did about it')}
            <div>
              {send('Close this task', `/work-items/${item.id}/done`, 'Task closed', {
                body: { reason },
                needsReason: true,
              })}
            </div>
          </>
        );
    }
  };
  return (
    <>
      {evidence.blockers.length > 0 ? (
        <section className="stack tight">
          <h3>What stops it</h3>
          <ul className="rows">
            {evidence.blockers.map((blocker, index) => (
              <li key={blocker.text}>
                <span className="grow">{blocker.text}</span>
                <Link className={`button ${index === 0 ? 'main' : ''}`} to={blocker.to}>
                  {blocker.fix}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {action()}
      <Problem error={act.error} />
    </>
  );
};

const WorkDrawer = ({
  item,
  finished,
  close,
}: {
  readonly item: WorkItem;
  /** Opens the next task, so finishing one leads to another. */
  readonly finished: () => void;
  readonly close: () => void;
}) => {
  const assign = useAct();
  const workOn = useWorkOn();
  const { seesSensitive } = useSession();
  return (
    <Drawer title={item.title} close={close}>
      <p>{item.detail}</p>
      {item.restricted ? null : (
        <div>
          <button
            type="button"
            className="button"
            onClick={() => {
              workOn(`${item.type}:${item.subjectId}`);
              close();
            }}
          >
            <Icon name="spark" />
            Work on it with AI
          </button>
        </div>
      )}
      <Load<Evidence> path={`/work-items/${item.id}/evidence`}>
        {(evidence) => (
          <>
            {evidence.facts.length > 0 ? (
              <Details rows={evidence.facts.map(({ label, value }) => [label, value] as const)} />
            ) : null}
            {evidence.documentId && (seesSensitive || !item.restricted) ? (
              <div>
                <a
                  className="button"
                  href={`/api/documents/${evidence.documentId}/file`}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open the file
                </a>
              </div>
            ) : null}
            <Decision key={item.id} item={item} evidence={evidence} done={finished} />
            <div className="row between">
              <Load<Colleague[]> path="/colleagues">
                {(people) => (
                  <Field label="With">
                    <select
                      value={item.assigneeId ?? ''}
                      disabled={assign.isPending}
                      onChange={(event) =>
                        assign.mutate({
                          path: `/work-items/${item.id}/assign`,
                          body: { userId: event.target.value },
                          said: 'Task passed on',
                        })
                      }
                    >
                      {item.assigneeId ? null : <option value="">No one yet</option>}
                      {people
                        .filter((person) => person.seesSensitive || !item.restricted)
                        .map((person) => (
                          <option key={person.id} value={person.id}>
                            {person.name}
                          </option>
                        ))}
                    </select>
                  </Field>
                )}
              </Load>
              {evidence.partyId ? (
                <Link to={`/production/producers/${evidence.partyId}`}>Open producer</Link>
              ) : null}
            </div>
            <Problem error={assign.error} />
          </>
        )}
      </Load>
    </Drawer>
  );
};

const GROUPS = {
  ALL: { label: 'All', types: [] },
  MINE: { label: 'Mine', types: [] },
  PRODUCERS: {
    label: 'Producers',
    types: [
      'ONBOARDING_REVIEW',
      'COMPLIANCE_REVIEW',
      'SIGNATURE_REVIEW',
      'INSURANCE_REVIEW',
      'AUTHORITY',
      'SETUP',
      'CREDENTIAL',
      'DOCUMENT',
      'APPOINTMENT',
      'SYNC_FAILED',
      'LICENSE_LOST',
      'WORKFLOW_STEP',
      'CONDITION_LATE',
    ],
  },
  PAY: {
    label: 'Pay',
    types: [
      'HELD_COMMISSION',
      'DISPUTE',
      'RECOVERY_APPROVAL',
      'PAYEE_REVIEW',
      'BONUS_EXCEPTION',
      'AGREEMENT_APPROVAL',
      'PROFIT_APPROVAL',
    ],
  },
  DATA: { label: 'Data', types: ['SUSPENSE', 'EVENT_CONFLICT'] },
} as const satisfies Record<string, { label: string; types: readonly string[] }>;
type Group = keyof typeof GROUPS;
const KEYS = Object.keys(GROUPS) as Group[];

export const TasksPage = () => {
  const { id: me } = useSession();
  const [group, setGroup] = useFilter<Group>('show', 'ALL', KEYS);
  const [params, setParams] = useSearchParams();
  const open = (id: string | null): void =>
    setParams(
      (before) => {
        const after = new URLSearchParams(before);
        if (id) after.set('open', id);
        else after.delete('open');
        return after;
      },
      { replace: true },
    );
  const inGroup = (item: WorkItem, key: Group): boolean =>
    key === 'ALL' ||
    (key === 'MINE'
      ? item.assigneeId === me
      : (GROUPS[key].types as readonly string[]).includes(item.type));
  return (
    <Page title="Tasks" lead="Most urgent first.">
      <Load<WorkItem[]> path="/work-items">
        {(items) => {
          const shown = items.filter((item) => inGroup(item, group));
          const at = items.findIndex((item) => item.id === params.get('open'));
          const chosen = items[at];
          return (
            <>
              <div className="toolbar">
                <Pills
                  label="Kind of task"
                  value={group}
                  choose={setGroup}
                  options={KEYS.map((key) => ({
                    key,
                    label: GROUPS[key].label,
                    count: items.filter((item) => inGroup(item, key)).length,
                  }))}
                />
                <span className="push row">
                  <SavedViews />
                  <ExportLink href="/export/tasks" />
                </span>
              </div>
              <Table
                label="Tasks"
                empty="Nothing is waiting here. New work appears by itself."
                rows={shown}
                rowKey={(item) => item.id}
                open={(item) => open(item.id)}
                columns={[
                  { name: 'Task', whole: true, show: (item) => item.title },
                  { name: 'Why now', whole: true, show: (item) => item.why },
                  { name: 'With', show: (item) => item.assignee ?? 'No one yet' },
                  { name: 'Detail', fill: true, show: (item) => item.detail },
                  {
                    name: 'Money',
                    number: true,
                    show: (item) =>
                      Number(item.amount) === 0 ? '' : <Money value={item.amount} />,
                  },
                ]}
              />
              {chosen ? (
                <WorkDrawer
                  key={chosen.id}
                  item={chosen}
                  close={() => open(null)}
                  finished={() => {
                    const list = shown.filter((item) => item.id !== chosen.id);
                    open(list[Math.min(shown.indexOf(chosen), list.length - 1)]?.id ?? null);
                  }}
                />
              ) : null}
            </>
          );
        }}
      </Load>
    </Page>
  );
};
