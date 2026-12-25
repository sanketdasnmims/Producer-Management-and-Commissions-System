import {
  Problem,
  actAsAgent,
  api,
  useToast,
  plural,
  post,
  type AgentPlan,
  type ChangeSet,
  EffectNote,
  type PayEffect,
} from '@pmc/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useDraft } from './configuration/draft.js';
import { type Hands, Stopped, createHands } from './hands.js';

type Mode = 'EACH' | 'LIVE' | 'ALL';
type Phase = 'IDLE' | 'PLANNING' | 'PLANNED' | 'WORKING' | 'PAUSED' | 'TESTED' | 'LIVE' | 'STOPPED';

const MODES: Record<Mode, string> = {
  EACH: 'Ask before every step',
  LIVE: 'Ask before going live',
  ALL: 'Do everything. Changes to pay still wait for a colleague',
};
const IDEAS = [
  'Create a plan called Life Plus on collected premium: 60% first year and 5% on renewals for all levels',
  'Start a bonus program called Growth Club for life in 2027: 2% at $100,000 of premium and 3% at $250,000',
  'Raise Life level by 1 point for all levels from next month',
  'Set the minimum payment to $50',
  'Texas should appoint before the sale, with 20 days to file',
];

/** AGT-1 to AGT-12: plans from plain words, then works the real screens while you watch. */
export const Agent = () => {
  const navigate = useNavigate();
  const client = useQueryClient();
  const draft = useDraft();
  const latest = useRef(draft);
  const made = useRef<string | null>(null);
  const toast = useToast();
  useEffect(() => {
    latest.current = draft;
  }, [draft]);

  const [prompt, setPrompt] = useState('');
  const [asked, setAsked] = useState('');
  const [mode, setMode] = useState<Mode>('LIVE');
  const [phase, setPhase] = useState<Phase>('IDLE');
  const [plan, setPlan] = useState<AgentPlan | null>(null);
  const [done, setDone] = useState(0);
  const [set, setSet] = useState<ChangeSet | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [effect, setEffect] = useState<PayEffect | null>(null);

  // Kept outside React, so the working loop always reads the newest value.
  const control = useRef<{ state: 'RUN' | 'PAUSE' | 'STOP'; resume: () => void }>({
    state: 'RUN',
    resume: () => undefined,
  });
  const hands = useRef<Hands | null>(null);
  const finish = (): void => {
    actAsAgent(false);
    hands.current?.rest();
    hands.current = null;
  };
  useEffect(
    () => () => {
      control.current.state = 'STOP';
      control.current.resume();
      finish();
    },
    [],
  );

  const pause = async (): Promise<void> => {
    actAsAgent(false);
    setPhase('PAUSED');
    await new Promise<void>((resume) => {
      control.current.resume = resume;
    });
    if (control.current.state === 'STOP') throw new Stopped();
    setPhase('WORKING');
    actAsAgent(true);
  };
  const ready = async (): Promise<void> => {
    if (control.current.state === 'STOP') throw new Stopped();
    if (control.current.state === 'PAUSE') await pause();
  };
  const carryOn = (): void => {
    control.current.state = 'RUN';
    control.current.resume();
  };
  const stop = (): void => {
    control.current.state = 'STOP';
    control.current.resume();
  };

  const open = plan !== null && plan.questions.length > 0 && phase === 'PLANNED';
  const startOver = (): void => {
    setPlan(null);
    setAsked('');
    setPhase('IDLE');
  };
  const makePlan = async (text: string): Promise<void> => {
    setAsked(text);
    setPrompt('');
    setError(null);
    setSet(null);
    setEffect(null);
    setDone(0);
    setPhase('PLANNING');
    try {
      const made = await post<AgentPlan>('/agent/plan', {
        prompt: text,
        // The server decides whether this answers the question or is a new wish.
        earlier: open ? { request: plan.request, answers: plan.answers } : null,
      });
      setPlan(made);
      setAsked([made.request, ...made.answers].join('\n'));
      setPhase('PLANNED');
      if (made.steps.length > 0)
        setEffect(
          await post<PayEffect>(
            '/changes/effect',
            made.steps.map((step) => step.change),
          ),
        );
    } catch (failure) {
      setError(failure);
      setPhase('IDLE');
    }
  };

  const work = async (chosen: AgentPlan): Promise<void> => {
    control.current.state = 'RUN';
    setError(null);
    setPhase('WORKING');
    actAsAgent(true);
    try {
      const id = await latest.current.start(chosen.title, asked);
      made.current = id;
      hands.current = createHands({
        go: (path) => void navigate(path),
        open: (change) => latest.current.edit(change),
        ready,
      });
      for (const [index, step] of chosen.steps.entries()) {
        setDone(index);
        if (mode === 'EACH') await pause();
        await hands.current.step(step);
      }
      setDone(chosen.steps.length);
      await ready();
      await navigate(`/configuration/changes/${id}`);
      let result = await post<ChangeSet>(`/change-sets/${id}/test`);
      setSet(result);
      if (mode === 'ALL' && !result.needsSecond) {
        await ready();
        result = await post<ChangeSet>(`/change-sets/${id}/release`);
        setSet(result);
      }
      setPhase(result.status === 'LIVE' ? 'LIVE' : 'TESTED');
    } catch (failure) {
      if (!(failure instanceof Stopped)) setError(failure);
      setPhase('STOPPED');
    } finally {
      finish();
      await client.invalidateQueries();
    }
  };

  /** Before going live nothing has changed, so throwing the draft away is the undo. */
  const discard = async (): Promise<void> => {
    if (!made.current) return;
    try {
      await api('DELETE', `/change-sets/${made.current}`);
      made.current = null;
      setSet(null);
      setPlan(null);
      setPhase('IDLE');
      setAsked('');
      toast('Thrown away. Nothing changed.');
      await client.invalidateQueries();
    } catch (failure) {
      setError(failure);
    }
  };
  const decide = async (path: 'release' | 'undo'): Promise<void> => {
    if (!set) return;
    try {
      const result = await post<ChangeSet>(`/change-sets/${set.id}/${path}`);
      setSet(result);
      setPhase(path === 'release' ? 'LIVE' : 'IDLE');
      await client.invalidateQueries();
    } catch (failure) {
      setError(failure);
    }
  };

  const busy = phase === 'WORKING' || phase === 'PAUSED' || phase === 'PLANNING';
  return (
    <>
      <div className="talk stack" aria-live="polite">
        {phase === 'IDLE' && !asked ? (
          <>
            <p>
              Say what should change. The agent works these screens for you, in your name and with
              your rights, while you watch.
            </p>
            <ul className="stack tight">
              {IDEAS.map((idea) => (
                <li key={idea}>
                  <button
                    type="button"
                    className="button text"
                    style={{ textAlign: 'left' }}
                    onClick={() => void makePlan(idea)}
                  >
                    {idea}
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {asked ? (
          <p className="said" style={{ whiteSpace: 'pre-line' }}>
            {asked}
          </p>
        ) : null}
        {phase === 'PLANNING' ? <p className="quiet">Planning</p> : null}
        {plan && phase !== 'PLANNING' ? (
          <>
            {plan.refused.map((text) => (
              <p key={text} className="note debit">
                {text}
              </p>
            ))}
            {plan.questions.map((text) => (
              <p key={text} className="note accent">
                {text}
              </p>
            ))}
            {plan.steps.length > 0 ? (
              <>
                <h3>{plural(plan.steps.length, 'step')}, then a test</h3>
                <ol className="steps">
                  {plan.steps.map((step, index) => {
                    const state =
                      index < done
                        ? 'done'
                        : index === done && (phase === 'WORKING' || phase === 'PAUSED')
                          ? 'doing'
                          : 'todo';
                    return (
                      <li key={index} data-state={state}>
                        <span
                          aria-label={{ done: 'Done', doing: 'Doing now', todo: 'To do' }[state]}
                        >
                          {state === 'done' ? '✓' : index + 1}
                        </span>
                        <span>{step.say}</span>
                      </li>
                    );
                  })}
                </ol>
              </>
            ) : null}
          </>
        ) : null}
        {plan && (phase === 'PLANNED' || phase === 'TESTED')
          ? plan.warnings.map((text) => (
              <p key={text} className="note hold">
                {text}
              </p>
            ))
          : null}
        {!set?.effect && effect && phase === 'PLANNED' ? <EffectNote effect={effect} /> : null}
        {set?.effect ? <EffectNote effect={set.effect} /> : null}
        {phase === 'LIVE' ? (
          <p>
            <strong>These changes are live.</strong>
          </p>
        ) : null}
        {phase === 'IDLE' && set?.status === 'UNDONE' ? (
          <p>Undone. Settings and pay are as they were.</p>
        ) : null}
        {phase === 'STOPPED' ? (
          <p>Stopped. Nothing went live. The steps already done are in your changes.</p>
        ) : null}
        {phase === 'TESTED' && set?.needsSecond ? (
          <p className="note hold">
            This changes pay, so a colleague must put it live. Send them this page.
          </p>
        ) : null}
        <Problem error={error} />
        <div className="row">
          {phase === 'PLANNED' && plan && plan.steps.length > 0 ? (
            <button type="button" className="button main" onClick={() => void work(plan)}>
              {plan.questions.length > 0 ? 'Do these steps only' : 'Start'}
            </button>
          ) : null}
          {phase === 'WORKING' ? (
            <button
              type="button"
              className="button"
              onClick={() => (control.current.state = 'PAUSE')}
            >
              Pause
            </button>
          ) : null}
          {phase === 'PAUSED' ? (
            <button type="button" className="button main" onClick={carryOn}>
              {mode === 'EACH' ? 'Do this step' : 'Carry on'}
            </button>
          ) : null}
          {phase === 'WORKING' || phase === 'PAUSED' ? (
            <button type="button" className="button" onClick={stop}>
              Stop
            </button>
          ) : null}
          {phase === 'TESTED' && !set?.needsSecond ? (
            <button type="button" className="button main" onClick={() => void decide('release')}>
              Go live
            </button>
          ) : null}
          {phase === 'TESTED' || phase === 'STOPPED' ? (
            <button type="button" className="button" onClick={() => void discard()}>
              Throw it all away
            </button>
          ) : null}
          {phase === 'LIVE' ? (
            <button type="button" className="button" onClick={() => void decide('undo')}>
              Undo
            </button>
          ) : null}
        </div>
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (prompt.trim()) void makePlan(prompt.trim());
        }}
      >
        <label className="field">
          {open ? 'Your answer, or a new request' : 'What should change?'}
          <textarea
            rows={3}
            value={prompt}
            disabled={busy}
            onChange={(event) => setPrompt(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
          />
        </label>
        <label className="field small">
          How much it may do
          <select
            value={mode}
            disabled={busy}
            onChange={(event) => setMode(event.target.value as Mode)}
          >
            {Object.entries(MODES).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button className="button main" disabled={busy}>
          Make a plan
        </button>
        {open ? (
          <button type="button" className="button text" onClick={startOver}>
            Start over
          </button>
        ) : null}
      </form>
    </>
  );
};
