import { LINE_NAMES, Problem, api, get, showDate } from '@pmc/ui';
import { formatMoney } from '@pmc/domain';
import { useQuery } from '@tanstack/react-query';
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router';
import { type Invited, Start } from './start.js';
import { Status } from './status.js';
import { Sign, StepForm } from './steps.js';
import type { Application, Carrier, Step } from './types.js';

const storeKey = (slug: string): string => `application-${slug}`;
/** Secrets sit after the #, which browsers never send to a server. */
const fromLink = (name: string): string =>
  new URLSearchParams(window.location.hash.slice(1)).get(name) ?? '';

const saved = (slug: string): string | null => {
  const resumed = fromLink('resume');
  try {
    if (resumed) {
      sessionStorage.setItem(storeKey(slug), resumed);
      window.history.replaceState(null, '', window.location.pathname);
    }
    return resumed || sessionStorage.getItem(storeKey(slug));
  } catch {
    return resumed || null;
  }
};

const useInvitation = (slug: string) => {
  const [token] = useState(() => fromLink('invite'));
  return useQuery({
    queryKey: ['invitation', token],
    enabled: token !== '',
    queryFn: async (): Promise<Invited> => ({
      token,
      ...(await api<{ name: string; email: string }>(
        'GET',
        `/public/${slug}/invitation`,
        undefined,
        { 'x-invitation': token },
      )),
    }),
  });
};

/** What was answered, in a line or two per section. */
const answersOf = (view: Application, step: Step): ReactNode => {
  switch (step.key) {
    case 'licenses':
      return `${view.lines.map((line) => LINE_NAMES[line]).join(', ')} in ${view.states.join(', ')}`;
    case 'details':
      return [
        view.name,
        view.principal ? `Principal: ${view.principal}` : '',
        view.contact.email,
        view.contact.phone,
        [
          view.contact.addressLine,
          view.contact.city,
          view.contact.homeState,
          view.contact.postalCode,
        ]
          .filter(Boolean)
          .join(', '),
        view.contact.mailingAddress ? `Mail to: ${view.contact.mailingAddress}` : '',
      ]
        .filter(Boolean)
        .map((line) => <div key={line}>{line}</div>);
    case 'background':
      return view.disclosures.map((item) => {
        const question = view.questions.find(({ key }) => key === item.key)?.text;
        return question ? (
          <div key={item.key}>
            {question} <strong>{item.answer ? `Yes. ${item.explanation}` : 'No'}</strong>
          </div>
        ) : null;
      });
    case 'insurance':
      return view.cover
        ? `${view.cover.carrier}, ${formatMoney(view.cover.limit)}, ends ${showDate(view.cover.expiresOn)}. ${step.detail}`
        : step.detail;
    default:
      return step.detail;
  }
};

const Review = ({
  view,
  steps,
  edit,
  next,
}: {
  readonly view: Application;
  readonly steps: readonly Step[];
  readonly edit: (key: string) => void;
  readonly next: () => void;
}) => {
  const left = steps.filter(
    (step) => step.state === 'TODO' && !step.optional && step.key !== 'training',
  );
  return (
    <div className="stack">
      <dl className="review">
        {steps.map((step) => (
          <div key={step.key}>
            <dt>{step.label}</dt>
            <dd>{answersOf(view, step)}</dd>
            {step.key === 'consent' && step.state === 'DONE' ? null : (
              <button
                type="button"
                className="link-button"
                aria-label={`Edit ${step.label}`}
                onClick={() => edit(step.key)}
              >
                {step.state === 'TODO' ? 'Add' : 'Edit'}
              </button>
            )}
          </div>
        ))}
      </dl>
      <section className="note stack tight">
        <h2>What you will sign for</h2>
        <p>
          Commission level: <strong>{view.terms.level}</strong>
        </p>
        <p>Upline: {view.terms.upline ?? 'none, you deal with us directly'}</p>
        <p>States: {view.states.join(', ') || 'none chosen'}</p>
        {view.terms.plans.map((item) => (
          <p key={item.line}>
            {item.line} plan: {item.plan ?? 'we set it when we approve you'}
          </p>
        ))}
        <p>{view.terms.advance}</p>
      </section>
      {left.length > 0 ? (
        <p className="note hold">
          Finish these first: {left.map((step) => step.label).join(', ')}.
        </p>
      ) : null}
      <button type="button" className="button main" disabled={left.length > 0} onClick={next}>
        Go to the contract
      </button>
    </div>
  );
};

/** One topic at a time, with a way back. Each answer is saved before the next page opens. */
const Guided = ({
  slug,
  token,
  carrier,
  view,
}: {
  readonly slug: string;
  readonly token: string;
  readonly carrier: Carrier;
  readonly view: Application;
}) => {
  const correcting = view.corrections.length > 0;
  const steps = view.steps.filter(
    (step) =>
      step.who === 'PRODUCER' &&
      step.key !== 'signature' &&
      (correcting
        ? view.corrections.some((item) => item.step === step.key)
        : step.key !== 'training' || step.state === 'TODO'),
  );
  // Papers were sent back, so there is nothing to sign again.
  const pages = correcting
    ? steps.map((step) => step.key)
    : [...steps.map((step) => step.key), 'review', 'sign'];
  const [page, setPage] = useState(
    () => steps.find((step) => step.state === 'TODO' && !step.optional)?.key ?? 'review',
  );
  const [fromReview, setFromReview] = useState(false);
  const at = Math.max(0, pages.indexOf(page));
  const key = pages[at] ?? 'review';
  const step = steps.find((item) => item.key === key);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
    window.scrollTo(0, 0);
  }, [key]);
  const go = (to: string | undefined): void => {
    setFromReview(false);
    setPage(to ?? 'review');
  };
  const title = step?.label ?? (key === 'review' ? 'Check your answers' : 'Read and sign');
  const props = {
    slug,
    token,
    carrier,
    view,
    next: () => go(fromReview ? 'review' : pages[at + 1]),
  };
  return (
    <div className="stack">
      <div className="progress">
        <span className="quiet small">
          {correcting ? 'One thing to fix' : `Step ${at + 1} of ${pages.length}`}
        </span>
        <progress max={pages.length} value={at + 1} aria-label="How far you are" />
      </div>
      <div className="row">
        {at > 0 ? (
          <button
            type="button"
            className="button text"
            onClick={() => go(fromReview ? 'review' : pages[at - 1])}
          >
            Back
          </button>
        ) : null}
      </div>
      <h1 ref={heading} tabIndex={-1}>
        {title}
      </h1>
      {step?.help ? <p className="quiet">{step.help}</p> : null}
      {view.corrections
        .filter((item) => item.step === key)
        .map((item) => (
          <p key={item.step} className="note hold">
            We need a correction: {item.note}
          </p>
        ))}
      {step ? (
        <StepForm key={step.key} {...props} step={step} />
      ) : key === 'review' ? (
        <Review
          view={view}
          steps={steps}
          next={() => go('sign')}
          edit={(to) => {
            setPage(to);
            setFromReview(true);
          }}
        />
      ) : (
        <Sign {...props} next={() => undefined} />
      )}
    </div>
  );
};

const Progress = (props: {
  readonly slug: string;
  readonly token: string;
  readonly carrier: Carrier;
  readonly restart: () => void;
}) => {
  const { slug, token } = props;
  const { data: view, error } = useQuery({
    queryKey: ['application', token],
    queryFn: () =>
      api<Application>('GET', `/public/${slug}/application`, undefined, {
        'x-application-token': token,
      }),
  });
  if (error)
    return (
      <div className="stack">
        <Problem error={error} />
        <button type="button" className="button main" onClick={props.restart}>
          Start again
        </button>
      </div>
    );
  if (!view) return <p role="status">Opening your application</p>;
  const signed = view.steps.find((step) => step.key === 'signature')?.state === 'DONE';
  const theirs = view.steps.some(
    (step) => step.who === 'PRODUCER' && step.state === 'TODO' && !step.optional,
  );
  const working = view.status === 'IN_PROGRESS' && (!signed || theirs);
  return working ? <Guided {...props} view={view} /> : <Status {...props} view={view} />;
};

/** ONB-1: an applicant needs no account. Their secret stays in this browser tab, and a link brings it back. */
export const ApplyPage = () => {
  const { slug = '' } = useParams();
  const [token, setToken] = useState(() => saved(slug));
  const { data, error } = useQuery({
    queryKey: ['carrier', slug],
    queryFn: () => get<Carrier>(`/public/${slug}`),
  });
  const invitation = useInvitation(slug);
  useEffect(() => {
    if (data) document.title = `Apply to ${data.brand.displayName}`;
  }, [data]);
  const started = (value: string): void => {
    try {
      sessionStorage.setItem(storeKey(slug), value);
    } catch {
      // Private windows can refuse storage. The emailed link still brings people back.
    }
    setToken(value);
  };
  if (error)
    return (
      <main className="door">
        <Problem error={error} />
      </main>
    );
  if (!data) return null;
  const { email, phone } = data.support;
  return (
    <div style={{ '--accent': data.brand.color } as CSSProperties}>
      {data.tenant.usesSampleData ? (
        <p className="sample">Demo with fictional data. Do not enter real details.</p>
      ) : null}
      <main className="door application">
        <div className="door-card stack">
          <div className="row">
            <span className="mark" aria-hidden>
              {data.brand.displayName.charAt(0)}
            </span>
            <strong>{data.brand.displayName}</strong>
          </div>
          {token ? (
            <Progress
              slug={slug}
              token={token}
              carrier={data}
              restart={() => {
                sessionStorage.removeItem(storeKey(slug));
                setToken(null);
              }}
            />
          ) : (
            <>
              <Problem error={invitation.error} />
              {invitation.isFetching ? null : (
                <Start
                  key={invitation.data?.token}
                  slug={slug}
                  carrier={data}
                  invited={invitation.data ?? null}
                  started={started}
                />
              )}
            </>
          )}
        </div>
        <p className="quiet small apply-foot">
          {email || phone ? (
            <>Need help? {[email, phone].filter(Boolean).join(' or ')}</>
          ) : (
            <>Need help? Contact {data.brand.displayName}.</>
          )}{' '}
          <a href="/portal/">Already a producer? Sign in</a>
        </p>
      </main>
    </div>
  );
};
