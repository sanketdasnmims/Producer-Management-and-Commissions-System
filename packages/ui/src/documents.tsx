import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { post } from './api.js';
import { showDate } from './format.js';
import { FormDrawer } from './forms.js';
import { Field, Problem, Tag } from './ui.js';
import { readUpload } from './upload.js';

export interface ReadField {
  readonly value: string | null;
  readonly confidence: number;
  readonly quote: string;
}
/** What was read from a file. It is an offer until a person has confirmed it. */
export interface DocumentReading {
  readonly kind: string;
  readonly read: boolean;
  readonly result: Readonly<Record<string, ReadField>>;
  readonly confirm: readonly string[];
  readonly warnings: readonly string[];
  readonly doubts?: readonly string[];
  readonly checkedBy?: string | null;
}

export interface StoredDocument {
  readonly id: string;
  readonly partyId: string;
  readonly partyName: string;
  readonly kind: string;
  readonly name: string;
  readonly size: number;
  readonly sensitive: boolean;
  readonly status: 'WAITING' | 'ACCEPTED' | 'REJECTED' | 'REPLACED';
  readonly reason: string | null;
  readonly expiresOn: string | null;
  readonly uploadedBy: string;
  readonly uploadedAt: string;
  readonly reviewedBy: string | null;
  readonly canOpen: boolean;
  readonly reading: DocumentReading | null;
}

export const DOCUMENT_NAMES: Record<string, string> = {
  INSURANCE: 'E&O certificate',
  W9: 'W-9',
  VOIDED_CHECK: 'Voided check',
  SIGNED_CONTRACT: 'Signed contract',
  SIGNATURE: 'Signature',
  TRAINING: 'Training certificate',
  BACKGROUND: 'Background report',
  OTHER: 'Other',
};

export const DocumentTag = ({ document }: { readonly document: StoredDocument }) => (
  <Tag
    tone={
      ({ WAITING: 'wait', ACCEPTED: 'good', REJECTED: 'bad', REPLACED: 'plain' } as const)[
        document.status
      ]
    }
  >
    {
      { WAITING: 'To review', ACCEPTED: 'Accepted', REJECTED: 'Turned down', REPLACED: 'Replaced' }[
        document.status
      ]
    }
  </Tag>
);

export const documentDetail = (document: StoredDocument): string =>
  document.reason ??
  (document.expiresOn
    ? `Ends ${showDate(document.expiresOn)}`
    : `Added ${showDate(document.uploadedAt)}`);

const READ_NAMES: Record<string, string> = {
  carrier: 'Insurer',
  limit: 'Limit per claim',
  expiresOn: 'Ends on',
  name: 'Name',
  businessName: 'Business name',
  taxClass: 'Tax class',
  taxId: 'Tax ID',
  address: 'Address',
  signedOn: 'Signed on',
  holder: 'Name on the account',
  bankName: 'Bank',
  routing: 'Routing number',
  account: 'Account number',
  course: 'Course',
  provider: 'Provider',
  completedOn: 'Completed on',
  hours: 'Hours',
  npn: 'NPN',
  producer: 'Producer',
  level: 'Level',
  effectiveFrom: 'Starts on',
  states: 'States',
  advanceMonths: 'Months paid early',
};
const DATES = new Set(['expiresOn', 'signedOn', 'completedOn', 'effectiveFrom']);
const HIDDEN = new Set(['taxId', 'routing', 'account']);

/** In the order a person reads the paper, whatever order they were stored in. */
const fieldsOf = (reading: DocumentReading): [string, ReadField][] =>
  Object.keys(READ_NAMES).flatMap((name) => {
    const item = reading.result[name];
    return item ? [[name, item]] : [];
  });

/** Each value with the words it came from. Unsure ones say so, and secret numbers stay hidden. */
export const ReadingFields = ({ reading }: { readonly reading: DocumentReading }) => (
  <>
    {reading.warnings.map((text) => (
      <p key={text} className="note hold">
        {text}
      </p>
    ))}
    {(reading.doubts ?? []).map((text) => (
      <p key={text} className="note hold">
        {text}
      </p>
    ))}
    {fieldsOf(reading).map(([name, item]) => {
      const label = READ_NAMES[name] ?? name;
      const unsure = reading.confirm.includes(name);
      const hint =
        item.value === null
          ? 'Not found. Type it, or leave it empty.'
          : `${unsure ? 'Not sure. Please check. ' : ''}${/^Typed by/.test(item.quote) ? item.quote : `Found in: “${item.quote}”`}`;
      return HIDDEN.has(name) ? (
        <p key={name}>
          <strong>{label}</strong> {item.value ?? 'not found'}
        </p>
      ) : (
        <Field key={name} label={label} hint={hint}>
          <input
            name={name}
            type={DATES.has(name) ? 'date' : 'text'}
            defaultValue={item.value ?? ''}
          />
        </Field>
      );
    })}
  </>
);

/** The names and values a person left in the fields above. */
export const readValues = (reading: DocumentReading, form: FormData): Record<string, string> =>
  Object.fromEntries(
    Object.keys(reading.result)
      .filter((name) => !HIDDEN.has(name))
      .map((name) => [name, String(form.get(name) ?? '')]),
  );

const CheckReading = ({
  id,
  reading,
  path,
  close,
}: {
  readonly id: string;
  readonly reading: DocumentReading;
  readonly path: string;
  readonly close: () => void;
}) => (
  <FormDrawer
    title="Is this right?"
    button="Yes, this is right"
    close={close}
    save={async (form) => {
      await post(`${path}/documents/${id}/confirm`, { values: readValues(reading, form.data) });
      return 'Thank you. A person reviews it next.';
    }}
  >
    <p>
      Here is what we read. Correct anything that is wrong. Nothing counts until it is reviewed.
    </p>
    <ReadingFields reading={reading} />
  </FormDrawer>
);

/** Fills in a bank form from a voided check. The numbers go to the form and are not kept. */
export const CheckReader = ({
  read,
  found,
}: {
  readonly read: (file: Awaited<ReturnType<typeof readUpload>>) => Promise<DocumentReading>;
  readonly found: (values: Readonly<Record<string, string>>) => void;
}) => {
  const act = useMutation({
    mutationFn: async (file: File) => read(await readUpload(file)),
    onSuccess: (reading) =>
      found(
        Object.fromEntries(
          Object.entries(reading.result).flatMap(([name, item]) =>
            item.value === null ? [] : [[name, item.value]],
          ),
        ),
      ),
  });
  return (
    <>
      <Field label="Read it from a voided check" hint="Optional. A PDF, a photo or text.">
        <input
          type="file"
          accept=".pdf,.png,.jpg,.jpeg,.txt"
          onChange={(event) => {
            const [file] = event.target.files ?? [];
            if (file) act.mutate(file);
          }}
        />
      </Field>
      {act.isPending ? <p role="status">Reading the check</p> : null}
      {act.data ? (
        <p
          role="status"
          className={act.data.read && act.data.confirm.length === 0 ? 'note' : 'note hold'}
        >
          {act.data.read
            ? act.data.confirm.length === 0
              ? 'Read. Compare every number below with the check.'
              : `Not sure about: ${act.data.confirm.map((name) => (READ_NAMES[name] ?? name).toLowerCase()).join(', ')}. Type or check these.`
            : 'We could not read this file. Type the details below.'}
        </p>
      ) : null}
      <Problem error={act.error} />
    </>
  );
};

/** Choose a kind and a file. The server checks that the file is what its name says. */
export const UploadDrawer = ({
  path,
  kinds,
  close,
}: {
  readonly path: string;
  readonly kinds: readonly string[];
  readonly close: () => void;
}) => {
  const [added, setAdded] = useState<{ id: string; reading: DocumentReading } | null>(null);
  if (added)
    return <CheckReading {...added} path={path.startsWith('/me/') ? '/me' : ''} close={close} />;
  return (
    <FormDrawer
      title="Add a document"
      button="Add document"
      close={close}
      done={() => undefined}
      save={async (form) => {
        const saved = await post<{ id: string; reading: DocumentReading | null }>(path, {
          ...(await form.file()),
          kind: form.text('kind'),
        });
        if (saved.reading?.read) setAdded({ id: saved.id, reading: saved.reading });
        else close();
        return saved.reading && !saved.reading.read
          ? 'File added. We could not read it, so a person will.'
          : 'File added';
      }}
    >
      <Field label="What is it?">
        <select name="kind">
          {kinds.map((kind) => (
            <option key={kind} value={kind}>
              {DOCUMENT_NAMES[kind]}
            </option>
          ))}
        </select>
      </Field>
      <Field label="File" hint="PDF, PNG, JPG or text, under 5 MB.">
        <input name="file" type="file" accept=".pdf,.png,.jpg,.jpeg,.txt,.csv" required />
      </Field>
      <p className="quiet small">
        We read W-9s, checks, certificates and contracts for you. You check what we found.
      </p>
    </FormDrawer>
  );
};
