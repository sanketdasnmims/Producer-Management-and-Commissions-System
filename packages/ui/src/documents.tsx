import { post } from './api.js';
import { showDate } from './format.js';
import { FormDrawer } from './forms.js';
import { Field, Tag } from './ui.js';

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

/** Choose a kind and a file. The server checks that the file is what its name says. */
export const UploadDrawer = ({
  path,
  kinds,
  close,
}: {
  readonly path: string;
  readonly kinds: readonly string[];
  readonly close: () => void;
}) => (
  <FormDrawer
    title="Add a document"
    button="Add document"
    close={close}
    save={async (form) => {
      await post(path, {
        ...(await form.file()),
        kind: form.text('kind'),
        expiresOn: form.optional('expiresOn'),
      });
      return 'File added';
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
    <Field label="Ends on" hint="Leave empty if it does not end.">
      <input name="expiresOn" type="date" />
    </Field>
  </FormDrawer>
);
