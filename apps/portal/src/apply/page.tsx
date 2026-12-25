import { LINE_NAMES, Mark, Problem, api, get, showDate } from '@pmc/ui';
import { formatMoney } from '@pmc/domain';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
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

const keep = (key: string, value: string | null): void => {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, value);
  } catch {
    // Private windows can refuse storage. The emailed link still brings people back.
  }
};
const kept = (key: string): string => {
  try {
    return sessionStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
};
const inviteKey = (slug: string): string => `invitation-${slug}`;

/** FIX-46: a link in the address always wins over what this tab held before. */
const opened = (slug: string): { token: string | null; invite: string } => {
  const resume = fromLink('resume');
  const invite = fromLink('invite');
  if (resume || invite) {
    keep(storeKey(slug), resume || null);
    keep(inviteKey(slug), invite || null);
    // Out of the address, so a reload or a copied address does not open it again.
    window.history.replaceState(null, '', window.location.pathname);
  }
  return { token: kept(storeKey(slug)) || resume || null, invite: kept(inviteKey(slug)) || invite };
};

const useInvitation = (slug: string, token: string) =>
  useQuery({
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

/** What was answered, in a line or two per section. */
const answersOf = (view: Application, step: Step): ReactNode => {
  switch (step.key) {
    case 'licenses':
      return view.states.length === 0
        ? view.licenses.length === 0
          ? `We found no active license for NPN ${view.npn} yet.`
          : 'Choose where you want to sell.'
        : `${view.lines.map((line) => LINE_NAMES[line]).join(', ')} in ${view.states.join(', ')}`;
    case 'details':
      return [
        view.name,
        view.principal ? `Principal: ${view.principal}` : '',
        view.taxIdEnding ? `Federal tax ID ending ${view.taxIdEnding}` : '',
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
            {step.state === 'DONE' && ['consent', 'training'].includes(step.key) ? null : (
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

/** FIX-47: the invitation and the license record name different people, so the number may be wrong. */
const NameCheck = ({
  slug,
  token,
  view,
  restart,
}: {
  readonly slug: string;
  readonly token: string;
  readonly view: Application;
  readonly restart: () => void;
}) => {
  const client = useQueryClient();
  const headers = { 'x-application-token': token };
  const mine = useMutation({
    mutationFn: () =>
      api<Application>(
        'POST',
        `/public/${slug}/application`,
        { step: 'name', mine: true },
        headers,
      ),
    onSuccess: (next) => client.setQueryData(['application', token], next),
  });
  const wrong = useMutation({
    mutationFn: () => api('POST', `/public/${slug}/application/wrong-number`, {}, headers),
    onSuccess: restart,
  });
  return (
    <div className="note hold stack" role="alert">
      <p>
        <strong>Is this your number?</strong> The invitation is for {view.nameProblem?.invited}, but
        NPN {view.npn} belongs to {view.nameProblem?.found}.
      </p>
      <Problem error={mine.error ?? wrong.error} />
      <div className="row">
        <button
          type="button"
          className="button"
          disabled={mine.isPending}
          onClick={() => mine.mutate()}
        >
          Yes, it is mine
        </button>
        <button
          type="button"
          className="button"
          disabled={wrong.isPending}
          onClick={() => wrong.mutate()}
        >
          No, use another number
        </button>
      </div>
    </div>
  );
};

/** One topic at a time, with a way back. Each answer is saved before the next page opens. */
const Guided = ({
  slug,
  token,
  carrier,
  view,
  restart,
}: {
  readonly slug: string;
  readonly token: string;
  readonly carrier: Carrier;
  readonly view: Application;
  readonly restart: () => void;
}) => {
  const correcting = view.corrections.length > 0;
  const steps = view.steps.filter(
    (step) =>
      // A W-9 being checked can still be replaced.
      (step.who === 'PRODUCER' || step.key === 'training' || step.key === 'tax') &&
      step.key !== 'signature' &&
      (correcting
        ? view.corrections.some((item) => item.step === step.key)
        : step.key !== 'training' || step.state === 'TODO' || view.training.length > 0),
  );
  // Papers were sent back, so there is nothing to sign again.
  const pages = correcting
    ? [
        ...steps.map((step) => step.key),
        ...(view.corrections.some((item) => item.step === 'signature') ? ['sign'] : []),
      ]
    : [...steps.map((step) => step.key), 'review', 'sign'];
  const [page, setPage] = useState(
    () =>
      steps.find((step) => step.state === 'TODO' && !step.optional)?.key ??
      (correcting ? 'sign' : 'review'),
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
    restart,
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
          {correcting
            ? pages.length === 1
              ? 'One thing to fix'
              : `Fix ${at + 1} of ${pages.length}`
            : `Step ${at + 1} of ${pages.length}`}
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
      {view.nameProblem ? (
        <NameCheck slug={slug} token={token} view={view} restart={restart} />
      ) : null}
      <h1 ref={heading} tabIndex={-1}>
        {title}
      </h1>
      {step?.help ? <p className="quiet">{step.help}</p> : null}
      {view.corrections
        .filter((item) => item.step === (key === 'sign' ? 'signature' : key))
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
  const signed = view.steps.find((step) => step.key === 'signature')?.state !== 'TODO';
  const theirs = view.steps.some(
    (step) => step.who === 'PRODUCER' && step.state === 'TODO' && !step.optional,
  );
  const working = view.status === 'IN_PROGRESS' && (!signed || theirs);
  return working ? <Guided {...props} view={view} /> : <Status {...props} view={view} />;
};

/** ONB-1: an applicant needs no account. Their secret stays in this browser tab, and a link brings it back. */
export const ApplyPage = () => {
  const { slug = '' } = useParams();
  const [link] = useState(() => opened(slug));
  const [token, setToken] = useState(link.token);
  // Another link opened in this same tab changes only the part after the #.
  useEffect(() => {
    const again = (): void => {
      if (fromLink('invite') || fromLink('resume')) window.location.reload();
    };
    window.addEventListener('hashchange', again);
    return () => window.removeEventListener('hashchange', again);
  }, []);
  const { data, error } = useQuery({
    queryKey: ['carrier', slug],
    queryFn: () => get<Carrier>(`/public/${slug}`),
  });
  const invitation = useInvitation(slug, token ? '' : link.invite);
  useEffect(() => {
    if (data) document.title = `Apply to ${data.brand.displayName}`;
  }, [data]);
  const started = (value: string): void => {
    keep(storeKey(slug), value);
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
            <Mark name={data.brand.displayName} logo={data.brand.logo} />
            <strong>{data.brand.displayName}</strong>
          </div>
          {token ? (
            <Progress
              slug={slug}
              token={token}
              carrier={data}
              restart={() => {
                keep(storeKey(slug), null);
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
