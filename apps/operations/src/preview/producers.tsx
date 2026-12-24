import {
  Drawer,
  Load,
  Money,
  Page,
  Table,
  Tag,
  Trace,
  kindName,
  showDate,
  words,
  type Line,
} from '@pmc/ui';
import { useState } from 'react';
import { useNavigate } from 'react-router';

interface Row {
  readonly id: string;
  readonly name: string;
  readonly npn: string | null;
  readonly channel: string;
  readonly status: string;
  readonly level: string | null;
  readonly upline: string | null;
  readonly policies: number;
  readonly premium: string;
}

export const ProducersPage = () => {
  const [search, setSearch] = useState('');
  const navigate = useNavigate();
  return (
    <Page
      title="Producers"
      actions={
        <input
          className="search"
          type="search"
          aria-label="Find by name or NPN"
          placeholder="Name or NPN"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      }
    >
      <Load<Row[]> path={`/producers?search=${encodeURIComponent(search)}`}>
        {(rows) => (
          <Table
            label="Producers"
            empty="No producer matches."
            rows={rows}
            rowKey={(row) => row.id}
            open={(row) => void navigate(`/production/producers/${row.id}`)}
            columns={[
              { name: 'Name', show: (row) => row.name },
              { name: 'NPN', show: (row) => row.npn },
              { name: 'Level', show: (row) => row.level },
              { name: 'Under', show: (row) => row.upline },
              {
                name: 'Status',
                show: (row) => (
                  <Tag tone={row.status === 'ACTIVE' ? 'good' : 'wait'}>{words(row.status)}</Tag>
                ),
              },
              { name: 'Policies', number: true, show: (row) => row.policies },
              {
                name: 'Premium in force',
                number: true,
                show: (row) => <Money value={row.premium} />,
              },
            ]}
          />
        )}
      </Load>
    </Page>
  );
};

export const LineTable = ({
  lines,
  showParty = false,
}: {
  readonly lines: Line[];
  readonly showParty?: boolean;
}) => {
  const [open, setOpen] = useState<Line | null>(null);
  return (
    <>
      <Table
        label="Commission lines"
        empty="No commission yet."
        rows={lines}
        rowKey={(line) => line.id}
        open={setOpen}
        columns={[
          {
            name: showParty ? 'Paid to' : 'Policy',
            show: (line) => (showParty ? line.partyName : (line.policyNumber ?? 'No policy')),
          },
          { name: 'What', show: (line) => kindName(line.kind) },
          { name: 'Earned', show: (line) => showDate(line.earnedOn) },
          {
            name: 'Status',
            show: (line) =>
              line.holdReason ? (
                <Tag tone="wait">Held</Tag>
              ) : (
                <Tag tone={line.runId ? 'good' : 'plain'}>
                  {line.runId ? 'In a run' : 'Next run'}
                </Tag>
              ),
          },
          { name: 'Amount', number: true, show: (line) => <Money value={line.amount} /> },
        ]}
      />
      {open ? (
        <Drawer
          title={`${open.partyName}, ${open.policyNumber ?? kindName(open.kind)}`}
          close={() => setOpen(null)}
        >
          {open.holdReason ? <p className="note hold">Held: {open.holdReason}</p> : null}
          <Trace steps={open.trace} />
        </Drawer>
      ) : null}
    </>
  );
};
