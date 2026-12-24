import type { TraceStep } from '@pmc/domain';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { post } from '../api.js';
import { useCan, useSession } from '../session/session.js';
import { Problem, Trace } from '../ui/ui.js';
import { Agent } from './agent.js';

interface Answer {
  readonly text: string;
  readonly steps: TraceStep[];
  readonly source: { readonly label: string; readonly path: string } | null;
  readonly suggestions: string[];
}

const Questions = () => {
  const { partyId } = useSession();
  const [talk, setTalk] = useState<{ readonly question: string; readonly answer: Answer }[]>([]);
  const ask = useMutation({
    mutationFn: async (question: string) => ({
      question,
      answer: await post<Answer>('/assistant', { question }),
    }),
    onSuccess: (turn) => setTalk((before) => [...before, turn]),
  });
  const ideas = partyId
    ? [
        'What will I be paid next?',
        'Where can I sell today?',
        'How close am I to my bonus?',
        'Do I owe any advances?',
      ]
    : ['What should I do first?'];
  const suggestions = talk.at(-1)?.answer.suggestions;
  return (
    <>
      <div className="talk stack" aria-live="polite">
        {talk.length === 0 ? (
          <p>
            {partyId
              ? 'Ask about your pay, advances, bonus or where you can sell.'
              : 'Ask about your work, or name a producer in full and ask about their pay, advances or where they can sell.'}
          </p>
        ) : null}
        {talk.map(({ question, answer }, index) => (
          <div key={index} className="stack">
            <p className="said">{question}</p>
            <p>{answer.text}</p>
            {answer.steps.length > 0 ? <Trace steps={answer.steps} /> : null}
            {answer.source ? (
              <p className="small">
                From <Link to={answer.source.path}>{answer.source.label}</Link>
              </p>
            ) : null}
          </div>
        ))}
        {ask.isPending ? <p className="quiet">Looking it up</p> : null}
        <Problem error={ask.error} />
        {talk.length === 0 || suggestions?.length ? (
          <ul className="stack tight">
            {(suggestions?.length ? suggestions : ideas).map((idea) => (
              <li key={idea}>
                <button type="button" className="button text" onClick={() => ask.mutate(idea)}>
                  {idea}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          ask.mutate(String(new FormData(form).get('question')));
          form.reset();
        }}
      >
        <label className="field">
          Your question
          <input name="question" required minLength={2} autoComplete="off" />
        </label>
        <button className="button main" disabled={ask.isPending}>
          Ask
        </button>
      </form>
    </>
  );
};

/** One panel for both kinds of help. Changing settings appears only for people who may. */
export const AssistantPanel = ({ close }: { readonly close: () => void }) => {
  const canChange = useCan()('config.edit');
  const [changing, setChanging] = useState(canChange);
  return (
    <aside className="panel" aria-label="Assistant">
      <header>
        <h2>{changing ? 'Agent' : 'Assistant'}</h2>
        <div className="row">
          {canChange ? (
            <button type="button" className="button text" onClick={() => setChanging(!changing)}>
              {changing ? 'Ask a question' : 'Change settings'}
            </button>
          ) : null}
          <button type="button" className="button text" onClick={close}>
            Close
          </button>
        </div>
      </header>
      {changing ? <Agent /> : <Questions />}
    </aside>
  );
};
