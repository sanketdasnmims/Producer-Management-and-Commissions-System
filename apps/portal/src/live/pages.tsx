import { usePageLabel } from '../settings.js';
import {
  ClearanceMap,
  Load,
  Money,
  Page,
  PolicyTable,
  Section,
  Table,
  Tag,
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
          <ClearanceMap cells={profile.clearance} />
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
