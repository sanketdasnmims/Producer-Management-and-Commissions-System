import { usePageLabel } from '../settings.js';
import {
  Conversation,
  DisputeStatus,
  Field,
  FormDrawer,
  Load,
  Page,
  Problem,
  Table,
  post,
  showDate,
  type Dispute,
} from '@pmc/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';

export const QuestionsPage = () => {
  const navigate = useNavigate();
  const [asking, setAsking] = useState(false);
  return (
    <Page
      title={usePageLabel('questions')}
      lead="For a question about one payment, choose it on your Pay page. Ask anything else here."
      actions={
        <button type="button" className="button main" onClick={() => setAsking(true)}>
          Ask a question
        </button>
      }
    >
      {asking ? (
        <FormDrawer
          title="Ask a question"
          button="Send question"
          close={() => setAsking(false)}
          save={async (form) => {
            const { id } = await post<{ id: string }>('/me/questions', {
              question: form.text('question'),
            });
            void navigate(`/questions/${id}`);
            return 'Question sent';
          }}
        >
          <Field label="Your question" hint="A person answers it.">
            <textarea name="question" rows={4} required minLength={5} maxLength={1000} />
          </Field>
        </FormDrawer>
      ) : null}
      <Load<Dispute[]> path="/me/disputes">
        {(disputes) => (
          <Table
            label="Questions"
            empty="You have not asked anything yet."
            rows={disputes}
            rowKey={(row) => row.id}
            open={(row) => void navigate(`/questions/${row.id}`)}
            columns={[
              { name: 'Question', show: (row) => row.messages[0]?.body },
              { name: 'Policy', show: (row) => row.policyNumber },
              { name: 'Asked', show: (row) => showDate(row.createdAt) },
              { name: 'Status', show: (row) => <DisputeStatus dispute={row} /> },
            ]}
          />
        )}
      </Load>
    </Page>
  );
};

export const QuestionPage = () => {
  const { id = '' } = useParams();
  const client = useQueryClient();
  const reply = useMutation({
    mutationFn: (body: string) => post(`/me/disputes/${id}/reply`, { body }),
    onSuccess: () => client.invalidateQueries(),
  });
  return (
    <Load<Dispute[]> path="/me/disputes">
      {(disputes) => {
        const dispute = disputes.find((item) => item.id === id);
        if (!dispute) return <p>That question was not found.</p>;
        return (
          <Page
            title={dispute.policyNumber ? `Question about ${dispute.policyNumber}` : 'Question'}
            back={{ to: '/questions', label: 'questions' }}
            tags={<DisputeStatus dispute={dispute} />}
          >
            <Conversation dispute={dispute} />
            <form
              className="stack narrow"
              onSubmit={(event) => {
                event.preventDefault();
                const form = event.currentTarget;
                reply.mutate(String(new FormData(form).get('body')), {
                  onSuccess: () => form.reset(),
                });
              }}
            >
              <Field
                label="Reply"
                hint={
                  dispute.status === 'WITH_PERSON'
                    ? 'The commissions team will see this.'
                    : 'Your reply goes to a person on the commissions team.'
                }
              >
                <textarea name="body" rows={3} required minLength={2} />
              </Field>
              <Problem error={reply.error} />
              <div>
                <button className="button main" disabled={reply.isPending}>
                  Send reply
                </button>
              </div>
            </form>
          </Page>
        );
      }}
    </Load>
  );
};
