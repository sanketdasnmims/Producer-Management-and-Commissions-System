import { spokenText } from '@pmc/domain';
import {
  Load,
  Page,
  Problem,
  Table,
  Tag,
  showDate,
  words,
  type ChangeSet,
  useSession,
  EffectNote,
} from '@pmc/ui';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { useChangeSetAction } from './draft.js';

const SetTag = ({ set }: { readonly set: ChangeSet }) => (
  <Tag tone={set.status === 'LIVE' ? 'good' : set.status === 'UNDONE' ? 'plain' : 'wait'}>
    {
      { DRAFT: 'Not tested', TESTED: 'Tested, not live', LIVE: 'Live', UNDONE: 'Undone' }[
        set.status
      ]
    }
  </Tag>
);
const author = (set: ChangeSet): string =>
  set.byAgent ? `${set.createdBy}, using the agent` : set.createdBy;

export const ChangesPage = () => {
  const navigate = useNavigate();
  return (
    <Page title="Changes" lead="Every change to a setting, newest first.">
      <Load<ChangeSet[]> path="/change-sets">
        {(sets) => (
          <Table
            label="Changes"
            empty="No setting has been changed yet."
            rows={sets}
            rowKey={(set) => set.id}
            open={(set) => void navigate(`/configuration/changes/${set.id}`)}
            columns={[
              { name: 'Change', show: (set) => set.title },
              { name: 'By', show: author },
              { name: 'When', show: (set) => showDate(set.createdAt) },
              { name: 'Status', show: (set) => <SetTag set={set} /> },
              { name: 'Effect', show: (set) => set.effect?.note ?? '' },
            ]}
          />
        )}
      </Load>
    </Page>
  );
};

export const ChangePage = () => {
  const { id = '' } = useParams();
  const act = useChangeSetAction();
  const { name } = useSession();
  const button = (label: string, path: string, said: string, main = false) => (
    <button
      className={`button ${main ? 'main' : ''}`}
      disabled={act.isPending}
      onClick={() => act.mutate({ path: `${id}/${path}`, said })}
    >
      {label}
    </button>
  );
  return (
    <Load<ChangeSet> path={`/change-sets/${id}`}>
      {(set) => (
        <Page
          title={set.title}
          lead={`${author(set)}, ${showDate(set.createdAt)}${set.releasedBy ? `. Put live by ${set.releasedBy}` : ''}`}
          actions={
            <>
              <SetTag set={set} />
              {set.status === 'DRAFT' || set.status === 'TESTED'
                ? button('Test changes', 'test', 'Test finished', set.status === 'DRAFT')
                : null}
              {set.status === 'TESTED' && !(set.needsSecond && set.createdBy === name)
                ? button('Go live', 'release', 'Changes are live', true)
                : null}
              {set.status === 'LIVE'
                ? button('Undo', 'undo', 'Undone. Settings and pay are as they were')
                : null}
            </>
          }
        >
          <Problem error={act.error} />
          {set.status === 'TESTED' && set.needsSecond && set.createdBy === name ? (
            <p className="note hold">
              This changes who is paid what, so a colleague must put it live. Send them this page.
            </p>
          ) : null}
          {set.prompt ? <p className="note accent">Asked: {set.prompt}</p> : null}
          <Table
            label="Steps"
            empty="No steps yet."
            rows={set.descriptions.map((text, index) => ({ text, index }))}
            rowKey={(row) => String(row.index)}
            columns={[{ name: 'What changes', tall: true, show: (row) => row.text }]}
          />
          {set.effect ? <EffectNote effect={set.effect} /> : null}
        </Page>
      )}
    </Load>
  );
};

interface AuditRow {
  readonly id: number;
  readonly at: string;
  readonly actor: string;
  readonly via: string;
  readonly action: string;
  readonly summary: string;
}

export const HistoryPage = () => {
  const [search, setSearch] = useState('');
  return (
    <Page
      title="History"
      lead="Nobody can edit or delete this."
      actions={
        <input
          className="search"
          type="search"
          aria-label="Find in history"
          placeholder="Person or words"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      }
    >
      <Load<AuditRow[]> path={`/audit?search=${encodeURIComponent(search)}`}>
        {(rows) => (
          <Table
            label="History"
            empty="Nothing matches."
            rows={rows}
            rowKey={(row) => String(row.id)}
            columns={[
              { name: 'What', tall: true, show: (row) => spokenText(row.summary) },
              { name: 'Kind', show: (row) => words(row.action) },
              {
                name: 'Who',
                show: (row) => (row.via === 'AGENT' ? `${row.actor}, using the agent` : row.actor),
              },
              { name: 'When', show: (row) => showDate(row.at) },
            ]}
          />
        )}
      </Load>
    </Page>
  );
};
