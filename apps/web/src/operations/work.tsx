import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { post } from '../api.js';
import type { OnboardingView, WorkItem } from '../types.js';
import { LINE_NAMES, plural, words } from '../ui/format.js';
import {
  Drawer,
  Field,
  Ledger,
  Load,
  Money,
  Page,
  Problem,
  Section,
  Tag,
  useToast,
} from '../ui/ui.js';

const useAct = (done: () => void) => {
  const client = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: ({ path, body }: { path: string; body?: object; said: string }) => post(path, body),
    onSuccess: async (_, { said }) => {
      toast(said);
      done();
      await client.invalidateQueries();
    },
  });
};

/** Each kind of work opens with the decision it needs, so most are done without leaving the list. */
const WorkDrawer = ({ item, close }: { readonly item: WorkItem; readonly close: () => void }) => {
  const act = useAct(close);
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
  const action = () => {
    switch (item.type) {
      case 'COMPLIANCE_REVIEW': {
        const kind = item.title.startsWith('Sanctions') ? 'SANCTIONS' : 'BACKGROUND';
        const path = `/producers/${item.subjectId}/checks`;
        return (
          <>
            <Field
              label="Reason for your decision"
              hint="Kept with the record. Only compliance sees it."
            >
              <textarea
                rows={3}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            </Field>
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
        return button('Approve and appoint', `/onboarding/${item.subjectId}/approve`, 'Approved');
      case 'CREDENTIAL':
        return button(
          'I checked it with the provider',
          `/producers/${item.subjectId}/training/verify`,
          'Verified',
        );
      case 'HELD_COMMISSION':
        return (
          <>
            <p className="quiet">Fix the reason first. Then the commission is worked out again.</p>
            {button('Try again', `/policies/${item.subjectId}/retry`, 'Worked out again')}
          </>
        );
      case 'DISPUTE':
        return (
          <Link className="button main" to={`/disputes/${item.subjectId}`}>
            Open the question
          </Link>
        );
      default:
        return (
          <p className="quiet">
            Correct the policy number in the source system and send the event again under a new
            event ID.
          </p>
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
          <Link to={`/producers/${item.subjectId}`}>Open producer</Link>
        ) : null}
      </div>
    </Drawer>
  );
};

export const WorkPage = () => {
  const [open, setOpen] = useState<WorkItem | null>(null);
  return (
    <Page title="Work" lead="Most urgent first. You only see what you can decide.">
      <Load<WorkItem[]> path="/work-items">
        {(items) => (
          <Ledger
            label="Work"
            empty="Nothing is waiting for you."
            rows={items}
            rowKey={(item) => item.id}
            open={setOpen}
            columns={[
              { name: 'What', show: (item) => item.title },
              { name: 'Detail', show: (item) => item.detail },
              { name: 'Why now', show: (item) => item.why },
              {
                name: 'With',
                show: (item) => item.assignee ?? <span className="quiet">No one yet</span>,
              },
              {
                name: 'Money',
                number: true,
                show: (item) => (Number(item.amount) === 0 ? '' : <Money value={item.amount} />),
              },
            ]}
          />
        )}
      </Load>
      <Load<OnboardingView[]> path="/onboarding">
        {(cases) => (
          <Section title="Applications in progress">
            <Ledger
              label="Applications"
              empty="No open applications."
              rows={cases}
              rowKey={(row) => row.id}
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
                  name: 'Still needed',
                  show: (row) => {
                    const left = row.steps.filter((step) => step.state !== 'DONE');
                    return `${plural(left.length, 'step')}: ${left.map((step) => step.label.toLowerCase()).join(', ')}`;
                  },
                },
              ]}
            />
          </Section>
        )}
      </Load>
      {open ? <WorkDrawer item={open} close={() => setOpen(null)} /> : null}
    </Page>
  );
};
