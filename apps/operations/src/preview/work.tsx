import {
  Drawer,
  ExportLink,
  Field,
  Load,
  Money,
  Page,
  Pills,
  Problem,
  Table,
  type WorkItem,
  useAct,
  useSession,
} from '@pmc/ui';
import { type ReactNode, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { RepairForm } from './unmatched.js';

/** Each kind of work opens with the decision it needs, so most are done without leaving the list. */
const WorkDrawer = ({ item, close }: { readonly item: WorkItem; readonly close: () => void }) => {
  const act = useAct(close);
  const { seesSensitive } = useSession();
  const [reason, setReason] = useState('');
  const button = (label: string, path: string, said: string, body?: object, main = true) => (
    <button
      type="button"
      className={`button ${main ? 'main' : ''}`}
      disabled={act.isPending || (body !== undefined && reason.trim().length < 3)}
      onClick={() => act.mutate({ path, said, ...(body ? { body } : {}) })}
    >
      {label}
    </button>
  );
  const why = (label: string, hint?: string) => (
    <Field label={label} hint={hint}>
      <textarea rows={3} value={reason} onChange={(event) => setReason(event.target.value)} />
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
    switch (item.type) {
      case 'COMPLIANCE_REVIEW': {
        if (!seesSensitive) return <p className="note">Ask a colleague who may see this record.</p>;
        const kind = item.title.startsWith('Sanctions') ? 'SANCTIONS' : 'BACKGROUND';
        const path = `/producers/${item.subjectId}/checks`;
        return (
          <>
            {why('Reason for your decision', 'Kept with the record. The producer never sees it.')}
            <div className="row">
              {button('Clear this finding', path, 'Cleared', { kind, clear: true, reason })}
              {button('Do not clear', path, 'Not cleared', { kind, clear: false, reason }, false)}
            </div>
            <p className="quiet small">
              Not clearing closes any open application. Send the notices the Fair Credit Reporting
              Act requires before you decide.
            </p>
          </>
        );
      }
      case 'ONBOARDING_REVIEW':
        return link(`/production/onboarding/${item.subjectId}`, 'Open the application');
      case 'CREDENTIAL':
        return button(
          'I checked it with the provider',
          `/producers/${item.subjectId}/training/verify`,
          'Verified',
        );
      case 'DOCUMENT':
        return link('/production/documents', 'Review the document');
      case 'APPOINTMENT':
        return (
          <div className="row">
            {button('Send it again', `/filings/${item.subjectId}/submit`, 'Sent again')}
            <Link to="/production/filings">All filings</Link>
          </div>
        );
      case 'SYNC_FAILED':
        return button('Check again', `/producers/${item.subjectId}/sync`, 'Checked');
      case 'HELD_COMMISSION':
        return (
          <>
            <p className="quiet">Fix the reason first. Then the commission is worked out again.</p>
            {button('Try again', `/policies/${item.subjectId}/retry`, 'Worked out again')}
          </>
        );
      case 'DISPUTE':
        return link(`/production/questions/${item.subjectId}`, 'Open the question');
      case 'SUSPENSE':
        return <RepairForm id={item.subjectId} done={close} />;
      default:
        return (
          <>
            {why('What you did about it')}
            {button('Close this task', `/work-items/${item.id}/done`, 'Task closed', { reason })}
          </>
        );
    }
  };
  return (
    <Drawer title={item.title} close={close}>
      <p>{item.detail}</p>
      <p className="quiet">{item.why}</p>
      {action()}
      <Problem error={act.error} />
      <div className="row">
        {item.assignee ? (
          <p className="quiet">{item.assignee} is working on this.</p>
        ) : (
          <button
            type="button"
            className="button"
            onClick={() =>
              act.mutate({ path: `/work-items/${item.id}/claim`, said: 'This is yours now' })
            }
          >
            Take this
          </button>
        )}
        {item.subjectType === 'party' ? (
          <Link to={`/production/producers/${item.subjectId}`}>Open producer</Link>
        ) : null}
        {item.subjectType === 'policy' ? (
          <Link to={`/production/policies/${item.subjectId}`}>Open policy</Link>
        ) : null}
      </div>
    </Drawer>
  );
};

const GROUPS = {
  ALL: { label: 'All', types: [] },
  PRODUCERS: {
    label: 'Producers',
    types: [
      'ONBOARDING_REVIEW',
      'COMPLIANCE_REVIEW',
      'CREDENTIAL',
      'DOCUMENT',
      'APPOINTMENT',
      'SYNC_FAILED',
      'LICENSE_LOST',
    ],
  },
  PAY: { label: 'Pay', types: ['HELD_COMMISSION', 'DISPUTE'] },
  DATA: { label: 'Data', types: ['SUSPENSE', 'EVENT_CONFLICT'] },
} as const satisfies Record<string, { label: string; types: readonly string[] }>;
type Group = keyof typeof GROUPS;
const inGroup = (item: WorkItem, group: Group): boolean =>
  group === 'ALL' || (GROUPS[group].types as readonly string[]).includes(item.type);

export const TasksPage = () => {
  const [group, setGroup] = useState<Group>('ALL');
  const [params, setParams] = useSearchParams();
  const open = (id: string | null): void => setParams(id ? { open: id } : {}, { replace: true });
  return (
    <Page title="Tasks" lead="Most urgent first." actions={<ExportLink href="/export/tasks" />}>
      <Load<WorkItem[]> path="/work-items">
        {(items) => {
          const chosen = items.find((item) => item.id === params.get('open'));
          return (
            <>
              <Pills
                label="Kind of task"
                value={group}
                choose={setGroup}
                options={(Object.keys(GROUPS) as Group[]).map((key) => ({
                  key,
                  label: GROUPS[key].label,
                  count: items.filter((item) => inGroup(item, key)).length,
                }))}
              />
              <Table
                label="Tasks"
                empty="Nothing is waiting for you."
                rows={items.filter((item) => inGroup(item, group))}
                rowKey={(item) => item.id}
                open={(item) => open(item.id)}
                columns={[
                  { name: 'Task', show: (item) => item.title },
                  { name: 'Detail', show: (item) => item.detail },
                  { name: 'Why now', show: (item) => item.why },
                  {
                    name: 'With',
                    show: (item) => item.assignee ?? <span className="quiet">No one yet</span>,
                  },
                  {
                    name: 'Money',
                    number: true,
                    show: (item) =>
                      Number(item.amount) === 0 ? '' : <Money value={item.amount} />,
                  },
                ]}
              />
              {chosen ? <WorkDrawer item={chosen} close={() => open(null)} /> : null}
            </>
          );
        }}
      </Load>
    </Page>
  );
};
