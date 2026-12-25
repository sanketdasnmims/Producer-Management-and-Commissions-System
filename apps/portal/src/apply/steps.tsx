import {
  CheckReader,
  CheckedForm,
  type DocumentReading,
  Field,
  FieldProblem,
  LINE_NAMES,
  MailingAddress,
  Problem,
  api,
  readUpload,
  showDate,
} from '@pmc/ui';
import { type ProductLine, isSignedAs } from '@pmc/domain';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Fragment,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { type Application, type Carrier, LINES_FOR, type Step } from './types.js';

export interface StepProps {
  readonly slug: string;
  readonly token: string;
  readonly carrier: Carrier;
  readonly view: Application;
  readonly step: Step;
  /** The answer is saved. Go to the next page. */
  readonly next: () => void;
  /** Goes back to the first page, to begin with another number. */
  readonly restart: () => void;
}

const useApplication = ({ slug, token, next }: Pick<StepProps, 'slug' | 'token' | 'next'>) => {
  const client = useQueryClient();
  const headers = { 'x-application-token': token };
  const keep = (view: Application): void => {
    client.setQueryData(['application', token], view);
  };
  const answer = useMutation({
    mutationFn: (body: object) =>
      api<Application>('POST', `/public/${slug}/application`, body, headers),
    onSuccess: (view) => {
      keep(view);
      next();
    },
  });
  const upload = useMutation({
    mutationFn: async ({ file, kind }: { readonly file: File; readonly kind: string }) =>
      api<Application>(
        'POST',
        `/public/${slug}/application/documents`,
        { ...(await readUpload(file)), kind },
        headers,
      ),
    onSuccess: keep,
  });
  return { answer, upload, headers, refresh: () => client.invalidateQueries() };
};

const Save = ({
  busy,
  error,
  label = 'Save and continue',
}: {
  readonly busy: boolean;
  readonly error: unknown;
  readonly label?: string | undefined;
}) => (
  <>
    <Problem error={error} />
    <button className="button main" disabled={busy}>
      {label}
    </button>
  </>
);

const FILES = 'image/jpeg,image/png,.pdf,.txt';
const text = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
};
const chosen = (form: FormData, name: string): File | null => {
  const file = form.get(name);
  return file instanceof File && file.size > 0 ? file : null;
};

const Licenses = (props: StepProps) => {
  const { view, carrier } = props;
  const { answer } = useApplication(props);
  const [more, setMore] = useState('');
  const wrong = useMutation({
    mutationFn: () =>
      api(
        'POST',
        `/public/${props.slug}/application/wrong-number`,
        {},
        {
          'x-application-token': props.token,
        },
      ),
    onSuccess: props.restart,
  });
  const client = useQueryClient();
  const again = useMutation({
    mutationFn: () =>
      api<Application>(
        'POST',
        `/public/${props.slug}/application/look-again`,
        {},
        { 'x-application-token': props.token },
      ),
    onSuccess: (found) => client.setQueryData(['application', props.token], found),
  });
  const states = [...new Set([...view.licenses.map((item) => item.state), ...view.states])].sort();
  const covered = new Set(view.licenses.flatMap((item) => LINES_FOR[item.authority] ?? []));
  const lines = carrier.lines.filter((line) => covered.has(line) || view.lines.includes(line));
  if (view.licenses.length === 0)
    return (
      <div className="stack">
        <p className="note hold">
          We found no active license for NPN {view.npn}. The number may have a typing mistake, your
          license may be too new to show yet, or it may have ended.
        </p>
        <p>
          Check the number first. If it is right, look again in a day or two. You can fill in the
          rest now and sign once we find your license. Your answers are saved.
        </p>
        {again.data ? (
          <p role="status" className="note">
            We looked again just now and still found no active license.
          </p>
        ) : null}
        <Problem error={again.error} />
        <button
          type="button"
          className="button main"
          disabled={again.isPending}
          onClick={() => again.mutate()}
        >
          {again.isPending ? 'Looking' : 'Look again'}
        </button>
        <button
          type="button"
          className="button"
          disabled={wrong.isPending}
          onClick={() => wrong.mutate()}
        >
          Start with another number
        </button>
        <button type="button" className="button" onClick={props.next}>
          Fill in the rest first
        </button>
      </div>
    );
  return (
    <CheckedForm
      submit={(form) =>
        answer.mutate({
          step: 'request',
          states: [
            ...new Set([
              ...form.getAll('states').map(String),
              ...more
                .toUpperCase()
                .split(/[\s,]+/)
                .filter(Boolean),
            ]),
          ],
          lines: form.getAll('lines'),
        })
      }
    >
      <fieldset className="choices">
        <legend>Where do you want to sell?</legend>
        {states.map((state) => {
          const until = view.licenses.find((item) => item.state === state)?.expiresOn;
          return (
            <label key={state}>
              <input
                type="checkbox"
                name="states"
                value={state}
                defaultChecked={
                  view.states.length > 0 ? view.states.includes(state) : states.length === 1
                }
              />
              {state}
              <span className="quiet small">
                {until ? `licensed until ${showDate(until)}` : 'no license found'}
              </span>
            </label>
          );
        })}
      </fieldset>
      <fieldset className="choices">
        <legend>What do you want to sell?</legend>
        {(lines.length > 0 ? lines : carrier.lines).map((line: ProductLine) => (
          <label key={line}>
            <input
              type="checkbox"
              name="lines"
              value={line}
              defaultChecked={view.lines.includes(line) || lines.length === 1}
            />
            {LINE_NAMES[line]}
          </label>
        ))}
      </fieldset>
      <details>
        <summary>A state is missing</summary>
        <Field
          label="Other states"
          hint="Two letters each, such as TX, OH. You need a license there first."
        >
          <input value={more} onChange={(event) => setMore(event.target.value)} />
        </Field>
      </details>
      <Save busy={answer.isPending} error={answer.error} />
    </CheckedForm>
  );
};

/** FIX-05: an agency's tax ID fills in its registered name and address, which can then be changed. */
const TaxId = (props: StepProps & { readonly found: (source: string) => void }) => {
  const { slug, view } = props;
  const { headers } = useApplication(props);
  const box = useRef<HTMLInputElement>(null);
  const look = useMutation({
    mutationFn: (taxId: string) =>
      api<{ found: Readonly<Record<string, string>> | null; down: boolean; source: string }>(
        'POST',
        `/public/${slug}/application/tax-id`,
        { taxId },
        headers,
      ),
    onSuccess: ({ found, source }) => {
      if (found) props.found(source);
      for (const [name, value] of Object.entries(found ?? {})) {
        const input = box.current?.form?.elements.namedItem(name);
        if (input instanceof HTMLInputElement) input.value = value;
      }
    },
  });
  return (
    <>
      <div className="with-button">
        <Field
          label="Federal tax ID (EIN)"
          name="taxId"
          hint={
            view.taxIdEnding
              ? `We have the one ending ${view.taxIdEnding}. Type it again only to change it.`
              : 'We use it to find the agency’s registered name and address.'
          }
        >
          <input
            ref={box}
            name="taxId"
            inputMode="numeric"
            autoComplete="off"
            pattern="\d{2}-?\d{7}"
            title="A federal tax ID has 9 digits."
            required={!view.taxIdEnding}
          />
        </Field>
        <button
          type="button"
          className="button"
          disabled={look.isPending}
          onClick={() => {
            if (box.current?.reportValidity()) look.mutate(box.current.value);
          }}
        >
          Fill in from this
        </button>
      </div>
      {look.data ? (
        <p className="note" role="status">
          {look.data.found
            ? `Name and address filled in from ${look.data.source}. Check them.`
            : look.data.down
              ? 'The business registry is not answering. Type the details yourself, and a person checks them.'
              : 'We did not find that number. Type the details yourself.'}
        </p>
      ) : null}
      <Problem error={look.error} />
    </>
  );
};

const REGISTERED = new Set(['addressLine', 'city', 'homeState', 'postalCode']);

const PersonalDetails = (props: StepProps) => {
  const { view } = props;
  const { answer } = useApplication(props);
  // Set once the tax ID filled in the name and address, so each says where it came from.
  const [registry, setRegistry] = useState('');
  const confirmed = view.steps.find((step) => step.key === 'details')?.state === 'DONE';
  const now = (key: string): string => view.contact[key] || view.found[key] || '';
  const source = (key: string): string | undefined =>
    registry && REGISTERED.has(key)
      ? `From ${registry}`
      : !confirmed && !view.contact[key] && view.found[key]
        ? 'From your license record'
        : undefined;
  const ask = (
    label: string,
    name: string,
    input: Readonly<Record<string, string | number | boolean>> = {},
  ) => (
    <Field label={label} name={name} hint={source(name)}>
      <input name={name} required defaultValue={now(name)} {...input} />
    </Field>
  );
  return (
    <CheckedForm
      submit={(form) =>
        answer.mutate({
          step: 'details',
          name: text(form, 'name'),
          email: text(form, 'email'),
          phone: text(form, 'phone'),
          addressLine: text(form, 'addressLine'),
          city: text(form, 'city'),
          homeState: text(form, 'homeState').toUpperCase(),
          postalCode: text(form, 'postalCode'),
          contactBy: text(form, 'contactBy'),
          mailingAddress: form.get('sameAddress') ? '' : text(form, 'mailingAddress'),
          ...(view.kind === 'BUSINESS' ? { taxId: text(form, 'taxId') } : {}),
        })
      }
    >
      {view.kind === 'BUSINESS' ? <TaxId {...props} found={setRegistry} /> : null}
      <Field
        label={view.kind === 'BUSINESS' ? 'Agency’s legal name' : 'Full legal name'}
        name="name"
        hint={
          registry
            ? `From ${registry}`
            : !confirmed && view.found.name
              ? 'From your license record'
              : undefined
        }
      >
        <input name="name" required minLength={2} defaultValue={view.name} autoComplete="name" />
      </Field>
      <div className="form-grid">
        {ask('Email', 'email', {
          type: 'email',
          autoComplete: 'email',
          title: 'Enter a full email address.',
        })}
        {ask('Phone', 'phone', {
          type: 'tel',
          autoComplete: 'tel',
          minLength: 7,
          title: 'Enter a full phone number.',
        })}
      </div>
      {ask('Street address', 'addressLine', { autoComplete: 'address-line1' })}
      <div className="form-grid">
        {ask('City', 'city', { autoComplete: 'address-level2' })}
        {ask('State', 'homeState', {
          pattern: '[A-Za-z]{2}',
          maxLength: 2,
          title: 'Use two letters, such as OH.',
        })}
        {ask('ZIP code', 'postalCode', {
          minLength: 5,
          autoComplete: 'postal-code',
          title: 'Use at least 5 digits.',
        })}
      </div>
      <MailingAddress now={view.contact.mailingAddress} />
      <Field label="Best way to reach you">
        <select name="contactBy" defaultValue={now('contactBy') || 'EMAIL'}>
          <option value="EMAIL">Email</option>
          <option value="TEXT">Text message</option>
          <option value="MAIL">Post</option>
        </select>
      </Field>
      <Save busy={answer.isPending} error={answer.error} />
    </CheckedForm>
  );
};

const Question = ({
  question,
  saved,
  states,
}: {
  readonly question: Application['questions'][number];
  readonly saved: Application['disclosures'][number] | undefined;
  readonly states: readonly string[];
}) => {
  const [yes, setYes] = useState<boolean | null>(saved?.answer ?? null);
  const { key } = question;
  return (
    <fieldset className="choices question">
      <legend>{question.text}</legend>
      {(
        [
          [true, 'Yes'],
          [false, 'No'],
        ] as const
      ).map(([value, label]) => (
        <label key={label}>
          <input
            type="radio"
            name={key}
            value={label}
            required
            checked={yes === value}
            title="Choose yes or no."
            onChange={() => setYes(value)}
          />
          {label}
        </label>
      ))}
      <FieldProblem name={key} />
      {yes ? (
        <div className="stack follow-up">
          {question.followUp ? (
            <div className="form-grid">
              <Field label="When was it?" name={`${key}.on`}>
                <input type="date" name={`${key}.on`} required defaultValue={saved?.details.on} />
              </Field>
              <Field label="In which state?" name={`${key}.state`}>
                <input
                  name={`${key}.state`}
                  required
                  pattern="[A-Za-z]{2}"
                  maxLength={2}
                  title="Use two letters, such as OH."
                  defaultValue={saved?.details.state}
                  list="known-states"
                />
              </Field>
              <Field label="How did it end?" name={`${key}.outcome`}>
                <input
                  name={`${key}.outcome`}
                  required
                  maxLength={200}
                  placeholder="Paid, dismissed, still open"
                  defaultValue={saved?.details.outcome}
                />
              </Field>
            </div>
          ) : null}
          <Field
            label="What happened?"
            name={`${key}.why`}
            hint="A person reads this. A yes does not end your application."
          >
            <textarea
              name={`${key}.why`}
              rows={3}
              required
              minLength={10}
              title="A sentence or two is enough."
              defaultValue={saved?.explanation}
            />
          </Field>
          <Field label="Papers that help, such as a court letter" hint="You can leave this empty.">
            <input type="file" name={`${key}.file`} accept={FILES} />
          </Field>
        </div>
      ) : null}
      <datalist id="known-states">
        {states.map((state) => (
          <option key={state}>{state}</option>
        ))}
      </datalist>
    </fieldset>
  );
};

const Background = (props: StepProps) => {
  const { view } = props;
  const { answer, upload } = useApplication(props);
  return (
    <CheckedForm
      submit={(form) => {
        const files = view.questions.flatMap(({ key }) => chosen(form, `${key}.file`) ?? []);
        void (async () => {
          for (const file of files) await upload.mutateAsync({ file, kind: 'BACKGROUND' });
          answer.mutate({
            step: 'background',
            answers: view.questions.map(({ key, followUp }) => {
              const yes = text(form, key) === 'Yes';
              return {
                key,
                yes,
                explanation: yes ? text(form, `${key}.why`) : '',
                ...(yes && followUp
                  ? {
                      details: {
                        on: text(form, `${key}.on`),
                        state: text(form, `${key}.state`).toUpperCase(),
                        outcome: text(form, `${key}.outcome`),
                      },
                    }
                  : {}),
              };
            }),
          });
        })().catch(() => undefined);
      }}
    >
      {view.questions.map((question) => (
        <Question
          key={question.key}
          question={question}
          saved={view.disclosures.find((item) => item.key === question.key)}
          states={view.licenses.map((item) => item.state)}
        />
      ))}
      <Save busy={answer.isPending || upload.isPending} error={upload.error ?? answer.error} />
    </CheckedForm>
  );
};

const Consent = (props: StepProps) => {
  const { answer } = useApplication(props);
  return (
    <CheckedForm submit={() => answer.mutate({ step: 'consent', agreed: true })}>
      <p>
        We will ask a screening company for a report about you, including criminal and regulatory
        records. You can ask for a copy, and you can dispute anything that is wrong.
      </p>
      <div>
        <label className="check">
          <input type="checkbox" name="agreed" required />
          <span>I agree to the background check.</span>
        </label>
        <FieldProblem name="agreed" />
      </div>
      <Save busy={answer.isPending} error={answer.error} />
    </CheckedForm>
  );
};

/** What somebody typed before choosing a file, so a file that cannot be read never clears it. */
const useTyped = () => {
  const typed = useRef<Record<string, string>>({});
  return {
    typed,
    onInput: ({ target }: FormEvent) => {
      if (target instanceof HTMLInputElement || target instanceof HTMLSelectElement)
        if (target.name && target.type !== 'file') typed.current[target.name] = target.value;
    },
  };
};

/** Reads a file as soon as it is chosen. It is kept with the application either way. */
const useReader = (
  { slug, token }: Pick<StepProps, 'slug' | 'token'>,
  kind: 'INSURANCE' | 'W9' | 'TRAINING' | 'VOIDED_CHECK',
) =>
  useMutation({
    mutationFn: async (file: File | Awaited<ReturnType<typeof readUpload>>) =>
      api<DocumentReading>(
        'POST',
        `/public/${slug}/application/read-certificate`,
        { ...(file instanceof File ? await readUpload(file) : file), kind },
        { 'x-application-token': token },
      ),
  });

const hintFor = (reading: DocumentReading | undefined, name: string): string | undefined =>
  !reading?.read
    ? undefined
    : reading.confirm.includes(name)
      ? 'Please check this one.'
      : `Read from: ${reading.result[name]?.quote ?? ''}`;

const Cover = (props: StepProps) => {
  const { view } = props;
  const { answer } = useApplication(props);
  const read = useReader(props, 'INSURANCE');
  const reading = read.data;
  const { typed, onInput } = useTyped();
  const value = (key: 'carrier' | 'limit' | 'expiresOn'): string =>
    reading?.result[key]?.value ?? typed.current[key] ?? (reading ? '' : (view.cover?.[key] ?? ''));
  const hint = (key: string): string | undefined => hintFor(reading, key);
  return (
    <div className="stack" onInput={onInput}>
      <Field
        label="Your certificate"
        hint="A PDF or a photo. We read what we can for you to check."
      >
        <input
          type="file"
          accept={FILES}
          onChange={(event) => {
            const [file] = event.target.files ?? [];
            if (file) read.mutate(file);
          }}
        />
      </Field>
      {read.isPending ? <p role="status">Reading your certificate</p> : null}
      <Problem error={read.error} />
      {reading && !reading.read ? (
        <p className="note">
          Your file is saved. We could not read it automatically, so type the details below. A
          person compares them.
        </p>
      ) : null}
      {reading?.warnings.map((warning) => (
        <p key={warning} className="note hold">
          {warning}
        </p>
      ))}
      <CheckedForm
        key={JSON.stringify(reading ?? null)}
        submit={(form) =>
          answer.mutate({
            step: 'insurance',
            carrier: text(form, 'carrier'),
            limit: Number(text(form, 'limit').replace(/[$,\s]/g, '')),
            expiresOn: text(form, 'expiresOn'),
          })
        }
      >
        <Field label="Insurer" name="carrier" hint={hint('carrier')}>
          <input name="carrier" required defaultValue={value('carrier')} />
        </Field>
        <div className="form-grid">
          <Field label="Limit per claim" name="limit" hint={hint('limit')}>
            <input
              name="limit"
              inputMode="numeric"
              required
              pattern="[$]?[\d,]+(\.\d+)?"
              title="Use a dollar amount, such as 1,000,000."
              defaultValue={value('limit').replace(/\.00$/, '')}
            />
          </Field>
          <Field label="Ends on" name="expiresOn" hint={hint('expiresOn')}>
            <input name="expiresOn" type="date" required defaultValue={value('expiresOn')} />
          </Field>
        </div>
        {reading ? null : (
          <p className="quiet small">Without a certificate, a person has to check your cover.</p>
        )}
        <Save busy={answer.isPending} error={answer.error} />
      </CheckedForm>
    </div>
  );
};

const TaxForm = (props: StepProps) => {
  const { step, next, view } = props;
  const client = useQueryClient();
  const read = useReader(props, 'W9');
  const done = step.state === 'DONE';
  const reading = read.data;
  const named = [reading?.result.name?.value, reading?.result.businessName?.value].filter(Boolean);
  return (
    <CheckedForm
      submit={() => {
        void client.invalidateQueries({ queryKey: ['application'] }).then(next);
      }}
    >
      <p>
        Sign and date the IRS form W-9, then add it here. Your tax number stays inside the file. We
        never show it on a page.
      </p>
      <Field
        label={done ? 'Replace the W-9 you added' : 'Signed W-9'}
        name="file"
        hint="A PDF or a photo."
      >
        <input
          type="file"
          name="file"
          accept={FILES}
          required={!done && !reading}
          title="Choose a file."
          onChange={(event) => {
            const [file] = event.target.files ?? [];
            if (file) read.mutate(file);
          }}
        />
      </Field>
      {read.isPending ? <p role="status">Reading your W-9</p> : null}
      {reading ? (
        <div role="status" className={reading.doubts?.length ? 'note hold' : 'note'}>
          {reading.read ? (
            <>
              <p>
                We read the name {named.join(', ') || '(not found)'} and a tax number{' '}
                {reading.result.taxId?.value ?? '(not found)'}. If this is wrong, choose another
                file.
              </p>
              {reading.doubts?.length ? (
                <p>This does not match {view.name}. A person checks it.</p>
              ) : null}
            </>
          ) : (
            <p>Your file is saved. We could not read it, so a person will.</p>
          )}
        </div>
      ) : null}
      <Save
        busy={read.isPending}
        error={read.error}
        label={done || reading ? 'Continue' : undefined}
      />
    </CheckedForm>
  );
};

const Training = (props: StepProps) => {
  const { step, view } = props;
  const { answer } = useApplication(props);
  const read = useReader(props, 'TRAINING');
  const reading = read.data;
  const { typed, onInput } = useTyped();
  const done = (
    <ul className="rows">
      {view.training.map((item) => (
        <li key={`${item.course}${item.completedOn}`}>
          <div className="grow">
            <strong>{item.course}</strong>
            <p className="quiet small">
              {item.provider}, finished {showDate(item.completedOn)}.{' '}
              {item.verified
                ? item.source
                  ? `Confirmed by ${item.source}.`
                  : 'Checked.'
                : 'We are checking this.'}
            </p>
          </div>
        </li>
      ))}
    </ul>
  );
  if (step.state !== 'TODO')
    return (
      <div className="stack">
        {done}
        <button type="button" className="button main" onClick={props.next}>
          Continue
        </button>
      </div>
    );
  const courses = step.detail.startsWith('Still to do: ')
    ? step.detail.replace(/^Still to do: |\.$/g, '').split(', ')
    : view.training.map((item) => item.course);
  return (
    <div onInput={onInput}>
      <CheckedForm
        submit={(form) =>
          answer.mutate({
            step: 'training',
            course: text(form, 'course'),
            provider: text(form, 'provider'),
            completedOn: text(form, 'completedOn'),
          })
        }
      >
        {view.training.length > 0 ? done : null}
        <p>{step.detail} We check it with the provider before it counts.</p>
        <Field label="Certificate" name="file" hint="A PDF or a photo. We read what we can.">
          <input
            type="file"
            name="file"
            accept={FILES}
            required
            title="Choose a file."
            onChange={(event) => {
              const [file] = event.target.files ?? [];
              if (file) read.mutate(file);
            }}
          />
        </Field>
        {read.isPending ? <p role="status">Reading your certificate</p> : null}
        {reading ? (
          <p role="status" className={reading.doubts?.length ? 'note hold' : 'note'}>
            {reading.doubts?.length
              ? reading.doubts.join(' ')
              : reading.read
                ? 'Check what we read below.'
                : 'Your file is saved. We could not read it, so type the details.'}
          </p>
        ) : null}
        <Fragment key={JSON.stringify(reading ?? null)}>
          <Field label="Course" hint={hintFor(reading, 'course')}>
            <select
              name="course"
              defaultValue={
                courses.find(
                  (course) => course.toLowerCase() === reading?.result.course?.value?.toLowerCase(),
                ) ?? typed.current.course
              }
            >
              {courses.map((course) => (
                <option key={course}>{course}</option>
              ))}
            </select>
          </Field>
          <div className="form-grid">
            <Field label="Provider" name="provider" hint={hintFor(reading, 'provider')}>
              <input
                name="provider"
                required
                minLength={2}
                defaultValue={reading?.result.provider?.value ?? typed.current.provider ?? ''}
              />
            </Field>
            <Field label="Completed on" name="completedOn" hint={hintFor(reading, 'completedOn')}>
              <input
                name="completedOn"
                type="date"
                required
                defaultValue={reading?.result.completedOn?.value ?? typed.current.completedOn ?? ''}
              />
            </Field>
          </div>
        </Fragment>
        <Save busy={answer.isPending || read.isPending} error={read.error ?? answer.error} />
        <button type="button" className="button" onClick={props.next}>
          I have not done it yet
        </button>
      </CheckedForm>
    </div>
  );
};

const Payment = (props: StepProps) => {
  const { view, step, next, carrier } = props;
  const { answer } = useApplication(props);
  const reader = useReader(props, 'VOIDED_CHECK');
  const [read, setRead] = useState<Readonly<Record<string, string>>>({});
  return (
    <CheckedForm submit={(form) => answer.mutate({ step: 'payment', ...Object.fromEntries(form) })}>
      <p>
        {step.state === 'DONE'
          ? `${step.detail} Type a new one only to change it.`
          : 'We pay commission here. We keep only the last four digits.'}
      </p>
      {carrier.tenant.usesSampleData ? (
        <p className="note hold">This is a demo. Do not enter a real account.</p>
      ) : null}
      <CheckReader read={(file) => reader.mutateAsync(file)} found={setRead} />
      <Fragment key={JSON.stringify(read)}>
        <Field label="Name on the account" name="holder">
          <input name="holder" required minLength={2} defaultValue={read.holder ?? view.name} />
        </Field>
        <div className="form-grid">
          <Field label="Bank" name="bankName">
            <input name="bankName" required minLength={2} defaultValue={read.bankName} />
          </Field>
          <Field label="Type">
            <select name="accountType">
              <option value="CHECKING">Checking</option>
              <option value="SAVINGS">Savings</option>
            </select>
          </Field>
        </div>
        <div className="form-grid">
          <Field label="Routing number" name="routing">
            <input
              name="routing"
              defaultValue={read.routing}
              inputMode="numeric"
              autoComplete="off"
              pattern="\d{9}"
              title="A routing number has 9 digits."
              required
            />
          </Field>
          <Field label="Account number" name="account">
            <input
              name="account"
              defaultValue={read.account}
              inputMode="numeric"
              autoComplete="off"
              pattern="\d{4,17}"
              title="Use 4 to 17 digits."
              required
            />
          </Field>
        </div>
      </Fragment>
      <Save busy={answer.isPending} error={answer.error} />
      <button type="button" className="button" onClick={next}>
        {step.state === 'DONE' ? 'Keep it and continue' : 'Add it later'}
      </button>
    </CheckedForm>
  );
};

const Custom = (props: StepProps) => {
  const { step, view } = props;
  const { answer } = useApplication(props);
  const now = view.answers.find((item) => item.key === step.key)?.answer ?? '';
  return (
    <CheckedForm
      submit={(form) =>
        answer.mutate({ step: 'question', key: step.key, answer: text(form, 'answer') })
      }
    >
      <Field label={step.label} name="answer">
        {step.input === 'YES_NO' ? (
          <select name="answer" required defaultValue={now}>
            <option value="" disabled>
              Choose
            </option>
            <option>Yes</option>
            <option>No</option>
          </select>
        ) : (
          <input
            name="answer"
            type={step.input === 'DATE' ? 'date' : 'text'}
            required
            defaultValue={now}
          />
        )}
      </Field>
      <Save busy={answer.isPending} error={answer.error} />
    </CheckedForm>
  );
};

const FORMS: Readonly<Record<string, (props: StepProps) => ReactNode>> = {
  licenses: Licenses,
  details: PersonalDetails,
  background: Background,
  consent: Consent,
  insurance: Cover,
  tax: TaxForm,
  training: Training,
  payment: Payment,
};

export const StepForm = (props: StepProps) => {
  const Form = FORMS[props.step.key] ?? Custom;
  return <Form {...props} />;
};

type Way = 'TYPED' | 'DRAWN' | 'IMAGE';
const WAYS: Record<Way, string> = { TYPED: 'Type it', DRAWN: 'Draw it', IMAGE: 'Use a picture' };

/** Shows the whole contract, which cannot be changed here, and takes the signature (FIX-20). */
export const Sign = (props: Omit<StepProps, 'step'>) => {
  const { view } = props;
  const { answer } = useApplication(props);
  const [way, setWay] = useState<Way>('TYPED');
  const [drawn, setDrawn] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [left, setLeft] = useState(false);
  const differs = left && name.trim().length > 2 && !isSignedAs(name, view.signer);
  const file = `data:text/plain;charset=utf-8,${encodeURIComponent(view.contract)}`;
  const send = async (form: FormData): Promise<void> => {
    const chosenFile = chosen(form, 'picture');
    const picture =
      way === 'DRAWN' && drawn
        ? { kind: 'DRAWN', mediaType: 'image/png', base64: drawn }
        : way === 'IMAGE' && chosenFile
          ? { kind: 'IMAGE', ...(await readUpload(chosenFile)) }
          : undefined;
    answer.mutate({
      step: 'signature',
      signedName: text(form, 'signedName'),
      initials: text(form, 'initials'),
      ...(differs ? { nameReason: text(form, 'nameReason') } : {}),
      ...(picture ? { picture } : {}),
    });
  };
  return (
    <CheckedForm submit={(form) => void send(form)}>
      <pre className="contract" tabIndex={0} aria-label="Your contract">
        {view.contract}
      </pre>
      <a href={file} download="producer-contract.txt">
        Download the contract
      </a>
      <div className="note stack tight">
        <p>Commission on policies that end early may be taken back.</p>
        <Field label="Your initials, to show you read this line" name="initials">
          <input
            name="initials"
            required
            maxLength={6}
            autoComplete="off"
            title="Type your initials."
            style={{ maxWidth: '8rem' }}
          />
        </Field>
      </div>
      <Field
        label="Your full name"
        name="signedName"
        hint={`As on this application: ${view.signer}`}
      >
        <input
          name="signedName"
          required
          minLength={3}
          autoComplete="name"
          title="Type your full name."
          value={name}
          onChange={(event) => setName(event.target.value)}
          onBlur={() => setLeft(true)}
        />
      </Field>
      {differs ? (
        <div className="note hold stack tight" role="status">
          <p>
            This is not the name on the application, <strong>{view.signer}</strong>. Correct it, or
            tell us why it is different. Someone checks it before you are approved.
          </p>
          <Field label="Why your legal name is different" name="nameReason">
            <input
              name="nameReason"
              required
              minLength={5}
              maxLength={400}
              title="Say why in a few words, such as: I married in June."
            />
          </Field>
        </div>
      ) : null}
      <fieldset className="choices">
        <legend>Your signature</legend>
        {(Object.entries(WAYS) as [Way, string][]).map(([value, label]) => (
          <label key={value}>
            <input type="radio" name="way" checked={way === value} onChange={() => setWay(value)} />
            {label}
          </label>
        ))}
      </fieldset>
      {way === 'TYPED' ? (
        <p className="signature-typed" aria-label="Your signature as typed">
          {name || 'Your name'}
        </p>
      ) : null}
      {way === 'DRAWN' ? <SignaturePad done={setDrawn} /> : null}
      {way === 'IMAGE' ? (
        <Field label="Picture of your signature" name="picture" hint="A PNG or JPG.">
          <input
            type="file"
            name="picture"
            accept="image/png,image/jpeg"
            required
            title="Choose a picture."
          />
        </Field>
      ) : null}
      <p className="quiet small">Signing here counts the same as signing on paper.</p>
      <Save
        busy={answer.isPending || (way === 'DRAWN' && !drawn)}
        error={answer.error}
        label="Sign and send"
      />
    </CheckedForm>
  );
};

/** Drawn with a finger, a pen or a mouse. Anyone who cannot draw can type instead. */
const SignaturePad = ({ done }: { readonly done: (png: string | null) => void }) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  const last = useRef<{ x: number; y: number } | null>(null);
  const at = (event: ReactPointerEvent<HTMLCanvasElement>): { x: number; y: number } => {
    const box = event.currentTarget.getBoundingClientRect();
    return {
      x: ((event.clientX - box.left) * event.currentTarget.width) / box.width,
      y: ((event.clientY - box.top) * event.currentTarget.height) / box.height,
    };
  };
  return (
    <div className="stack tight">
      <canvas
        ref={canvas}
        className="signature-pad"
        width={900}
        height={270}
        role="img"
        aria-label="Draw your signature here"
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          last.current = at(event);
        }}
        onPointerMove={(event) => {
          const pen = event.currentTarget.getContext('2d');
          if (!last.current || !pen) return;
          const next = at(event);
          pen.lineWidth = 5;
          pen.lineCap = 'round';
          pen.strokeStyle = '#14202e';
          pen.beginPath();
          pen.moveTo(last.current.x, last.current.y);
          pen.lineTo(next.x, next.y);
          pen.stroke();
          last.current = next;
        }}
        onPointerUp={(event) => {
          last.current = null;
          done(event.currentTarget.toDataURL('image/png').split(',')[1] ?? null);
        }}
      />
      <div>
        <button
          type="button"
          className="button text"
          onClick={() => {
            canvas.current
              ?.getContext('2d')
              ?.clearRect(0, 0, canvas.current.width, canvas.current.height);
            done(null);
          }}
        >
          Clear and draw again
        </button>
      </div>
    </div>
  );
};
