import {
  Field,
  FormDrawer,
  Load,
  Page,
  Problem,
  Section,
  api,
  get,
  post,
  showDate,
  useAct,
  useSession,
} from '@pmc/ui';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { REPORTS } from './report-names.js';

export interface Layout {
  readonly source: string;
  readonly columns: readonly string[];
  readonly chart: 'NONE' | 'BARS' | 'MONTHS';
  readonly sort: string | null;
  readonly descending: boolean;
}
type Schedule = 'NONE' | 'WEEKLY' | 'MONTHLY';
export interface SavedReport {
  readonly id: string;
  readonly name: string;
  /** 'built' when somebody chose the columns. */
  readonly report: string;
  readonly layout: Layout | null;
  readonly filters: Readonly<Record<string, string | boolean>>;
  readonly period: string;
  readonly shared: boolean;
  readonly schedule: Schedule;
  readonly sendTo: readonly string[];
  readonly nextSendOn: string | null;
  readonly createdBy: string;
  readonly isMine: boolean;
}

const SCHEDULES: Record<Schedule, string> = {
  NONE: 'Do not send it',
  WEEKLY: 'Every week',
  MONTHLY: 'On the first day of every month',
};

export const layoutParams = (layout: Layout): Record<string, string> => ({
  source: layout.source,
  columns: layout.columns.join(','),
  chart: layout.chart,
  ...(layout.sort ? { sort: layout.sort, descending: layout.descending ? '1' : '0' } : {}),
});

/** A saved report opens the page it was made on, with everything chosen again. */
export const addressOf = (saved: SavedReport): string => {
  const params = new URLSearchParams({
    ...(saved.layout ? layoutParams(saved.layout) : {}),
    ...Object.fromEntries(
      Object.entries(saved.filters).map(([key, value]) => [
        key,
        value === true ? '1' : String(value),
      ]),
    ),
    ...(saved.period === 'DATES' ? {} : { period: saved.period }),
    saved: saved.id,
  });
  return `/production/reports/${saved.report === 'built' ? 'build' : saved.report}?${params.toString()}`;
};

interface What {
  readonly name: string;
  readonly report: string;
  readonly layout: Layout | null;
  readonly filters: Readonly<Record<string, string>>;
  readonly period: string;
}

const SaveDrawer = ({
  what,
  saved,
  close,
  opened,
}: {
  readonly what: What;
  /** Set when this changes a report that is already saved. */
  readonly saved: SavedReport | null;
  readonly close: () => void;
  readonly opened: (id: string) => void;
}) => {
  const user = useSession();
  const [shared, setShared] = useState(saved?.shared ?? true);
  const [schedule, setSchedule] = useState<Schedule>(saved?.schedule ?? 'NONE');
  return (
    <FormDrawer
      title={saved ? 'Change this report' : 'Save this report'}
      button={saved ? 'Save changes' : 'Save report'}
      close={close}
      save={async (form) => {
        const body = {
          name: form.text('name'),
          report: what.report,
          layout: what.layout,
          filters: what.filters,
          period: what.period || 'DATES',
          shared,
          schedule,
          sendTo: schedule === 'NONE' ? [] : form.data.getAll('sendTo').map(String),
        };
        if (saved) await api('PUT', `/reports/${saved.id}`, body);
        else opened((await post<{ id: string }>('/reports', body)).id);
        return 'Report saved';
      }}
    >
      <Field label="Name">
        <input
          name="name"
          required
          minLength={2}
          maxLength={80}
          defaultValue={saved?.name ?? what.name}
        />
      </Field>
      <Field label="Who can see it">
        <select
          value={shared ? 'ALL' : 'ME'}
          onChange={(event) => setShared(event.target.value === 'ALL')}
        >
          <option value="ALL">Everyone in Operations</option>
          <option value="ME">Only me</option>
        </select>
      </Field>
      <Field
        label="Send it by email"
        hint={
          schedule === 'NONE'
            ? undefined
            : 'The email has the totals. Opening the rows still needs a sign-in.'
        }
      >
        <select value={schedule} onChange={(event) => setSchedule(event.target.value as Schedule)}>
          {(Object.keys(SCHEDULES) as Schedule[]).map((key) => (
            <option key={key} value={key}>
              {SCHEDULES[key]}
            </option>
          ))}
        </select>
      </Field>
      {schedule !== 'NONE' && !what.period ? (
        <p className="note hold">
          This report is for set dates, so every email would say the same. Choose a period such as
          Last month first.
        </p>
      ) : null}
      {schedule === 'NONE' ? null : (
        <fieldset className="stack tight">
          <legend>Send it to</legend>
          <Load<{ id: string; name: string }[]> path="/colleagues">
            {(people) => (
              <>
                {people
                  .filter((person) => shared || person.id === user.id)
                  .map((person) => (
                    <label key={person.id} className="check">
                      <input
                        type="checkbox"
                        name="sendTo"
                        value={person.id}
                        defaultChecked={
                          saved && saved.sendTo.length > 0
                            ? saved.sendTo.includes(person.id)
                            : person.id === user.id
                        }
                      />
                      {person.name}
                    </label>
                  ))}
              </>
            )}
          </Load>
        </fieldset>
      )}
    </FormDrawer>
  );
};

/** Save, and once it is saved: change it, or save a copy. */
export const SaveButtons = (what: What) => {
  const [params, setParams] = useSearchParams();
  const id = params.get('saved');
  const [open, setOpen] = useState<'NEW' | 'CHANGE' | null>(null);
  const saved = useQuery({
    queryKey: [`/saved-reports/${id ?? ''}`],
    queryFn: () => get<SavedReport>(`/saved-reports/${id ?? ''}`),
    enabled: id !== null,
  }).data;
  return (
    <>
      {saved?.isMine ? (
        <button type="button" className="button" onClick={() => setOpen('CHANGE')}>
          Save changes
        </button>
      ) : null}
      <button type="button" className="button" onClick={() => setOpen('NEW')}>
        {saved ? 'Save a copy' : 'Save'}
      </button>
      {open ? (
        <SaveDrawer
          what={open === 'NEW' && saved ? { ...what, name: `${saved.name} copy` } : what}
          saved={open === 'CHANGE' ? (saved ?? null) : null}
          close={() => setOpen(null)}
          opened={(next) => {
            const copy = new URLSearchParams(params);
            copy.set('saved', next);
            setParams(copy, { replace: true });
          }}
        />
      ) : null}
    </>
  );
};

const about = (saved: SavedReport): string =>
  [
    saved.report === 'built' ? 'Built' : REPORTS[saved.report]?.[0],
    saved.shared ? `by ${saved.createdBy}` : 'only you see it',
    saved.nextSendOn ? `next email ${showDate(saved.nextSendOn)}` : '',
  ]
    .filter(Boolean)
    .join(', ');

export const ReportsPage = () => {
  const act = useAct();
  const navigate = useNavigate();
  return (
    <Page
      title="Reports"
      lead="Open a ready-made one, or choose your own columns and chart."
      actions={
        <>
          <Link className="button" to="/production/dashboards">
            Dashboards
          </Link>
          <button
            type="button"
            className="button main"
            onClick={() => void navigate('/production/reports/build')}
          >
            Build a report
          </button>
        </>
      }
    >
      <Problem error={act.error} />
      <Section title="Saved reports" icon="file">
        <Load<SavedReport[]> path="/reports">
          {(saved) =>
            saved.length === 0 ? (
              <p className="quiet">
                No saved reports yet. Build one, or open one below and save it.
              </p>
            ) : (
              <ul className="rows">
                {saved.map((row) => (
                  <li key={row.id}>
                    <Link className="grow" to={addressOf(row)}>
                      {row.name}
                    </Link>
                    <span className="quiet small">{about(row)}</span>
                    {row.isMine ? (
                      <button
                        type="button"
                        className="link-button"
                        aria-label={`Delete ${row.name}`}
                        onClick={() =>
                          act.mutate({
                            method: 'DELETE',
                            path: `/reports/${row.id}`,
                            said: 'Saved report deleted',
                          })
                        }
                      >
                        Delete
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )
          }
        </Load>
      </Section>
      <h2>Ready-made</h2>
      <div className="figures">
        {Object.entries(REPORTS).map(([key, [title, text]]) => (
          <Link key={key} className="figure" to={`/production/reports/${key}`}>
            <strong>{title}</strong>
            <span className="quiet">{text}</span>
          </Link>
        ))}
      </div>
    </Page>
  );
};
