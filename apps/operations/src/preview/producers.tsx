import {
  MEANINGS,
  useLevelName,
  Load,
  ExportLink,
  Money,
  Page,
  Pills,
  Table,
  Tag,
  words,
} from '@pmc/ui';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { SavedViews, useColumns, useFilter, useMoreFilters } from '../lists.js';
import { BulkAppointDrawer } from './filings.js';
import { Find } from './parts.js';

export interface ProducerRow {
  readonly id: string;
  readonly name: string;
  readonly kind: 'PERSON' | 'BUSINESS';
  readonly npn: string | null;
  readonly channel: string;
  readonly status: string;
  readonly level: string | null;
  readonly upline: string | null;
  readonly policies: number;
  readonly premium: string;
}

export const StatusTag = ({ status }: { readonly status: string }) => (
  <Tag tone={status === 'ACTIVE' ? 'good' : status === 'TERMINATED' ? 'bad' : 'wait'}>
    {{ ACTIVE: 'Active', TERMINATED: 'Ended', PROSPECT: 'Applying' }[status] ?? words(status)}
  </Tag>
);

type Show = 'ALL' | 'PERSON' | 'BUSINESS' | 'OTHER';
const SHOWS: Record<Show, readonly [label: string, test: (row: ProducerRow) => boolean]> = {
  ALL: ['All', () => true],
  PERSON: ['People', (row) => row.kind === 'PERSON'],
  BUSINESS: ['Agencies', (row) => row.kind === 'BUSINESS'],
  OTHER: ['Not active', (row) => row.status !== 'ACTIVE'],
};

const ProducerList = ({
  rows,
  search,
  setSearch,
}: {
  readonly rows: ProducerRow[];
  readonly search: string;
  readonly setSearch: (value: string) => void;
}) => {
  const [show, setShow] = useFilter<Show>('show', 'ALL', Object.keys(SHOWS) as Show[]);
  const levelName = useLevelName();
  const navigate = useNavigate();
  const more = useMoreFilters(rows, [
    { key: 'level', label: 'Level', of: (row) => row.level, name: levelName },
    { key: 'under', label: 'Under', of: (row) => row.upline },
    { key: 'channel', label: 'Channel', of: (row) => row.channel, name: words },
  ]);
  const columns = useColumns<ProducerRow>('producers', [
    { name: 'Name', show: (row) => row.name },
    { name: 'NPN', means: MEANINGS.NPN, show: (row) => row.npn },
    { name: 'Level', show: (row) => levelName(row.level) },
    { name: 'Under', means: MEANINGS.UPLINE, show: (row) => row.upline },
    { name: 'Status', show: (row) => <StatusTag status={row.status} /> },
    { name: 'Policies', number: true, show: (row) => row.policies },
    {
      name: 'Premium in force',
      means: MEANINGS.PREMIUM_IN_FORCE,
      number: true,
      show: (row) => <Money value={row.premium} />,
    },
  ]);
  return (
    <>
      <div className="toolbar">
        <Find label="Find by name or NPN" hint="Name or NPN" value={search} change={setSearch} />
        <Pills
          label="Show"
          value={show}
          choose={setShow}
          options={(Object.keys(SHOWS) as Show[]).map((key) => ({
            key,
            label: SHOWS[key][0],
            count: more.rows.filter(SHOWS[key][1]).length,
          }))}
        />
        <span className="push row">
          {more.button}
          {columns.button}
          <SavedViews />
          <ExportLink href={`/export/producers?search=${encodeURIComponent(search)}`} />
        </span>
      </div>
      <Table
        label="Producers"
        empty={
          <>
            No producer matches.
            <Link to="/production/onboarding?invite=1">Invite one</Link>
          </>
        }
        rows={more.rows.filter(SHOWS[show][1])}
        rowKey={(row) => row.id}
        open={(row) => void navigate(`/production/producers/${row.id}`)}
        columns={columns.columns}
      />
      {rows.length >= 200 ? (
        <p className="quiet">These are the first 200. Search by name or NPN to find others.</p>
      ) : null}
    </>
  );
};

export const ProducersPage = () => {
  const [search, setSearch] = useFilter<string>('find', '');
  const [appointing, setAppointing] = useState(false);
  return (
    <Page
      title="Producers"
      actions={
        <>
          <button type="button" className="button" onClick={() => setAppointing(true)}>
            Appoint many
          </button>
          <Link className="button main" to="/production/onboarding?invite=1">
            Invite a producer
          </Link>
        </>
      }
    >
      <Load<ProducerRow[]> path={`/producers?search=${encodeURIComponent(search)}`}>
        {(rows) => (
          <>
            <ProducerList rows={rows} search={search} setSearch={setSearch} />
            {appointing ? (
              <BulkAppointDrawer producers={rows} close={() => setAppointing(false)} />
            ) : null}
          </>
        )}
      </Load>
    </Page>
  );
};
