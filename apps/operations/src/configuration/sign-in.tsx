import {
  CheckedForm,
  Field,
  Load,
  Page,
  Problem,
  Section,
  Tag,
  api,
  showDate,
  useAct,
  useSession,
  useToast,
} from '@pmc/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';

interface Settings {
  readonly label: string;
  readonly issuer: string;
  readonly clientId: string;
  readonly isOn: boolean;
  readonly requiredForOperations: boolean;
  readonly testedAt: string | null;
  readonly testedBy: string;
}

const Connection = ({ settings }: { readonly settings: Settings | null }) => {
  const client = useQueryClient();
  const toast = useToast();
  const save = useMutation({
    mutationFn: (form: FormData) =>
      api('PUT', '/single-sign-on', {
        ...Object.fromEntries(form),
        requiredForOperations: form.get('requiredForOperations') !== null,
      }),
    onSuccess: async () => {
      toast('Saved');
      await client.invalidateQueries();
    },
  });
  return (
    <Section
      title="1. Connect it"
      icon="gear"
      about="Your IT team has these. Microsoft Entra ID, Okta, Ping and Google all work, by OpenID Connect."
    >
      <CheckedForm submit={(form) => save.mutate(form)}>
        <p>
          Give them this return address:{' '}
          <code>{`${window.location.origin}/api/session/sso/callback`}</code>
        </p>
        <Field label="What people call it" name="label" hint="On the button: Sign in with your …">
          <input
            name="label"
            required
            minLength={2}
            defaultValue={settings?.label ?? 'work account'}
          />
        </Field>
        <Field
          label="Address of the identity provider"
          name="issuer"
          hint="Also called the issuer."
        >
          <input name="issuer" type="url" required defaultValue={settings?.issuer} />
        </Field>
        <div className="form-grid">
          <Field label="Client ID" name="clientId">
            <input name="clientId" required autoComplete="off" defaultValue={settings?.clientId} />
          </Field>
          <Field
            label="Client secret"
            name="clientSecret"
            hint={
              settings ? 'Empty keeps the one that is saved.' : 'Kept sealed. Never shown again.'
            }
          >
            <input
              name="clientSecret"
              type="password"
              autoComplete="new-password"
              required={!settings}
            />
          </Field>
        </div>
        <label className="check">
          <input
            type="checkbox"
            name="requiredForOperations"
            defaultChecked={settings?.requiredForOperations ?? true}
          />
          <span>Operations people must use it. Producers can still use a password.</span>
        </label>
        <Problem error={save.error} />
        <div>
          <button className="button main" disabled={save.isPending}>
            Save
          </button>
        </div>
      </CheckedForm>
    </Section>
  );
};

/** UX-12: the carrier connects its own identity provider, tests it, and then switches it on. */
export const SignInSettingsPage = () => {
  const { seesSensitive } = useSession();
  const act = useAct();
  return (
    <Page title="Sign-in" lead="Let your people sign in with their work account.">
      {seesSensitive ? null : (
        <p className="note">Someone with access to sensitive records can change this.</p>
      )}
      <Load<{ settings: Settings | null }> path="/single-sign-on">
        {({ settings }) => (
          <>
            <Connection key={settings?.issuer} settings={settings} />
            <Section title="2. Test it with your own account" icon="tasks">
              <div className="row between">
                <span>
                  {settings?.testedAt
                    ? `Worked for ${settings.testedBy} on ${showDate(settings.testedAt)}.`
                    : 'Not tested since the last change.'}
                </span>
                {settings ? (
                  <a className="button" href="/api/session/sso/test">
                    Test it now
                  </a>
                ) : null}
              </div>
            </Section>
            <Section title="3. Switch it on" icon="shield">
              <div className="row between">
                <span className="row">
                  <Tag tone={settings?.isOn ? 'good' : 'plain'}>
                    {settings?.isOn ? 'On' : 'Off'}
                  </Tag>
                  {settings?.isOn
                    ? 'The button is on the sign-in page.'
                    : 'Nobody sees it until you switch it on.'}
                </span>
                <button
                  type="button"
                  className={settings?.isOn ? 'button' : 'button main'}
                  disabled={!settings?.testedAt || !seesSensitive || act.isPending}
                  onClick={() =>
                    act.mutate({
                      method: 'PUT',
                      path: '/single-sign-on/on',
                      body: { on: !settings?.isOn },
                      said: settings?.isOn ? 'Switched off' : 'Switched on',
                    })
                  }
                >
                  {settings?.isOn ? 'Switch off' : 'Switch on'}
                </button>
              </div>
              <Problem error={act.error} />
            </Section>
          </>
        )}
      </Load>
    </Page>
  );
};
