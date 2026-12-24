import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '../api.js';
import { Field, Problem } from '../ui/ui.js';

interface DemoPerson {
  readonly email: string;
  readonly name: string;
  readonly tenant: string;
  readonly role: string;
}

export const SignIn = () => {
  const client = useQueryClient();
  const { data } = useQuery({
    queryKey: ['/session/options'],
    queryFn: () => get<{ demo: DemoPerson[] }>('/session/options'),
  });
  const enter = useMutation({
    mutationFn: ({ path, body }: { path: string; body: object }) => post(path, body),
    onSuccess: () => client.resetQueries(),
  });
  const carriers = [...new Set((data?.demo ?? []).map((person) => person.tenant))];
  return (
    <div className="door">
      <div className="door-paper">
        <h1>Every producer cleared. Every cent explained.</h1>
      </div>
      <main className="door-form stack wide">
        <form
          className="stack narrow"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            enter.mutate({
              path: '/session',
              body: { email: form.get('email'), password: form.get('password') },
            });
          }}
        >
          <h2>Sign in</h2>
          <Field label="Email">
            <input name="email" type="email" autoComplete="username" required />
          </Field>
          <Field label="Password">
            <input name="password" type="password" autoComplete="current-password" required />
          </Field>
          <Problem error={enter.error} />
          <div>
            <button className="button main" disabled={enter.isPending}>
              Sign in
            </button>
          </div>
        </form>
        {carriers.map((carrier) => (
          <section key={carrier} className="stack">
            <h2>Try the demo at {carrier}</h2>
            <ul className="people">
              {data?.demo
                .filter((person) => person.tenant === carrier)
                .map((person) => (
                  <li key={person.email}>
                    <button
                      type="button"
                      onClick={() =>
                        enter.mutate({ path: '/session/demo', body: { email: person.email } })
                      }
                    >
                      <strong>{person.name}</strong>
                      <span className="quiet small">{person.role}</span>
                    </button>
                  </li>
                ))}
            </ul>
          </section>
        ))}
        {carriers.length > 0 ? (
          <p className="quiet">
            Both carriers and everyone in them are fictional.{' '}
            <a href="/apply/northfield">Apply as a new producer</a>
          </p>
        ) : null}
      </main>
    </div>
  );
};
