import { CheckedForm, Field, Problem, Tag, api, showDate } from '@pmc/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Application } from './types.js';

const SignInForm = ({
  slug,
  token,
  view,
}: {
  readonly slug: string;
  readonly token: string;
  readonly view: Application;
}) => {
  const client = useQueryClient();
  const make = useMutation({
    mutationFn: (password: string) =>
      api<{ email: string }>(
        'POST',
        `/public/${slug}/application/sign-in`,
        { password },
        { 'x-application-token': token },
      ),
    onSuccess: () => client.invalidateQueries({ queryKey: ['application', token] }),
  });
  if (view.hasSignIn)
    return (
      <div className="stack">
        <p>Your sign-in is ready. Use {view.contact.email} and the password you chose.</p>
        <a className="button main" href="/portal/">
          Sign in to the portal
        </a>
      </div>
    );
  return (
    <CheckedForm submit={(form) => make.mutate(String(form.get('password')))}>
      <h2>Make your sign-in</h2>
      <p>You will sign in with {view.contact.email}.</p>
      <Field
        label="Password"
        name="password"
        hint="At least 12 characters. A short sentence works well."
      >
        <input
          name="password"
          type="password"
          autoComplete="new-password"
          required
          minLength={12}
          title="Use at least 12 characters."
        />
      </Field>
      <Problem error={make.error} />
      <button className="button main" disabled={make.isPending}>
        Make my sign-in
      </button>
    </CheckedForm>
  );
};

/** UX-02: where the application is, who has it, and when to expect news. */
export const Status = (props: {
  readonly slug: string;
  readonly token: string;
  readonly view: Application;
}) => {
  const { view } = props;
  if (view.status === 'APPROVED')
    return (
      <div className="stack">
        <h1>You are approved</h1>
        <ul className="stack tight">
          {view.outcome.map((item) => (
            <li key={item.state}>
              <strong>{item.state}:</strong> {item.text}
            </li>
          ))}
        </ul>
        <SignInForm {...props} />
      </div>
    );
  if (view.status === 'DECLINED')
    return (
      <div className="stack">
        <h1>Your application is closed</h1>
        <p>We emailed you the reason. You can contact us with any question.</p>
      </div>
    );
  const waiting = view.steps.filter((step) => step.state === 'WAITING');
  return (
    <div className="stack">
      <h1>We have your application</h1>
      <p>
        {view.expectBy
          ? `Expect an answer by ${showDate(view.expectBy)}. We email you only if we need something, or when we decide.`
          : 'We email you only if we need something, or when we decide.'}
      </p>
      <ol className="stack tight journey">
        {view.stages.map((stage) => (
          <li key={stage.key} className="row between" data-state={stage.state}>
            <span>{stage.label}</span>
            {stage.at ? (
              <Tag tone="good">{showDate(stage.at)}</Tag>
            ) : stage.state === 'CURRENT' ? (
              <Tag tone="wait">With us now</Tag>
            ) : (
              <span className="quiet small">Not yet</span>
            )}
          </li>
        ))}
      </ol>
      {waiting.length > 0 ? (
        <p className="quiet">We are checking: {waiting.map((step) => step.label).join(', ')}.</p>
      ) : null}
      <p className="quiet small">You can close this page. Nothing else is needed from you now.</p>
    </div>
  );
};
