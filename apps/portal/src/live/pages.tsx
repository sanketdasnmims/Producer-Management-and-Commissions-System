import { usePageLabel } from '../settings.js';
import {
  EducationDetail,
  ExportLink,
  Pills,
  ExtraContacts,
  courseKind,
  BankDrawer,
  PaySplit,
  ClearanceMap,
  ContactDrawer,
  DOCUMENT_NAMES,
  Details,
  DocumentTag,
  Load,
  Money,
  Page,
  PolicyTable,
  Section,
  Table,
  type StoredDocument,
  Tag,
  UploadDrawer,
  Field,
  FormDrawer,
  LINE_NAMES,
  Problem,
  post,
  useAct,
  useLevelName,
  useSession,
  documentDetail,
  showDate,
  words,
  type Policy,
  type Producer,
  authorityName,
} from '@pmc/ui';
import type { ProductLine } from '@pmc/domain';
import { useState } from 'react';

export const BusinessPage = () => {
  const [search, setSearch] = useState('');
  const [team, setTeam] = useState(false);
  return (
    <Page title={usePageLabel('business')}>
      <div className="row">
        <input
          className="search"
          type="search"
          aria-label="Find a policy or customer"
          placeholder="Policy or customer"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <label className="check">
          <input
            type="checkbox"
            checked={team}
            onChange={(event) => setTeam(event.target.checked)}
          />
          Show my team's policies
        </label>
      </div>
      <Load<Policy[]>
        path={`/me/policies?search=${encodeURIComponent(search)}${team ? '&team=1' : ''}`}
      >
        {(policies) => <PolicyTable policies={policies} />}
      </Load>
    </Page>
  );
};

const APPOINTED: Record<string, string> = {
  ACTIVE: 'Appointed',
  PENDING: 'Waiting on state',
  REJECTED: 'We are fixing it',
};

/** The result in plain words. What a report says is never shown here. */
const backgroundWords = (profile: Producer): string => {
  const checks = profile.checks.filter((check) => check.kind !== 'INSURANCE');
  if (checks.length === 0) return 'Not done yet.';
  if (checks.every((check) => check.result === 'CLEAR')) return 'Complete. Nothing is needed.';
  return checks.some((check) => check.result === 'REVIEW')
    ? 'In review with us. We email you if we need anything.'
    : 'Not complete. Contact us to find out what is next.';
};

/** Each missing rule has an action, or says who has it now. */
const SellingMap = ({ profile }: { readonly profile: Producer }) => {
  const ask = useAct();
  const [adding, setAdding] = useState<string | null>(null);
  const [another, setAnother] = useState(false);
  const request = (state: string, productLine: string): void =>
    ask.mutate({
      path: '/me/authority',
      body: { state, productLine },
      said: 'Asked. We answer within two working days.',
    });
  return (
    <Section
      title="Where you can sell today"
      actions={
        <button type="button" className="button" onClick={() => setAnother(true)}>
          Ask for another state or line
        </button>
      }
    >
      <Problem error={ask.error} />
      <ClearanceMap
        cells={profile.clearance}
        fix={(_, code) =>
          code === 'INSURANCE' || code === 'TRAINING' ? (
            <button
              type="button"
              className="button small"
              onClick={() => setAdding(code === 'INSURANCE' ? 'INSURANCE' : 'TRAINING')}
            >
              {code === 'INSURANCE' ? 'Add certificate' : 'Add proof of training'}
            </button>
          ) : code === 'LICENSE' ? (
            <a className="button small" href="https://nipr.com" target="_blank" rel="noreferrer">
              Renew or add it at NIPR
            </a>
          ) : (
            <span className="quiet small">In review. Nothing is needed from you.</span>
          )
        }
        ask={(cell) => (
          <button
            type="button"
            className="button small"
            disabled={ask.isPending}
            onClick={() => request(cell.state, cell.productLine)}
          >
            Ask to sell here
          </button>
        )}
      />
      {profile.requests
        .filter((item) => item.status === 'DECLINED')
        .map((item) => (
          <p key={item.id} className="note">
            {LINE_NAMES[item.productLine]} in {item.state} was not approved: {item.reason}
          </p>
        ))}
      {adding ? (
        <UploadDrawer path="/me/documents" kinds={[adding]} close={() => setAdding(null)} />
      ) : null}
      {another ? (
        <FormDrawer
          title="Ask for another state or line"
          button="Send request"
          close={() => setAnother(false)}
          save={async (form) => {
            await post('/me/authority', {
              state: form.state(),
              productLine: form.text('productLine'),
            });
            return 'Asked. We answer within two working days.';
          }}
        >
          <p>You need an active license there. We check it before we approve.</p>
          <div className="form-grid">
            <Field label="State">
              <input name="state" maxLength={2} required pattern="[A-Za-z]{2}" />
            </Field>
            <Field label="Product line">
              <select name="productLine">
                {Object.entries(LINE_NAMES).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        </FormDrawer>
      ) : null}
    </Section>
  );
};

interface Course {
  readonly id: string;
  readonly name: string;
  readonly provider: string;
  readonly kind: string;
  readonly hours: number | null;
  readonly link: string;
  readonly why: string;
}

/** FIX-18: what they can take next, with a way to start. */
const Courses = () => (
  <Load<Course[]> path="/me/courses">
    {(courses) =>
      courses.length === 0 ? null : (
        <Section title="Courses you can take">
          <ul className="rows">
            {courses.map((course) => (
              <li key={course.id}>
                <div className="grow">
                  <strong>{course.name}</strong>
                  <p className="quiet small">
                    {[course.provider, courseKind(course.kind), course.why]
                      .filter(Boolean)
                      .join('. ')}
                  </p>
                </div>
                {course.link ? (
                  <a className="button" href={course.link} target="_blank" rel="noreferrer">
                    Start
                  </a>
                ) : null}
              </li>
            ))}
          </ul>
        </Section>
      )
    }
  </Load>
);

export const CredentialsPage = () => {
  const title = usePageLabel('credentials');
  return (
    <Load<Producer> path="/me/profile">
      {(profile) => (
        <Page title={title}>
          <SellingMap profile={profile} />
          <Section title="Your appointments">
            <Table
              label="Appointments"
              empty="You have no appointments yet. We file them where your states ask for them."
              rows={profile.appointments}
              rowKey={(row) => row.id}
              columns={[
                { name: 'State', show: (row) => row.state },
                { name: 'For', show: (row) => authorityName(row.lineOfAuthority) },
                {
                  name: 'Status',
                  show: (row) => (
                    <Tag
                      tone={
                        row.status === 'ACTIVE'
                          ? 'good'
                          : row.status === 'PENDING'
                            ? 'wait'
                            : 'plain'
                      }
                    >
                      {APPOINTED[row.status] ?? 'Ended'}
                    </Tag>
                  ),
                },
                { name: 'Since', show: (row) => showDate(row.effectiveFrom) },
                { name: 'Renews on', show: (row) => showDate(row.renewsOn) },
              ]}
            />
          </Section>
          <Section title="Background check">
            <p>{backgroundWords(profile)}</p>
          </Section>
          <Section title="Licenses">
            <Table
              label="Licenses"
              empty="No license is on file."
              rows={profile.licenses}
              rowKey={(row) => row.id}
              columns={[
                { name: 'State', show: (row) => row.state },
                { name: 'For', show: (row) => authorityName(row.lineOfAuthority) },
                { name: 'Number', show: (row) => row.number },
                { name: 'Expires', show: (row) => showDate(row.expiresOn) },
              ]}
            />
            <div className="row">
              <a className="button" href="https://nipr.com" target="_blank" rel="noreferrer">
                Renew a license at NIPR
              </a>
              <a className="button" href="https://nipr.com" target="_blank" rel="noreferrer">
                Add a state at NIPR
              </a>
            </div>
            <p className="quiet small">
              New licenses appear here within a day. To tell the states about a new address, change
              it under My details.
            </p>
          </Section>
          <Courses />
          <Section title="Education hours">
            <EducationDetail rows={profile.education} courses={profile.courses} />
          </Section>
          <Section title="Training">
            <Table
              label="Training"
              empty="No courses are on file."
              rows={profile.training}
              rowKey={(row) => row.id}
              columns={[
                { name: 'Course', show: (row) => row.course },
                { name: 'Provider', show: (row) => row.provider },
                { name: 'Completed', show: (row) => showDate(row.completedOn) },
                {
                  name: 'Status',
                  show: (row) => (
                    <Tag tone={row.verified ? 'good' : 'wait'}>
                      {row.verified ? 'Verified' : 'Being checked'}
                    </Tag>
                  ),
                },
              ]}
            />
          </Section>
        </Page>
      )}
    </Load>
  );
};

interface TeamInvitation {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly invitedAt: string;
  readonly state: string;
}
const PROGRESS: Record<string, readonly [string, 'good' | 'wait' | 'plain']> = {
  WAITING: ['Not opened yet', 'wait'],
  APPLYING: ['Filling it in', 'wait'],
  WITH_CARRIER: ['In review', 'wait'],
  APPROVED: ['Approved', 'good'],
  CLOSED: ['Closed', 'plain'],
  EXPIRED: ['Link has ended', 'plain'],
  WITHDRAWN: ['Withdrawn', 'plain'],
};

/** FIX-06: an agency invites its own producers and follows them, but never sees what they answer. */
const TeamInvitations = () => {
  const [open, setOpen] = useState(false);
  return (
    <Section
      title="Producers you invited"
      actions={
        <button type="button" className="button main" onClick={() => setOpen(true)}>
          Invite a producer
        </button>
      }
    >
      <Load<TeamInvitation[]> path="/me/invitations">
        {(rows) => (
          <Table
            label="Invitations"
            empty="Nobody yet. Invite a producer, and they join your team once approved."
            rows={rows}
            rowKey={(row) => row.id}
            columns={[
              { name: 'Name', show: (row) => row.name || row.email },
              { name: 'Invited', show: (row) => showDate(row.invitedAt) },
              {
                name: 'Status',
                show: (row) => {
                  const [label, tone] = PROGRESS[row.state] ?? ['', 'plain'];
                  return <Tag tone={tone}>{label}</Tag>;
                },
              },
            ]}
          />
        )}
      </Load>
      <p className="quiet small">You see how far they are. Their answers stay private.</p>
      {open ? (
        <FormDrawer
          title="Invite a producer"
          button="Send invitation"
          close={() => setOpen(false)}
          save={async (form) => {
            await post('/me/invitations', { name: form.text('name'), email: form.text('email') });
            return 'Invitation sent';
          }}
        >
          <Field label="Name">
            <input name="name" required minLength={2} />
          </Field>
          <Field label="Email">
            <input name="email" type="email" required />
          </Field>
        </FormDrawer>
      ) : null}
    </Section>
  );
};

interface TeamMember {
  readonly id: string;
  readonly name: string;
  readonly upline: string | null;
  readonly level: string | null;
  readonly policiesThisYear: number;
  readonly premiumThisYear: string;
}

interface ReadyRow {
  readonly id: string;
  readonly name: string;
  readonly npn: string | null;
  readonly state: string;
  readonly line: ProductLine;
  readonly ready: boolean;
  readonly missing: string[];
}

/** FIX-31: who in the team can sell, state by state, and what the others still need. */
const TeamReadiness = () => {
  const [state, setState] = useState('');
  const [line, setLine] = useState('');
  const [show, setShow] = useState<'ALL' | 'READY' | 'NOT_READY'>('ALL');
  return (
    <Load<ReadyRow[]> path="/me/team/readiness">
      {(all) => {
        const places = all.filter(
          (row) => (state === '' || row.state === state) && (line === '' || row.line === line),
        );
        const ready = places.filter((row) => row.ready);
        const rows =
          show === 'ALL' ? places : places.filter((row) => row.ready === (show === 'READY'));
        return (
          <Section
            title="Ready to sell"
            icon="shield"
            about="States and lines your team asked for"
            actions={<ExportLink href="/me/team/readiness/file" />}
          >
            <div className="form-grid">
              <Field label="State">
                <select value={state} onChange={(event) => setState(event.target.value)}>
                  <option value="">Every state</option>
                  {[...new Set(all.map((row) => row.state))].sort().map((code) => (
                    <option key={code}>{code}</option>
                  ))}
                </select>
              </Field>
              <Field label="Line">
                <select value={line} onChange={(event) => setLine(event.target.value)}>
                  <option value="">Every line</option>
                  {[...new Set(all.map((row) => row.line))].sort().map((code) => (
                    <option key={code} value={code}>
                      {LINE_NAMES[code]}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <div className="row">
              <Pills
                label="Show"
                value={show}
                choose={setShow}
                options={[
                  { key: 'ALL', label: 'All', count: places.length },
                  { key: 'READY', label: 'Ready', count: ready.length },
                  { key: 'NOT_READY', label: 'Not ready', count: places.length - ready.length },
                ]}
              />
            </div>
            <Table
              label="Ready to sell"
              empty={
                all.length === 0
                  ? 'Nobody in your team has asked to sell in a state yet.'
                  : 'Nobody matches.'
              }
              rows={rows.slice(0, 200)}
              rowKey={(row) => `${row.id}${row.state}${row.line}`}
              columns={[
                { name: 'Name', show: (row) => row.name },
                { name: 'State', show: (row) => row.state },
                { name: 'Line', show: (row) => LINE_NAMES[row.line] },
                {
                  name: 'Status',
                  show: (row) => (
                    <Tag tone={row.ready ? 'good' : 'wait'}>
                      {row.ready ? 'Ready' : 'Not ready'}
                    </Tag>
                  ),
                },
                { name: 'Still needed', tall: true, show: (row) => row.missing.join(' ') },
              ]}
            />
            {rows.length > 200 ? (
              <p className="quiet">These are the first 200. Choose a state, or export them all.</p>
            ) : null}
          </Section>
        );
      }}
    </Load>
  );
};

export const TeamPage = () => {
  const levelName = useLevelName();
  const { partyKind } = useSession();
  return (
    <Page title={usePageLabel('team')} lead="Everyone below you today, by premium this year.">
      {partyKind === 'PERSON' ? null : <TeamInvitations />}
      <Load<TeamMember[]> path="/me/team">
        {(team) => (
          <Table
            label="Team"
            empty="No one is contracted under you yet."
            rows={team}
            rowKey={(row) => row.id}
            columns={[
              { name: 'Name', show: (row) => row.name },
              { name: 'Under', show: (row) => row.upline },
              { name: 'Level', show: (row) => levelName(row.level) },
              { name: 'Policies this year', number: true, show: (row) => row.policiesThisYear },
              {
                name: 'Premium this year',
                number: true,
                show: (row) => <Money value={row.premiumThisYear} />,
              },
            ]}
          />
        )}
      </Load>
      <TeamReadiness />
    </Page>
  );
};

export const DocumentsPage = () => {
  const [adding, setAdding] = useState(false);
  return (
    <Page
      title={usePageLabel('documents')}
      lead="Your certificates and forms. We check each one you add."
      actions={
        <button type="button" className="button main" onClick={() => setAdding(true)}>
          Add a document
        </button>
      }
    >
      <Load<StoredDocument[]> path="/me/documents">
        {(documents) => (
          <Table
            label="Documents"
            empty="Nothing here yet. Add your E&O certificate or W-9 to start."
            rows={documents}
            rowKey={(row) => row.id}
            columns={[
              { name: 'Document', show: (row) => DOCUMENT_NAMES[row.kind] },
              { name: 'Status', show: (row) => <DocumentTag document={row} /> },
              { name: 'Detail', show: documentDetail },
              {
                name: 'File',
                show: (row) =>
                  row.canOpen ? (
                    <a href={`/api/me/documents/${row.id}/file`}>{row.name}</a>
                  ) : (
                    row.name
                  ),
              },
            ]}
          />
        )}
      </Load>
      {adding ? (
        <UploadDrawer
          path="/me/documents"
          kinds={['INSURANCE', 'W9', 'VOIDED_CHECK', 'TRAINING', 'OTHER']}
          close={() => setAdding(false)}
        />
      ) : null}
    </Page>
  );
};

export const DetailsPage = () => {
  const [open, setOpen] = useState<'contact' | 'bank' | null>(null);
  const title = usePageLabel('details');
  return (
    <Load<Producer> path="/me/profile">
      {(me) => (
        <Page title={title}>
          <div className="even">
            <Section
              title="Contact"
              actions={
                <button type="button" className="button" onClick={() => setOpen('contact')}>
                  Change
                </button>
              }
            >
              <Details
                rows={[
                  ['Name', me.name],
                  ['NPN', me.npn],
                  ['Email', me.email],
                  ['Phone', me.phone],
                  [
                    'Address',
                    [me.addressLine, me.city, me.homeState, me.postalCode]
                      .filter(Boolean)
                      .join(', '),
                  ],
                  [
                    'Best way to reach you',
                    { EMAIL: 'Email', TEXT: 'Text message', MAIL: 'Post' }[me.contactBy],
                  ],
                ]}
              />
              <ExtraContacts path="/me" rows={me.contacts} />
            </Section>
            <Section
              title="How you are paid"
              actions={
                <button type="button" className="button" onClick={() => setOpen('bank')}>
                  Change bank
                </button>
              }
            >
              <Details
                rows={[
                  ['Paid', words(me.payFrequency)],
                  ['Bank account', me.bankLast4 ? `Ending ${me.bankLast4}` : 'Not on file'],
                  ['Changed on', showDate(me.bankChangedOn)],
                ]}
              />
              <p className="quiet small">
                After you change your bank, the next payment waits for a safety check.
              </p>
            </Section>
          </div>
          <PaySplit path="/me" person={me} />
          {open === 'contact' ? (
            <ContactDrawer path="/me" person={me} close={() => setOpen(null)} />
          ) : null}
          {open === 'bank' ? (
            <BankDrawer path="/me" person={me} close={() => setOpen(null)} />
          ) : null}
        </Page>
      )}
    </Load>
  );
};
