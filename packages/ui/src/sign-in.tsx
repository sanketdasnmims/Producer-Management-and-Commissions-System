import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from './api.js';
import { Field, Problem } from './ui.js';

interface DemoPerson {
  readonly email: string;
  readonly name: string;
  readonly tenant: string;
  readonly role: 'PRODUCER' | 'OPERATIONS';
  readonly roleLabel: string;
}

export const SignIn = ({ title }: { readonly title: string }) => {
  const client = useQueryClient();
  const { data } = useQuery({
    queryKey: ['/session/options'],
    queryFn: () => get<{ demo: DemoPerson[] }>('/session/options'),
  });
  const enter = useMutation({
    mutationFn: ({ path, body }: { path: string; body: object }) => post(path, body),
    onSuccess: () => client.resetQueries(),
  });
  const portal = title === 'Producer portal';
  const people = (data?.demo ?? []).filter((person) => portal || person.role === 'OPERATIONS');
  const carriers = [...new Set(people.map((person) => person.tenant))];
  return (
    <div className="door stack wide">
      <h1>{title}</h1>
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
        <Problem error={enter.error} />
        <button className="button main" disabled={enter.isPending}>
          Sign in
        </button>
      </form>
      {carriers.map((carrier) => (
        <section key={carrier} className="stack">
          <h2>Demo people at {carrier}</h2>
          <ul className="people">
            {people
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
                    <span className="quiet small">
                      {portal && person.role === 'OPERATIONS'
                        ? 'Operations, to configure and preview the portal'
                        : person.roleLabel}
                    </span>
                  </button>
                </li>
              ))}
          </ul>
        </section>
      ))}
    </div>
  );
};
