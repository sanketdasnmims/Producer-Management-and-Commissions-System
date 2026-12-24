import { CheckedForm, Field, Problem, api, post } from '@pmc/ui';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import type { Carrier } from './types.js';

export interface Invited {
  readonly token: string;
  readonly name: string;
  readonly email: string;
}

const NPN = {
  inputMode: 'numeric',
  pattern: '\\d{5,10}',
  title: 'An NPN has 5 to 10 digits.',
} as const;
const EMAIL = {
  type: 'email',
  autoComplete: 'email',
  title: 'Enter a full email address.',
} as const;

/** Sends a new link to the address on the application, so it can go on on any device. */
const Resume = ({ slug, back }: { readonly slug: string; readonly back: () => void }) => {
  const send = useMutation({
    mutationFn: (body: object) => post<{ demoPath: string | null }>(`/public/${slug}/resume`, body),
  });
  return (
    <div className="stack">
      <h1>Carry on with your application</h1>
      {send.data ? (
        <>
          <p>If we have an application with those details, we have emailed you a link to it.</p>
          {send.data.demoPath ? (
            <p className="note">
              This demo sends no email.{' '}
              <a
                href={send.data.demoPath}
                onClick={() => window.setTimeout(() => window.location.reload())}
              >
                Open your application
              </a>
            </p>
          ) : null}
        </>
      ) : (
        <CheckedForm submit={(form) => send.mutate(Object.fromEntries(form))}>
          <Field label="National Producer Number" name="npn">
            <input name="npn" required {...NPN} />
          </Field>
          <Field label="Email you applied with" name="email">
            <input name="email" required {...EMAIL} />
          </Field>
          <Problem error={send.error} />
          <button className="button main" disabled={send.isPending}>
            Email me the link
          </button>
        </CheckedForm>
      )}
      <button type="button" className="button text" onClick={back}>
        Start a new application
      </button>
    </div>
  );
};

/** The first page: what to have ready, how long it takes, and one number to begin with. */
export const Start = ({
  slug,
  carrier,
  invited,
  started,
}: {
  readonly slug: string;
  readonly carrier: Carrier;
  readonly invited: Invited | null;
  readonly started: (token: string) => void;
}) => {
  const [kind, setKind] = useState<'PERSON' | 'BUSINESS'>('PERSON');
  const [resuming, setResuming] = useState(false);
  const begin = useMutation({
    mutationFn: (body: object) =>
      api<{ token: string }>('POST', `/public/${slug}/applications`, body),
    onSuccess: ({ token }) => started(token),
  });
  if (resuming) return <Resume slug={slug} back={() => setResuming(false)} />;
  const business = kind === 'BUSINESS';
  return (
    <div className="stack">
      <h1>Sell for {carrier.brand.displayName}</h1>
      <p>{carrier.intro}</p>
      <div className="note stack tight">
        <h2>Have these ready. It takes about 10 minutes.</h2>
        <ul className="bullets">
          <li>Your E&O certificate, as a file or a photo</li>
          <li>Your signed W-9</li>
          <li>Your bank details, or add them later</li>
        </ul>
      </div>
      <CheckedForm
        submit={(form) =>
          begin.mutate({
            npn: form.get('npn'),
            email: form.get('email'),
            kind,
            ...(business
              ? { principal: { name: form.get('principalName'), npn: form.get('principalNpn') } }
              : {}),
            ...(invited ? { invitation: invited.token } : {}),
          })
        }
      >
        <fieldset className="choices">
          <legend>Who is applying?</legend>
          {(
            [
              ['PERSON', 'Myself'],
              ['BUSINESS', 'An agency'],
            ] as const
          ).map(([value, label]) => (
            <label key={value}>
              <input
                type="radio"
                name="kind"
                checked={kind === value}
                onChange={() => setKind(value)}
              />
              {label}
            </label>
          ))}
        </fieldset>
        <Field
          label={business ? 'Agency’s National Producer Number' : 'National Producer Number'}
          name="npn"
          hint="We use it to find your details and licenses, so you do not type them."
        >
          <input name="npn" required {...NPN} />
        </Field>
        {business ? (
          <div className="form-grid">
            <Field label="Principal’s full name" name="principalName">
              <input name="principalName" required minLength={2} title="Enter the full name." />
            </Field>
            <Field label="Principal’s NPN" name="principalNpn">
              <input name="principalNpn" required {...NPN} />
            </Field>
          </div>
        ) : null}
        <Field
          label="Email"
          name="email"
          hint="We send a link here, so you can stop and come back."
        >
          <input name="email" required defaultValue={invited?.email} {...EMAIL} />
        </Field>
        <Problem error={begin.error} />
        <button className="button main" disabled={begin.isPending}>
          {begin.isPending ? 'Looking you up' : 'Find my details'}
        </button>
      </CheckedForm>
      <button type="button" className="button text" onClick={() => setResuming(true)}>
        I already started
      </button>
    </div>
  );
};
