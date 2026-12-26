import {
  Details,
  Load,
  Money,
  Problem,
  type Priority,
  Tag,
  type Work,
  type WorkStep,
  actAsAgent,
  post,
  useSession,
} from '@pmc/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { DIFFICULTY } from './preview/priorities.js';

interface Taken {
  readonly id: string;
  readonly label: string;
  readonly failed: string | null;
}

/** One prepared step. The words can be changed, and nothing goes out before the button is pressed. */
const NextStep = ({
  step,
  main,
  busy,
  take,
}: {
  readonly step: WorkStep;
  readonly main: boolean;
  readonly busy: boolean;
  readonly take: (step: WorkStep, text: string | null) => void;
}) => {
  const [text, setText] = useState(step.draft?.text ?? '');
  const short = step.draft !== null && text.trim().length < 3;
  return (
    <form
      className="stack tight"
      onSubmit={(event) => {
        event.preventDefault();
        take(step, step.draft ? text.trim() : null);
      }}
    >
      <p>{step.because}</p>
      {step.draft ? (
        <label className="field">
          {step.draft.label}
          <textarea
            rows={text.length > 200 ? 9 : text.length > 80 ? 6 : 3}
            maxLength={1900}
            value={text}
            disabled={busy}
            onChange={(event) => setText(event.target.value)}
          />
        </label>
      ) : null}
      <div>
        <button className={`button ${main ? 'main' : ''}`} disabled={busy || short}>
          {step.label}
        </button>
      </div>
    </form>
  );
};

/** ADR-009: finds the cause, prepares the next step, and waits for a person each time. */
const OneTask = ({ task, leave }: { readonly task: string; readonly leave: () => void }) => {
  const client = useQueryClient();
  const { aiModel, aiName } = useSession();
  const [taken, setTaken] = useState<readonly Taken[]>([]);
  const look = useMutation({
    mutationFn: (tried: readonly Taken[]) =>
      post<Work>('/agent/work', { key: task, tried: tried.map((item) => item.id) }),
  });
  const { mutate: start } = look;
  useEffect(() => start([]), [start]);
  const act = useMutation({
    mutationFn: async ({ step, text }: { step: WorkStep; text: string | null }) => {
      // History says the agent did it, in the name of the person who pressed the button.
      actAsAgent(true);
      try {
        await post(step.path, {
          ...step.body,
          ...(step.draft && text !== null ? { [step.draft.field]: text } : {}),
        });
      } finally {
        actAsAgent(false);
      }
    },
    onSettled: async (_result, failure, { step }) => {
      const next = [...taken, { id: step.id, label: step.label, failed: failure?.message ?? null }];
      setTaken(next);
      await client.invalidateQueries();
      start(next);
    },
  });
  const work = look.data;
  const busy = look.isPending || act.isPending;
  const [first, ...others] = work?.steps ?? [];
  return (
    <div className="talk stack" aria-live="polite">
      {work?.title ? <h3>{work.title}</h3> : null}
      {taken.length > 0 ? (
        <ol className="steps">
          {taken.map((item, index) => (
            <li key={index} data-state={item.failed ? 'todo' : 'done'}>
              <span aria-label={item.failed ? 'Did not work' : 'Done'}>
                {item.failed ? '!' : '✓'}
              </span>
              <span>
                {item.label}
                {item.failed ? <span className="debit">. {item.failed}</span> : null}
              </span>
            </li>
          ))}
        </ol>
      ) : null}
      {busy ? (
        <p className="quiet">
          {act.isPending
            ? 'Doing it'
            : aiModel
              ? `${aiName} is looking into it. This can take up to a minute.`
              : 'Looking into it'}
        </p>
      ) : work ? (
        work.done ? (
          <>
            <p>
              <strong>{taken.length > 0 ? 'Finished.' : 'Nothing is left to do here.'}</strong>
              {taken.length > 0 ? ' It is off the list.' : null}
            </p>
            <div>
              <button type="button" className="button main" onClick={leave}>
                Choose the next one
              </button>
            </div>
          </>
        ) : (
          <>
            <ul className="stack tight">
              {work.found.map((text) => (
                <li key={text}>{text}</li>
              ))}
            </ul>
            {work.facts.length > 0 ? (
              <details>
                <summary>Facts</summary>
                <Details rows={work.facts.map(({ label, value }) => [label, value] as const)} />
              </details>
            ) : null}
            {first && work.advised ? (
              <>
                <h3>Next step</h3>
                <NextStep
                  key={first.id}
                  step={first}
                  main
                  busy={busy}
                  take={(step, text) => act.mutate({ step, text })}
                />
              </>
            ) : null}
            {work.yours ? <p className="note accent">{work.yours}</p> : null}
            {(work.advised ? others : work.steps).length > 0 ? (
              <details open={!work.advised}>
                <summary>Other ways</summary>
                <div className="stack">
                  {(work.advised ? others : work.steps).map((step) => (
                    <NextStep
                      key={step.id}
                      step={step}
                      main={false}
                      busy={busy}
                      take={(chosen, text) => act.mutate({ step: chosen, text })}
                    />
                  ))}
                </div>
              </details>
            ) : null}
            <p className="small">
              <Link to={work.place.path}>{work.place.label}</Link>
              {work.by === 'MODEL' ? <span className="quiet">. Written by {aiName}</span> : null}
            </p>
          </>
        )
      ) : null}
      <Problem error={look.error} />
      {busy || work?.done ? null : (
        <div>
          <button type="button" className="button text" onClick={leave}>
            Another task
          </button>
        </div>
      )}
    </div>
  );
};

/** With no task yet it offers the most important ones. */
export const TaskHelper = ({
  task,
  choose,
}: {
  readonly task: string | null;
  readonly choose: (key: string) => void;
}) => {
  const [picking, setPicking] = useState(task === null);
  if (task && !picking) return <OneTask task={task} leave={() => setPicking(true)} />;
  return (
    <div className="talk stack">
      <p>Pick a task. AI finds the cause and prepares each step. You approve every one.</p>
      <Load<{ items: Priority[] }> path="/priorities?sort=IMPORTANCE">
        {({ items }) =>
          items.length === 0 ? (
            <p>Nothing is waiting.</p>
          ) : (
            <ul className="rows">
              {items.slice(0, 8).map((item) => (
                <li key={item.key}>
                  <span className="grow">
                    <button
                      type="button"
                      className="link-button"
                      style={{ textAlign: 'left' }}
                      onClick={() => choose(item.key)}
                    >
                      {item.title}
                    </button>
                    <span className="quiet small" style={{ display: 'block' }}>
                      {item.reasons[0]}
                      {Number(item.money) === 0 || item.reasons[0]?.startsWith('$') ? null : (
                        <>
                          , <Money value={item.money} />
                        </>
                      )}
                    </span>
                  </span>
                  <Tag tone={DIFFICULTY[item.difficulty][0]}>{DIFFICULTY[item.difficulty][1]}</Tag>
                </li>
              ))}
            </ul>
          )
        }
      </Load>
    </div>
  );
};
