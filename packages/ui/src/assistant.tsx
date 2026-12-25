import type { TraceStep } from '@pmc/domain';
import { useMutation } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { Link } from 'react-router';
import { post } from './api.js';
import { Problem, Trace } from './ui.js';

interface Answer {
  readonly text: string;
  readonly steps: TraceStep[];
  readonly source: { readonly label: string; readonly path: string } | null;
  readonly suggestions: string[];
  /** The term or rate the answer rests on, word for word. */
  readonly quote: string | null;
  readonly offerPerson: boolean;
}

/** Sends the question on in the same words, so nobody types it twice. */
const AskPerson = ({ question }: { readonly question: string }) => {
  const send = useMutation({
    mutationFn: () => post<{ id: string }>('/me/questions', { question }),
  });
  if (send.data)
    return (
      <p className="note accent">
        Sent to a person. <Link to={`/questions/${send.data.id}`}>Follow it in Questions</Link>
      </p>
    );
  return (
    <div className="stack tight">
      <div>
        <button
          type="button"
          className="button"
          disabled={send.isPending}
          onClick={() => send.mutate()}
        >
          Send it to a person
        </button>
      </div>
      <Problem error={send.error} />
    </div>
  );
};

export const Questions = ({
  intro,
  ideas,
}: {
  readonly intro: string;
  readonly ideas: readonly string[];
}) => {
  const [talk, setTalk] = useState<{ readonly question: string; readonly answer: Answer }[]>([]);
  const ask = useMutation({
    mutationFn: async (question: string) => ({
      question,
      answer: await post<Answer>('/assistant', { question }),
    }),
    onSuccess: (turn) => setTalk((before) => [...before, turn]),
  });
  const suggestions = talk.at(-1)?.answer.suggestions;
  return (
    <>
      <div className="talk stack" aria-live="polite">
        {talk.length === 0 ? <p>{intro}</p> : null}
        {talk.map(({ question, answer }, index) => (
          <div key={index} className="stack">
            <p className="said">{question}</p>
            <p style={{ whiteSpace: 'pre-line' }}>{answer.text}</p>
            {answer.quote ? <blockquote className="term-used">{answer.quote}</blockquote> : null}
            {answer.offerPerson ? <AskPerson question={question} /> : null}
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

export const Panel = ({
  title,
  actions,
  close,
  children,
}: {
  readonly title: string;
  readonly actions?: ReactNode;
  readonly close: () => void;
  readonly children: ReactNode;
}) => (
  <aside className="panel" aria-label={title}>
    <header>
      <h2>{title}</h2>
      <div className="row">
        {actions}
        <button type="button" className="button text" onClick={close}>
          Close
        </button>
      </div>
    </header>
    {children}
  </aside>
);
