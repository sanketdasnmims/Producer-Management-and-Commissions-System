import {
  ConfirmButton,
  Field,
  FormDrawer,
  Load,
  Page,
  Problem,
  Section,
  Tag,
  api,
  post,
  useAct,
} from '@pmc/ui';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { type BuiltReport, ReportChart } from './report-builder.js';
import { ReportTable } from './reports.js';
import { type SavedReport, addressOf } from './saved-reports.js';

interface Tile {
  readonly reportId: string;
  readonly wide: boolean;
}
interface Dashboard {
  readonly id: string;
  readonly name: string;
  readonly shared: boolean;
  readonly isMine: boolean;
  readonly createdBy: string | null;
  readonly tiles: readonly Tile[];
}
interface OpenDashboard extends Dashboard {
  readonly tiles: readonly (Tile & {
    readonly name: string | null;
    readonly report: (BuiltReport & { readonly dates: string }) | null;
  })[];
}

/** Which reports, in what order and how wide. The arrows work with a keyboard too. */
const TileList = ({
  reports,
  tiles,
  setTiles,
}: {
  readonly reports: readonly SavedReport[];
  readonly tiles: readonly Tile[];
  readonly setTiles: (tiles: readonly Tile[]) => void;
}) => {
  const move = (index: number, by: number): void => {
    const next = [...tiles];
    const [tile] = next.splice(index, 1);
    if (tile) next.splice(index + by, 0, tile);
    setTiles(next);
  };
  const free = reports.filter((report) => !tiles.some((tile) => tile.reportId === report.id));
  return (
    <fieldset className="stack tight">
      <legend>Reports on it</legend>
      {tiles.length === 0 ? <p className="quiet">None yet. Add one below.</p> : null}
      <ul className="rows">
        {tiles.map((tile, index) => {
          const name = reports.find((report) => report.id === tile.reportId)?.name ?? 'Not shared';
          return (
            <li key={tile.reportId}>
              <span className="grow">{name}</span>
              <label className="check">
                <input
                  type="checkbox"
                  aria-label={`${name}, full width`}
                  checked={tile.wide}
                  onChange={(event) =>
                    setTiles(
                      tiles.map((other) =>
                        other === tile ? { ...tile, wide: event.target.checked } : other,
                      ),
                    )
                  }
                />
                Full width
              </label>
              <button
                type="button"
                className="button small"
                aria-label={`Move ${name} up`}
                disabled={index === 0}
                onClick={() => move(index, -1)}
              >
                Up
              </button>
              <button
                type="button"
                className="button small"
                aria-label={`Remove ${name}`}
                onClick={() => setTiles(tiles.filter((other) => other !== tile))}
              >
                Remove
              </button>
            </li>
          );
        })}
      </ul>
      {free.length > 0 ? (
        <Field label="Add a report">
          <select
            value=""
            onChange={(event) =>
              setTiles([...tiles, { reportId: event.target.value, wide: false }])
            }
          >
            <option value="">Choose</option>
            {free.map((report) => (
              <option key={report.id} value={report.id}>
                {report.name}
              </option>
            ))}
          </select>
        </Field>
      ) : (
        <p className="quiet small">
          Every saved report is on it. Build and save another to add it.
        </p>
      )}
    </fieldset>
  );
};

const DashboardDrawer = ({
  reports,
  dashboard,
  close,
  saved,
}: {
  readonly reports: readonly SavedReport[];
  readonly dashboard: Dashboard | null;
  readonly close: () => void;
  readonly saved?: (id: string) => void;
}) => {
  const [tiles, setTiles] = useState<readonly Tile[]>(
    dashboard?.tiles.map(({ reportId, wide }) => ({ reportId, wide })) ?? [],
  );
  return (
    <FormDrawer
      title={dashboard ? 'Change this dashboard' : 'New dashboard'}
      button="Save dashboard"
      close={close}
      save={async (form) => {
        const body = { name: form.text('name'), shared: form.text('shared') === 'ALL', tiles };
        if (dashboard) await api('PUT', `/dashboards/${dashboard.id}`, body);
        else saved?.((await post<{ id: string }>('/dashboards', body)).id);
        return 'Dashboard saved';
      }}
    >
      <Field label="Name">
        <input name="name" required minLength={2} maxLength={80} defaultValue={dashboard?.name} />
      </Field>
      <Field label="Who can see it">
        <select name="shared" defaultValue={dashboard?.shared === false ? 'ME' : 'ALL'}>
          <option value="ALL">Everyone in Operations</option>
          <option value="ME">Only me</option>
        </select>
      </Field>
      <TileList reports={reports} tiles={tiles} setTiles={setTiles} />
    </FormDrawer>
  );
};

export const DashboardsPage = () => {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  return (
    <Load<SavedReport[]> path="/reports">
      {(reports) => (
        <Page
          title="Dashboards"
          lead="Saved reports together on one page."
          actions={
            <button type="button" className="button main" onClick={() => setOpen(true)}>
              New dashboard
            </button>
          }
        >
          <Load<Dashboard[]> path="/dashboards">
            {(rows) =>
              rows.length === 0 ? (
                <p className="empty">
                  No dashboard yet.
                  {reports.length === 0 ? (
                    <Link to="/production/reports/build">Build and save a report first</Link>
                  ) : null}
                </p>
              ) : (
                <ul className="rows">
                  {rows.map((row) => (
                    <li key={row.id}>
                      <Link className="grow" to={`/production/dashboards/${row.id}`}>
                        {row.name}
                      </Link>
                      <span className="quiet small">
                        {row.tiles.length} {row.tiles.length === 1 ? 'report' : 'reports'}
                        {row.createdBy ? `, by ${row.createdBy}` : ''}
                      </span>
                      {row.shared ? null : <Tag tone="plain">Only you</Tag>}
                    </li>
                  ))}
                </ul>
              )
            }
          </Load>
          {open ? (
            <DashboardDrawer
              reports={reports}
              dashboard={null}
              close={() => setOpen(false)}
              saved={(id) => void navigate(`/production/dashboards/${id}`)}
            />
          ) : null}
        </Page>
      )}
    </Load>
  );
};

/** Long tables stay on their own page. A tile shows the chart, or the first rows. */
const FEW = 8;
const TileCard = ({
  tile,
  saved,
}: {
  readonly tile: OpenDashboard['tiles'][number];
  readonly saved: SavedReport | undefined;
}) => (
  <Section
    title={tile.name ?? 'Not available'}
    about={tile.report?.dates}
    actions={
      saved ? (
        <Link to={addressOf(saved)} aria-label={`Open ${saved.name}`}>
          Open
        </Link>
      ) : undefined
    }
  >
    {tile.report === null ? (
      <p className="quiet">This report is no longer shared with you.</p>
    ) : tile.report.chart ? (
      <ReportChart chart={tile.report.chart} />
    ) : (
      <>
        <ReportTable report={{ ...tile.report, rows: tile.report.rows.slice(0, FEW) }} />
        {tile.report.rows.length > FEW ? (
          <p className="quiet small">
            The first {FEW} of {tile.report.rows.length} rows. The total counts all.
          </p>
        ) : null}
      </>
    )}
  </Section>
);

export const DashboardPage = () => {
  const { id = '' } = useParams();
  const [changing, setChanging] = useState(false);
  const navigate = useNavigate();
  const act = useAct(() => void navigate('/production/dashboards'));
  return (
    <Load<SavedReport[]> path="/reports">
      {(reports) => (
        <Load<OpenDashboard> path={`/dashboards/${id}`}>
          {(dashboard) => (
            <Page
              title={dashboard.name}
              back={{ to: '/production/dashboards', label: 'dashboards' }}
              actions={
                dashboard.isMine ? (
                  <>
                    <button type="button" className="button" onClick={() => setChanging(true)}>
                      Change
                    </button>
                    <ConfirmButton
                      label="Delete"
                      title="Delete this dashboard?"
                      confirm="Delete dashboard"
                      act={() =>
                        act.mutate({
                          method: 'DELETE',
                          path: `/dashboards/${id}`,
                          said: 'Dashboard deleted',
                        })
                      }
                    >
                      <p>The reports on it stay.</p>
                    </ConfirmButton>
                  </>
                ) : null
              }
            >
              <Problem error={act.error} />
              {dashboard.tiles.length === 0 ? (
                <p className="empty">Nothing on it yet. Choose Change to add saved reports.</p>
              ) : (
                <div className="tiles">
                  {dashboard.tiles.map((tile) => (
                    <div key={tile.reportId} className={tile.wide ? 'wide' : undefined}>
                      <TileCard
                        tile={tile}
                        saved={reports.find((report) => report.id === tile.reportId)}
                      />
                    </div>
                  ))}
                </div>
              )}
              {changing ? (
                <DashboardDrawer
                  reports={reports}
                  dashboard={dashboard}
                  close={() => setChanging(false)}
                />
              ) : null}
            </Page>
          )}
        </Load>
      )}
    </Load>
  );
};
