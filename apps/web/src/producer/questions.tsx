import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router';
import { post } from '../api.js';
import type { Dispute } from '../types.js';
import { Conversation, DisputeStatus } from '../ui/dispute.js';
import { showDate } from '../ui/format.js';
import { Field, Ledger, Load, Page, Problem } from '../ui/ui.js';

export const QuestionsPage = () => {
  const navigate = useNavigate();
  return (
    <Page title="Questions" lead="Ask about any line on your Pay page.">
      <Load<Dispute[]> path="/me/disputes">
        {(disputes) => (
          <Ledger
            label="Questions"
            empty="You have not asked about a payment yet."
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
            actions={<DisputeStatus dispute={dispute} />}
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
