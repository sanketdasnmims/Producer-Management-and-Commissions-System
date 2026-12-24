import {
  COURSE_KINDS,
  courseKind,
  DOCUMENT_NAMES,
  Drawer,
  DocumentTag,
  Field,
  FormDrawer,
  Load,
  Page,
  Pills,
  Problem,
  type StoredDocument,
  Table,
  documentDetail,
  plural,
  post,
  showDate,
  useAct,
  authorityName,
  ReadingFields,
  readValues,
} from '@pmc/ui';
import { useState, useRef } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { BulkDrawer } from './filings.js';

interface Expiry {
  readonly kind: 'LICENSE' | 'APPOINTMENT' | 'INSURANCE' | 'DOCUMENT';
  readonly partyId: string;
  readonly partyName: string;
  readonly state: string | null;
  readonly detail: string;
  readonly expiresOn: string;
  readonly appointmentId: string | null;
}
const KINDS = {
  LICENSE: 'Licenses',
  APPOINTMENT: 'Appointments',
  INSURANCE: 'E&O cover',
  DOCUMENT: 'Documents',
} as const;
type Kind = keyof typeof KINDS;

export const ExpiringPage = () => {
  const [params, setParams] = useSearchParams();
  const asked = params.get('kind');
  const kind: Kind = asked && asked in KINDS ? (asked as Kind) : 'LICENSE';
  const [days, setDays] = useState('90');
  const [renewing, setRenewing] = useState<Expiry[] | null>(null);
  const navigate = useNavigate();
  return (
    <Page
      title="Expiring soon"
      lead="Soonest first. Producers are emailed before each one ends."
      actions={
        <Field label="Ends within">
          <select value={days} onChange={(event) => setDays(event.target.value)}>
            {['30', '60', '90', '180', '365'].map((value) => (
              <option key={value} value={value}>
                {value} days
              </option>
            ))}
          </select>
        </Field>
      }
    >
      <Load<Expiry[]> path={`/expiries?days=${days}`}>
        {(rows) => {
          const shown = rows.filter((row) => row.kind === kind);
          return (
            <>
              <div className="row between">
                <Pills
                  label="What"
                  value={kind}
                  choose={(key) => setParams({ kind: key }, { replace: true })}
                  options={(Object.keys(KINDS) as Kind[]).map((key) => ({
                    key,
                    label: KINDS[key],
                    count: rows.filter((row) => row.kind === key).length,
                  }))}
                />
                {kind === 'APPOINTMENT' && shown.length > 0 ? (
                  <button type="button" className="button main" onClick={() => setRenewing(shown)}>
                    Renew all {shown.length}
                  </button>
                ) : null}
              </div>
              <Table
                label="Expiring soon"
                empty="No license, appointment or cover ends in this time."
                rows={shown.map((row, index) => ({ ...row, key: `${row.partyId}${index}` }))}
                rowKey={(row) => row.key}
                open={(row) =>
                  void navigate(
                    `/production/producers/${row.partyId}/${row.kind === 'DOCUMENT' ? 'documents' : 'compliance'}`,
                  )
                }
                columns={[
                  { name: 'Producer', show: (row) => row.partyName },
                  { name: 'State', show: (row) => row.state ?? 'All' },
                  {
                    name: 'What',
                    show: (row) =>
                      row.kind === 'DOCUMENT'
                        ? (DOCUMENT_NAMES[row.detail] ?? row.detail)
                        : row.kind === 'INSURANCE'
                          ? row.detail
                          : authorityName(row.detail),
                  },
                  { name: 'Ends', show: (row) => showDate(row.expiresOn) },
                ]}
              />
              {renewing ? (
                <BulkDrawer
                  title="Renew appointments"
                  button="Send renewals"
                  ready
                  close={() => setRenewing(null)}
                  request={() => ({
                    action: 'RENEW',
                    appointmentIds: renewing.flatMap((row) => row.appointmentId ?? []),
                  })}
                >
                  <p>{plural(renewing.length, 'appointment')} will be renewed for 12 months.</p>
                </BulkDrawer>
              ) : null}
            </>
          );
        }}
      </Load>
    </Page>
  );
};

interface Gap {
  readonly partyId: string;
  readonly partyName: string;
  readonly state: string;
  readonly needed: number;
  readonly done: number;
  readonly short: number;
  readonly dueOn: string;
  readonly kinds: readonly { readonly kind: string; readonly short: number }[];
}

export const EducationPage = () => {
  const navigate = useNavigate();
  return (
    <Page
      title="Education"
      lead="Producers who still need hours before their license renews."
      actions={
        <Link className="button" to="/configuration/rules">
          Hours by state
        </Link>
      }
    >
      <Load<Gap[]> path="/education">
        {(gaps) => (
          <Table
            label="Education"
            empty="Everyone has the hours they need."
            rows={gaps}
            rowKey={(row) => `${row.partyId}${row.state}`}
            open={(row) => void navigate(`/production/producers/${row.partyId}/compliance`)}
            columns={[
              { name: 'Producer', show: (row) => row.partyName },
              { name: 'State', show: (row) => row.state },
              { name: 'Hours done', number: true, show: (row) => `${row.done} of ${row.needed}` },
              { name: 'Still needed', number: true, show: (row) => row.short },
              {
                name: 'Of which',
                show: (row) =>
                  row.kinds
                    .filter((item) => item.short > 0)
                    .map((item) => `${item.short} ${courseKind(item.kind).toLowerCase()}`)
                    .join(', ') || 'Any type',
              },
              { name: 'Before', show: (row) => showDate(row.dueOn) },
            ]}
          />
        )}
      </Load>
    </Page>
  );
};

export const EducationDrawer = ({
  id,
  close,
}: {
  readonly id: string;
  readonly close: () => void;
}) => (
  <FormDrawer
    title="Add a course"
    button="Add course"
    close={close}
    save={async (form) => {
      await post(`/producers/${id}/education`, {
        state: form.state(),
        course: form.text('course'),
        provider: form.text('provider'),
        hours: Number(form.text('hours')),
        kind: form.text('kind'),
        completedOn: form.text('completedOn'),
      });
      return 'Course added';
    }}
  >
    <Field label="Course">
      <input name="course" required minLength={2} />
    </Field>
    <Field label="Provider">
      <input name="provider" required minLength={2} />
    </Field>
    <div className="form-grid">
      <Field label="Counts for state">
        <input name="state" maxLength={2} required />
      </Field>
      <Field label="Hours">
        <input name="hours" type="number" min={0.5} max={100} step={0.5} required />
      </Field>
      <Field label="Type of hours">
        <select name="kind">
          {Object.entries(COURSE_KINDS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Completed on">
        <input name="completedOn" type="date" required />
      </Field>
    </div>
  </FormDrawer>
);

const ReviewDrawer = ({
  document,
  close,
}: {
  readonly document: StoredDocument;
  readonly close: () => void;
}) => {
  const act = useAct(close);
  const form = useRef<HTMLFormElement>(null);
  const [reason, setReason] = useState('');
  const { reading } = document;
  const decide = (accept: boolean): void => {
    const typed = new FormData(form.current ?? undefined);
    act.mutate({
      path: `/documents/${document.id}/review`,
      said: accept ? 'Document accepted' : 'Document turned down',
      body: {
        accept,
        ...(reason ? { reason } : {}),
        expiresOn: String(typed.get('expiresOn') ?? '') || null,
        ...(reading ? { values: readValues(reading, typed) } : {}),
      },
    });
  };
  return (
    <Drawer title={DOCUMENT_NAMES[document.kind] ?? document.kind} close={close}>
      <p>
        {document.name}, from {document.partyName}. Added by {document.uploadedBy} on{' '}
        {showDate(document.uploadedAt)}.
      </p>
      <div className="row">
        <DocumentTag document={document} />
        {document.canOpen ? (
          <a className="button" href={`/api/documents/${document.id}/file`}>
            Open the file
          </a>
        ) : (
          <span className="quiet">You do not have access to this kind of file.</span>
        )}
      </div>
      {document.reason ? <p className="note debit">{document.reason}</p> : null}
      {document.status === 'WAITING' && document.canOpen ? (
        <form ref={form} className="stack" onSubmit={(event) => event.preventDefault()}>
          {reading ? (
            <>
              <h3>What it says</h3>
              {reading.checkedBy ? (
                <p className="quiet small">Checked by {reading.checkedBy}.</p>
              ) : null}
              {reading.read ? null : (
                <p className="note hold">
                  It could not be read automatically. Open it and type what it says.
                </p>
              )}
              <ReadingFields reading={reading} />
            </>
          ) : null}
          {reading ? null : (
            <Field label="Ends on" hint="Leave empty if it does not end.">
              <input type="date" name="expiresOn" defaultValue={document.expiresOn ?? ''} />
            </Field>
          )}
          <Field label="Reason, if you turn it down" hint="The producer sees this.">
            <textarea rows={2} value={reason} onChange={(event) => setReason(event.target.value)} />
          </Field>
          <Problem error={act.error} />
          <div className="row">
            <button
              type="button"
              className="button main"
              disabled={act.isPending}
              onClick={() => decide(true)}
            >
              Accept
            </button>
            <button
              type="button"
              className="button"
              disabled={act.isPending || reason.trim().length < 3}
              onClick={() => decide(false)}
            >
              Turn down
            </button>
          </div>
        </form>
      ) : null}
    </Drawer>
  );
};

export const DocumentTable = ({
  documents,
  named = false,
}: {
  readonly documents: StoredDocument[];
  readonly named?: boolean;
}) => {
  const [open, setOpen] = useState<StoredDocument | null>(null);
  return (
    <>
      <Table
        label="Documents"
        empty="Certificates, W-9s and contracts show here as producers add them."
        rows={documents}
        rowKey={(row) => row.id}
        open={setOpen}
        columns={[
          { name: 'Document', show: (row) => DOCUMENT_NAMES[row.kind] },
          ...(named ? [{ name: 'Producer', show: (row: StoredDocument) => row.partyName }] : []),
          { name: 'File', show: (row) => row.name },
          { name: 'Status', show: (row) => <DocumentTag document={row} /> },
          { name: 'Detail', show: documentDetail },
        ]}
      />
      {open ? <ReviewDrawer document={open} close={() => setOpen(null)} /> : null}
    </>
  );
};

export const DocumentsPage = () => {
  const [show, setShow] = useState<'WAITING' | 'ALL'>('WAITING');
  return (
    <Page title="Documents" lead="What producers and colleagues have added.">
      <Load<StoredDocument[]> path="/documents">
        {(documents) => {
          const waiting = documents.filter((row) => row.status === 'WAITING');
          return (
            <>
              <Pills
                label="Show"
                value={show}
                choose={setShow}
                options={[
                  { key: 'WAITING', label: 'To review', count: waiting.length },
                  { key: 'ALL', label: 'All', count: documents.length },
                ]}
              />
              <DocumentTable documents={show === 'WAITING' ? waiting : documents} named />
            </>
          );
        }}
      </Load>
    </Page>
  );
};
