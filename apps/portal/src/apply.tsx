import {
  type PortalSettings,
  Field,
  LINE_NAMES,
  Page,
  Problem,
  Tag,
  api,
  get,
  readUpload,
  type OnboardingView,
} from '@pmc/ui';
import type { ProductLine } from '@pmc/domain';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type CSSProperties, useState } from 'react';
import { Link, useParams } from 'react-router';

interface Carrier {
  readonly tenant: { readonly name: string; readonly usesSampleData: boolean };
  readonly brand: PortalSettings['brand'];
  readonly intro: string;
  readonly support: PortalSettings['support'];
  readonly lines: ProductLine[];
}
interface Certificate {
  readonly result: Record<
    'carrier' | 'limit' | 'expiresOn',
    { value: string | null; quote: string }
  >;
  readonly confirm: string[];
  readonly warnings: string[];
}

const storeKey = (slug: string): string => `application-${slug}`;

interface Invited {
  readonly token: string;
  readonly name: string;
  readonly email: string;
}

/** The secret part of the link sits after the #, which browsers never send to a server. */
const useInvitation = (slug: string) => {
  const [token] = useState(
    () => new URLSearchParams(window.location.hash.slice(1)).get('invite') ?? '',
  );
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

const StartForm = ({
  slug,
  lines,
  invited,
  started,
}: {
  readonly slug: string;
  readonly lines: ProductLine[];
  readonly invited: Invited | null;
  readonly started: (token: string) => void;
}) => {
  const begin = useMutation({
    mutationFn: (body: object) =>
      api<{ token: string }>('POST', `/public/${slug}/applications`, body),
    onSuccess: ({ token }) => started(token),
  });
  return (
    <form
      className="stack narrow"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        begin.mutate({
          npn: form.get('npn'),
          name: form.get('name'),
          email: form.get('email'),
          states: String(form.get('states'))
            .toUpperCase()
            .split(/[\s,]+/)
            .filter(Boolean),
          lines: form.getAll('lines'),
          ...(invited ? { invitation: invited.token } : {}),
        });
      }}
    >
      <Field
        label="National Producer Number"
        hint="We use it to find your licenses, so you do not type them."
      >
        <input name="npn" inputMode="numeric" pattern="\d{5,10}" required />
      </Field>
      <Field label="Full name">
        <input
          name="name"
          autoComplete="name"
          required
          minLength={2}
          defaultValue={invited?.name}
        />
      </Field>
      <Field label="Email">
        <input
          name="email"
          type="email"
          autoComplete="email"
          required
          defaultValue={invited?.email}
        />
      </Field>
      <Field label="States you want to sell in" hint="Two-letter codes, such as TX, OH.">
        <input name="states" required />
      </Field>
      <fieldset className="stack tight" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend>
          <h3>What you want to sell</h3>
        </legend>
        {lines.map((line) => (
          <label key={line} className="check">
            <input type="checkbox" name="lines" value={line} />
            {LINE_NAMES[line]}
          </label>
        ))}
      </fieldset>
      <Problem error={begin.error} />
      <div>
        <button className="button main" disabled={begin.isPending}>
          Find my licenses
        </button>
      </div>
    </form>
  );
};

const StepForm = ({
  slug,
  token,
  step,
  view,
}: {
  readonly slug: string;
  readonly token: string;
  readonly step: OnboardingView['steps'][number];
  readonly view: OnboardingView;
}) => {
  const client = useQueryClient();
  const headers = { 'x-application-token': token };
  const [read, setRead] = useState<Certificate | null>(null);
  const answer = useMutation({
    mutationFn: (body: object) =>
      api<OnboardingView>('POST', `/public/${slug}/application`, body, headers),
    onSuccess: (next) => client.setQueryData(['application', token], next),
  });
  const upload = useMutation({
    mutationFn: async (file: File) =>
      api<Certificate>(
        'POST',
        `/public/${slug}/application/read-certificate`,
        await readUpload(file),
        headers,
      ),
    onSuccess: setRead,
  });
  const submit = (make: (form: FormData) => object, label: string, fields: React.ReactNode) => (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        answer.mutate(make(new FormData(event.currentTarget)));
      }}
    >
      {fields}
      <Problem error={answer.error} />
      <div>
        <button className="button main" disabled={answer.isPending}>
          {label}
        </button>
      </div>
    </form>
  );
  switch (step.key) {
    case 'consent':
      return submit(
        () => ({ step: 'consent', agreed: true }),
        'Give consent',
        <>
          <p>
            The carrier will ask a screening company for a report about you, including criminal and
            regulatory records. You can ask for a copy, and you can dispute anything that is wrong.
          </p>
          <label className="check">
            <input type="checkbox" required />I have read this and I agree to the background check.
          </label>
        </>,
      );
    case 'insurance': {
      const value = (key: keyof Certificate['result']): string => read?.result[key].value ?? '';
      const hint = (key: keyof Certificate['result']): string | undefined =>
        !read
          ? undefined
          : read.confirm.includes(key)
            ? 'Please check this one.'
            : `Read from: ${read.result[key].quote}`;
      return (
        <div className="stack">
          <Field
            label="Your certificate"
            hint="We read it and fill in the details for you to check."
          >
            <input
              type="file"
              accept=".txt,.pdf"
              onChange={(event) => {
                const [file] = event.target.files ?? [];
                if (file) upload.mutate(file);
              }}
            />
          </Field>
          <Problem error={upload.error} />
          {read?.warnings.map((warning) => (
            <p key={warning} className="note hold">
              {warning}
            </p>
          ))}
          <div key={JSON.stringify(read)}>
            {submit(
              (form) => ({
                step: 'insurance',
                carrier: form.get('carrier'),
                limit: Number(String(form.get('limit')).replace(/[$,\s]/g, '')),
                expiresOn: form.get('expiresOn'),
              }),
              'Save cover',
              <div className="form-grid">
                <Field label="Insurer" hint={hint('carrier')}>
                  <input name="carrier" required defaultValue={value('carrier')} />
                </Field>
                <Field label="Limit per claim" hint={hint('limit')}>
                  <input name="limit" inputMode="numeric" required defaultValue={value('limit')} />
                </Field>
                <Field label="Expires" hint={hint('expiresOn')}>
                  <input name="expiresOn" type="date" required defaultValue={value('expiresOn')} />
                </Field>
              </div>,
            )}
          </div>
        </div>
      );
    }
    case 'training':
      return submit(
        (form) => ({ step: 'training', ...Object.fromEntries(form) }),
        'Send for checking',
        <div className="form-grid">
          <Field label="Course">
            <input
              name="course"
              required
              defaultValue={step.detail.replace(/^Still to do: |\.$/g, '').split(', ')[0]}
            />
          </Field>
          <Field label="Provider">
            <input name="provider" required />
          </Field>
          <Field label="Completed">
            <input name="completedOn" type="date" required />
          </Field>
        </div>,
      );
    case 'signature':
      return submit(
        (form) => ({ step: 'signature', signedName: form.get('signedName') }),
        'Sign contract',
        <>
          <p>
            Sample producer contract: you may sell for the carrier in the states where you are
            cleared. Commission follows the carrier's published schedule. Commission on policies
            that end early may be taken back.
          </p>
          <Field label="Type your full name to sign">
            <input name="signedName" required minLength={3} placeholder={view.name} />
          </Field>
        </>,
      );
    default:
      if (step.input) {
        return submit(
          (form) => ({ step: 'question', key: step.key, answer: form.get('answer') }),
          'Save answer',
          <Field label={step.label}>
            {step.input === 'YES_NO' ? (
              <select name="answer" required defaultValue="">
                <option value="" disabled>
                  Choose
                </option>
                <option>Yes</option>
                <option>No</option>
              </select>
            ) : (
              <input name="answer" type={step.input === 'DATE' ? 'date' : 'text'} required />
            )}
          </Field>,
        );
      }
      return <p>Ask your state to update its records, or choose other states with the carrier.</p>;
  }
};

const Progress = ({ slug, token }: { readonly slug: string; readonly token: string }) => {
  const { data: view, error } = useQuery({
    queryKey: ['application', token],
    queryFn: () =>
      api<OnboardingView>('GET', `/public/${slug}/application`, undefined, {
        'x-application-token': token,
      }),
  });
  if (error) return <Problem error={error} />;
  if (!view) return <p className="quiet">Loading</p>;
  if (view.status === 'APPROVED') {
    return (
      <p className="note">
        <strong>You are approved, {view.name}.</strong> Your appointments are filed where your
        states need them. The carrier will send your sign-in.
      </p>
    );
  }
  if (view.status !== 'IN_PROGRESS')
    return <p className="note">Your application is with the carrier now. They will contact you.</p>;
  const current = view.steps.find((step) => step.state === 'TODO');
  return (
    <ol className="stack">
      {view.steps.map((step) => (
        <li key={step.key} className="note stack">
          <div className="row between">
            <h2>{step.label}</h2>
            <Tag
              tone={step.state === 'DONE' ? 'good' : step.state === 'WAITING' ? 'wait' : 'plain'}
            >
              {{ DONE: 'Done', WAITING: 'With the carrier', TODO: 'To do' }[step.state]}
            </Tag>
          </div>
          {step.help && step.state !== 'DONE' ? <p>{step.help}</p> : null}
          <p className="quiet">{step.detail}</p>
          {step === current ? <StepForm slug={slug} token={token} step={step} view={view} /> : null}
        </li>
      ))}
    </ol>
  );
};

/** ONB-1: an applicant needs no account. Their secret link stays in this browser tab. */
export const ApplyPage = () => {
  const { slug = '' } = useParams();
  const [token, setToken] = useState(() => {
    try {
      return sessionStorage.getItem(storeKey(slug));
    } catch {
      return null;
    }
  });
  const { data, error } = useQuery({
    queryKey: ['carrier', slug],
    queryFn: () => get<Carrier>(`/public/${slug}`),
  });
  const invitation = useInvitation(slug);
  const started = (value: string): void => {
    try {
      sessionStorage.setItem(storeKey(slug), value);
    } catch {
      // Private windows can refuse storage. The application still works until the tab closes.
    }
    setToken(value);
  };
  if (error)
    return (
      <main>
        <Problem error={error} />
      </main>
    );
  if (!data) return null;
  return (
    <div style={{ '--accent': data.brand.color } as CSSProperties}>
      {data.tenant.usesSampleData ? (
        <p className="sample">Demo with fictional data. Do not enter real details.</p>
      ) : null}
      <main className="narrow">
        <Page
          title={`Sell for ${data.brand.displayName}`}
          lead={token ? 'Finish the steps that are yours. We do the rest.' : data.intro}
        >
          {token ? (
            <Progress slug={slug} token={token} />
          ) : (
            <>
              <Problem error={invitation.error} />
              {invitation.isFetching ? null : (
                <StartForm
                  slug={slug}
                  lines={data.lines}
                  invited={invitation.data ?? null}
                  started={started}
                />
              )}
            </>
          )}
          {data.support.email || data.support.phone ? (
            <p className="quiet">
              Need help? {[data.support.email, data.support.phone].filter(Boolean).join(' or ')}
            </p>
          ) : null}
          <p>
            <Link to="/" reloadDocument>
              Already a producer? Sign in
            </Link>
          </p>
        </Page>
      </main>
    </div>
  );
};
