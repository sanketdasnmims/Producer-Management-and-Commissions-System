import {
  CheckedForm,
  ConfirmButton,
  Field,
  Load,
  Page,
  Problem,
  Section,
  Tag,
  api,
  showDate,
  useAct,
  useSession,
  useToast,
} from '@pmc/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

interface Connection {
  readonly ending: string;
  readonly addedBy: string;
  readonly addedAt: string;
  readonly problem: string;
  readonly problemAt: string | null;
}

/** The carrier's own key for Claude. It is tried before it is saved, and never shown again. */
export const AiPage = () => {
  const { seesSensitive } = useSession();
  const client = useQueryClient();
  const toast = useToast();
  const act = useAct();
  // A new form after each save, so the key does not stay on the screen.
  const [round, setRound] = useState(0);
  const save = useMutation({
    mutationFn: (form: FormData) => api('PUT', '/ai-connection', { key: form.get('key') }),
    onSuccess: async () => {
      setRound(round + 1);
      toast('Claude is connected');
      await client.invalidateQueries();
    },
  });
  return (
    <Page
      title="AI"
      lead="Connect Claude with your own key. Without one, the assistants use built-in rules."
    >
      <Load<{ connection: Connection | null; onServer: boolean }> path="/ai-connection">
        {({ connection, onServer }) => (
          <>
            <Section title="Claude" icon="spark">
              <div className="row between">
                <span className="row">
                  <Tag
                    tone={connection?.problem ? 'bad' : connection || onServer ? 'good' : 'plain'}
                  >
                    {connection?.problem
                      ? 'Not working'
                      : connection || onServer
                        ? 'Connected'
                        : 'Not connected'}
                  </Tag>
                  {connection
                    ? `Key ending ${connection.ending}, added by ${connection.addedBy} on ${showDate(connection.addedAt)}.`
                    : onServer
                      ? 'With a key set on the server.'
                      : 'Add a key below.'}
                </span>
                {connection && seesSensitive ? (
                  <ConfirmButton
                    label="Remove key"
                    title="Remove this key?"
                    className="button"
                    busy={act.isPending}
                    act={() =>
                      act.mutate({ method: 'DELETE', path: '/ai-connection', said: 'Key removed' })
                    }
                  >
                    <p>
                      The assistants go back to{' '}
                      {onServer ? 'the key on the server' : 'built-in rules'}.
                    </p>
                  </ConfirmButton>
                ) : null}
              </div>
              {connection?.problem ? (
                <p className="note debit">
                  {connection.problem} Until then, built-in rules answer.
                </p>
              ) : null}
              <Problem error={act.error} />
            </Section>
            {seesSensitive ? (
              <Section
                title={connection ? 'Use another key' : 'Add your key'}
                icon="gear"
                about="Anthropic bills your own account for what is used."
              >
                <CheckedForm key={round} submit={(form) => save.mutate(form)}>
                  <Field
                    label="Anthropic API key"
                    name="key"
                    hint="It is tried first, then kept sealed. It is never shown again."
                  >
                    <input
                      name="key"
                      type="password"
                      required
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="sk-ant-"
                    />
                  </Field>
                  <p className="quiet small">
                    Make a key at{' '}
                    <a href="https://platform.claude.com" target="_blank" rel="noreferrer">
                      platform.claude.com
                    </a>
                    .
                  </p>
                  <Problem error={save.error} />
                  <div>
                    <button className="button main" disabled={save.isPending}>
                      {save.isPending ? 'Trying the key' : 'Connect'}
                    </button>
                  </div>
                </CheckedForm>
              </Section>
            ) : (
              <p className="note">Someone with access to sensitive records can change this.</p>
            )}
            <Section title="What is sent to Anthropic" icon="shield">
              <ul className="stack tight">
                <li>Questions typed to the assistants, in the portal and here.</li>
                <li>
                  The records needed to answer: names of producers, policies, premium, pay, licenses
                  and tasks. A producer’s question only ever reads their own.
                </li>
                <li>For a task: its facts, and the steps that can be taken.</li>
                <li>For a settings change: your plans, rates, products and producer names.</li>
                <li>
                  Documents people add, such as W-9s, voided checks, certificates and applications.
                  These hold tax and bank numbers.
                </li>
              </ul>
              <p className="quiet small">
                Answers and tasks leave out customer names, addresses, emails, phone numbers, birth
                dates, tax and bank numbers and background findings. Claude can only read. A figure
                it writes must be in your records, or the answer is not shown. Every change waits
                for a person.
              </p>
            </Section>
          </>
        )}
      </Load>
    </Page>
  );
};
