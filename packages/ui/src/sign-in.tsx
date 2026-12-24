import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type CSSProperties, type ReactNode, useEffect, useState } from 'react';
import { api, get, post } from './api.js';
import { Field, Problem } from './ui.js';

type App = 'portal' | 'operations';
const APPS: Record<App, string> = { portal: 'Producer portal', operations: 'Operations' };
const REMEMBERED = 'pmc-open';

interface Options {
  readonly carrier: { readonly slug: string; readonly name: string; readonly color: string } | null;
  readonly demo: readonly {
    readonly email: string;
    readonly name: string;
    readonly tenant: string;
    readonly role: 'PRODUCER' | 'OPERATIONS';
    readonly roleLabel: string;
  }[];
}
type Answer =
  | { readonly next: 'DONE'; readonly app: App; readonly wrongApp: boolean }
  | { readonly next: 'CODE' }
  | { readonly next: 'SET_UP'; readonly secret: string };

/** What a person typed waits here only until the code is entered. */
interface Waiting {
  readonly email: string;
  readonly password: string;
  readonly secret: string | null;
}

const remembered = (fallback: App): App => {
  try {
    const saved = window.localStorage.getItem(REMEMBERED);
    return saved === 'portal' || saved === 'operations' ? saved : fallback;
  } catch {
    return fallback;
  }
};
const remember = (app: App): void => {
  try {
    window.localStorage.setItem(REMEMBERED, app);
  } catch {
    // Private windows can refuse. The choice is then simply not kept.
  }
};
const resetToken = (): string | null =>
  new URLSearchParams(window.location.hash.slice(1)).get('reset');

const Door = ({
  options,
  title,
  children,
}: {
  readonly options: Options | undefined;
  readonly title: string;
  readonly children: ReactNode;
}) => {
  const carrier = options?.carrier;
  useEffect(() => {
    document.title = title;
  }, [title]);
  return (
    <main
      className="door"
      style={(carrier ? { '--accent': carrier.color } : {}) as CSSProperties}
      data-density="standard"
    >
      <div className="door-card stack">
        <div className="row">
          <span className="mark" aria-hidden>
            {(carrier?.name ?? 'P').charAt(0)}
          </span>
          <strong>{carrier?.name ?? 'Producer management and commissions'}</strong>
        </div>
        <h1>{title}</h1>
        {children}
      </div>
    </main>
  );
};

const NewPassword = ({
  options,
  token,
  done,
}: {
  readonly options: Options | undefined;
  readonly token: string;
  readonly done: () => void;
}) => {
  const save = useMutation({
    mutationFn: (password: string) => post('/session/reset', { token, password }),
    onSuccess: done,
  });
  return (
    <Door options={options} title="Choose a new password">
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate(String(new FormData(event.currentTarget).get('password')));
        }}
      >
        <Field label="New password" hint="At least 12 characters. A short sentence works well.">
          <input
            name="password"
            type="password"
            autoComplete="new-password"
            minLength={12}
            required
            autoFocus
          />
        </Field>
        <Problem error={save.error} />
        <button className="button main" disabled={save.isPending}>
          Save password
        </button>
      </form>
    </Door>
  );
};

const Forgot = ({
  options,
  back,
}: {
  readonly options: Options | undefined;
  readonly back: () => void;
}) => {
  const send = useMutation({
    mutationFn: (email: string) => post<{ demoPath: string | null }>('/session/forgot', { email }),
  });
  return (
    <Door options={options} title="Reset your password">
      {send.data ? (
        <>
          <p>If that email has an account, a link is on its way. It works for 30 minutes.</p>
          {send.data.demoPath ? (
            <p className="note">
              This demo sends no email.{' '}
              <a href={send.data.demoPath} onClick={() => setTimeout(() => location.reload())}>
                Open the link
              </a>
            </p>
          ) : null}
        </>
      ) : (
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            send.mutate(String(new FormData(event.currentTarget).get('email')));
          }}
        >
          <Field label="Email">
            <input name="email" type="email" autoComplete="username" required autoFocus />
          </Field>
          <Problem error={send.error} />
          <button className="button main" disabled={send.isPending}>
            Send the link
          </button>
        </form>
      )}
      <button type="button" className="button text" onClick={back}>
        Back to sign in
      </button>
    </Door>
  );
};

const CodeForm = ({
  waiting,
  enter,
  busy,
  error,
}: {
  readonly waiting: Waiting;
  readonly enter: (code: string) => void;
  readonly busy: boolean;
  readonly error: unknown;
}) => (
  <form
    className="stack"
    onSubmit={(event) => {
      event.preventDefault();
      enter(String(new FormData(event.currentTarget).get('code')));
    }}
  >
    {waiting.secret ? (
      <div className="note stack tight">
        <p>
          Add this account to an authenticator app, such as the one already on your phone. Choose to
          enter a key, then type:
        </p>
        <p className="secret">{waiting.secret.match(/.{1,4}/g)?.join(' ')}</p>
        <a
          href={`otpauth://totp/${encodeURIComponent(waiting.email)}?secret=${waiting.secret}&issuer=Producer%20portal`}
        >
          On this phone? Add it in one tap
        </a>
      </div>
    ) : null}
    <Field label="Six-digit code" hint="From your authenticator app. It changes every 30 seconds.">
      <input
        name="code"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="\d{6}"
        title="6 digits"
        required
        autoFocus
      />
    </Field>
    <Problem error={error} />
    <button className="button main" disabled={busy}>
      {waiting.secret ? 'Turn it on and sign in' : 'Sign in'}
    </button>
  </form>
);

/** One page for everyone. The list only says where to land: the account decides what it may open. */
export const SignIn = ({ app }: { readonly app: App }) => {
  const client = useQueryClient();
  const carrier = new URLSearchParams(window.location.search).get('carrier') ?? '';
  const { data: options } = useQuery({
    queryKey: ['/session/options', carrier],
    queryFn: () =>
      get<Options>(`/session/options${carrier ? `?carrier=${encodeURIComponent(carrier)}` : ''}`),
  });
  // Someone who opened Operations by its address wants Operations, whatever was chosen before.
  const [open, setOpen] = useState<App>(app === 'operations' ? app : remembered(app));
  const [forgot, setForgot] = useState(false);
  const [token, setToken] = useState(resetToken);
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  const [elsewhere, setElsewhere] = useState<App | null>(null);

  const land = async (to: App): Promise<void> => {
    if (to === app) await client.resetQueries();
    else window.location.assign(`/${to}/`);
  };
  const enter = useMutation({
    mutationFn: ({ path, body }: { readonly path: string; readonly body: object }) =>
      api<Answer>('POST', path, body, { 'x-app': open }),
    onSuccess: async (answer, { body }) => {
      if (answer.next === 'DONE') {
        remember(answer.app);
        if (answer.wrongApp) setElsewhere(answer.app);
        else await land(answer.app);
        return;
      }
      const { email, password } = body as { email: string; password: string };
      setWaiting({ email, password, secret: answer.next === 'SET_UP' ? answer.secret : null });
    },
  });

  if (token)
    return (
      <NewPassword
        options={options}
        token={token}
        done={() => {
          window.history.replaceState(null, '', window.location.pathname);
          setToken(null);
        }}
      />
    );
  if (elsewhere)
    return (
      <Door options={options} title={`Your account is for the ${APPS[elsewhere].toLowerCase()}`}>
        <p>You are signed in. Operations is only for the carrier’s staff.</p>
        <button type="button" className="button main" onClick={() => void land(elsewhere)}>
          Open the {APPS[elsewhere].toLowerCase()}
        </button>
      </Door>
    );
  if (forgot) return <Forgot options={options} back={() => setForgot(false)} />;
  if (waiting)
    return (
      <Door
        options={options}
        title={waiting.secret ? 'Set up your second step' : 'Enter your code'}
      >
        <CodeForm
          waiting={waiting}
          busy={enter.isPending}
          error={enter.error}
          enter={(code) =>
            enter.mutate({
              path: '/session',
              body: { email: waiting.email, password: waiting.password, code },
            })
          }
        />
        <button
          type="button"
          className="button text"
          onClick={() => {
            enter.reset();
            setWaiting(null);
          }}
        >
          Start again
        </button>
      </Door>
    );

  const people = options?.demo ?? [];
  const slug = options?.carrier?.slug ?? (people.length > 0 ? 'northfield' : null);
  return (
    <Door options={options} title="Sign in">
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          enter.mutate({
            path: '/session',
            body: { email: form.get('email'), password: form.get('password') },
          });
        }}
      >
        <Field label="Email">
          <input name="email" type="email" autoComplete="username" required />
        </Field>
        <Field label="Password">
          <input name="password" type="password" autoComplete="current-password" required />
        </Field>
        <Field label="Open">
          <select value={open} onChange={(event) => setOpen(event.target.value as App)}>
            {Object.entries(APPS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Problem error={enter.error} />
        <button className="button main" disabled={enter.isPending}>
          Sign in
        </button>
      </form>
      <div className="row between">
        <button type="button" className="button text" onClick={() => setForgot(true)}>
          Forgot password?
        </button>
        {slug ? <a href={`/portal/apply/${slug}`}>Apply to become a producer</a> : null}
      </div>
      {people.length > 0 ? (
        <details className="demo-people">
          <summary>Demo: sign in as a sample person</summary>
          {[...new Set(people.map((person) => person.tenant))].map((tenant) => (
            <section key={tenant} className="stack tight">
              <h2 className="small quiet">{tenant}</h2>
              <ul className="people">
                {people
                  .filter((person) => person.tenant === tenant)
                  .map((person) => (
                    <li key={person.email}>
                      <button
                        type="button"
                        onClick={() =>
                          enter.mutate({ path: '/session/demo', body: { email: person.email } })
                        }
                      >
                        <strong>{person.name}</strong>
                        <span className="quiet small">{person.roleLabel}</span>
                      </button>
                    </li>
                  ))}
              </ul>
            </section>
          ))}
        </details>
      ) : null}
    </Door>
  );
};
