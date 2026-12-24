import { usePageLabel } from '../settings.js';
import {
  BankDrawer,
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
  documentDetail,
  showDate,
  words,
  type Policy,
  type Producer,
} from '@pmc/ui';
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

export const CredentialsPage = () => {
  const title = usePageLabel('credentials');
  return (
    <Load<Producer> path="/me/profile">
      {(profile) => (
        <Page title={title}>
          <Section title="Where you can sell today">
            <ClearanceMap cells={profile.clearance} />
          </Section>
          <Section title="Licenses">
            <Table
              label="Licenses"
              empty="No license is on file."
              rows={profile.licenses}
              rowKey={(row) => row.id}
              columns={[
                { name: 'State', show: (row) => row.state },
                { name: 'For', show: (row) => words(row.lineOfAuthority) },
                { name: 'Number', show: (row) => row.number },
                { name: 'Expires', show: (row) => showDate(row.expiresOn) },
              ]}
            />
          </Section>
          <Section title="Education hours">
            <Table
              label="Education hours"
              empty="None of your states ask for hours."
              rows={profile.education}
              rowKey={(row) => row.state}
              columns={[
                { name: 'State', show: (row) => row.state },
                { name: 'Hours', number: true, show: (row) => `${row.done} of ${row.needed}` },
                {
                  name: 'Status',
                  show: (row) =>
                    row.short > 0 ? (
                      <Tag tone="wait">{row.short} more needed</Tag>
                    ) : (
                      <Tag tone="good">Complete</Tag>
                    ),
                },
                { name: 'Before', show: (row) => showDate(row.dueOn) },
              ]}
            />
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

interface TeamMember {
  readonly id: string;
  readonly name: string;
  readonly upline: string | null;
  readonly level: string | null;
  readonly policiesThisYear: number;
  readonly premiumThisYear: string;
}

export const TeamPage = () => (
  <Page title={usePageLabel('team')} lead="Everyone below you today, by premium this year.">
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
            { name: 'Level', show: (row) => (row.level ? words(row.level) : '') },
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
  </Page>
);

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
