import {
  Field,
  FormValues,
  Load,
  Page,
  Pills,
  Problem,
  Section,
  Table,
  Tag,
  plural,
  post,
  showDate,
  useAct,
  useToast,
} from '@pmc/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Sim } from './parts.js';

type Kind = 'events' | 'policies';
const COLUMNS: Record<Kind, readonly [columns: string, sample: string]> = {
  events: [
    'event_id,policy_number,kind,date,amount,reason',
    'EV-1001,LF-20001,COLLECTED,2026-12-01,150.00,\nEV-1002,LF-20002,ENDED,2026-12-05,,LAPSED\n',
  ],
  policies: [
    'policy_number,product_code,state,customer,sale_date,effective_on,term_ends_on,annual_premium,monthly_premium,seller_npn',
    'LF-30001,TERM20,TX,Pat Example,2026-12-01,2026-12-01,2027-12-01,1200.00,100.00,10000001\n',
  ],
};

interface Format {
  readonly key: string;
  readonly name: string;
  readonly about: string;
  readonly needs: string | null;
}

interface Result {
  readonly saved: boolean;
  readonly good: number;
  readonly bad: number;
  readonly rows: {
    readonly line: number;
    readonly what: string;
    readonly ok: boolean;
    readonly result: string;
  }[];
}

/** TXN-9: a preview runs every row for real and takes it back, so it shows what saving would do. */
export const ImportPage = () => {
  const [kind, setKind] = useState<Kind>('events');
  const [format, setFormat] = useState('CSV');
  const [checked, setChecked] = useState<{ body: object; result: Result } | null>(null);
  const client = useQueryClient();
  const toast = useToast();
  const send = useMutation({
    mutationFn: async ({ body, save }: { body: object; save: boolean }) => ({
      body,
      result: await post<Result>(`/import/${kind}`, { ...body, save }),
    }),
    onSuccess: async (done) => {
      setChecked(done);
      if (!done.result.saved) return;
      toast(`${plural(done.result.good, 'row')} saved`);
      await client.invalidateQueries();
    },
  });
  const [columns, sample] = COLUMNS[kind];
  return (
    <Page
      title="Import a file"
      lead="Bring in policies, premium and changes. Nothing is saved until you have seen the result."
    >
      <Pills
        label="What is in the file"
        value={kind}
        choose={(next) => {
          setKind(next);
          setChecked(null);
        }}
        options={[
          { key: 'events', label: 'Premium and changes' },
          { key: 'policies', label: 'New policies' },
        ]}
      />
      <Section title="1. Choose the file" icon="file">
        <form
          key={kind}
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormValues(new FormData(event.currentTarget));
            void form.file().then(
              (body) => send.mutate({ body: { ...body, format }, save: false }),
              (failure: unknown) =>
                toast(failure instanceof Error ? failure.message : 'Choose a file.'),
            );
          }}
        >
          <Load<Format[]> path="/import/formats">
            {(formats) => {
              const chosen = formats.find((item) => item.key === format);
              return (
                <Field label="Format" hint={chosen?.about}>
                  <select value={format} onChange={(event) => setFormat(event.target.value)}>
                    {formats.map((item) => (
                      <option key={item.key} value={item.key} disabled={item.needs !== null}>
                        {item.name}
                        {item.needs ? ` (not yet: needs ${item.needs})` : ''}
                      </option>
                    ))}
                  </select>
                </Field>
              );
            }}
          </Load>
          <Field
            label="File"
            hint={
              format === 'CSV'
                ? `The first row holds these headings: ${columns}`
                : `Each line starts with ${kind === 'events' ? 'EVT' : 'POL'} and holds name=value parts with these names: ${columns}`
            }
          >
            <input name="file" type="file" accept=".csv,.txt" required />
          </Field>
          <div className="row">
            <button className="button main" disabled={send.isPending}>
              Check the file
            </button>
            <a
              className="button"
              download={`${kind}-sample.csv`}
              href={`data:text/csv;charset=utf-8,${encodeURIComponent(`${columns}\n${sample}`)}`}
            >
              Download a sample
            </a>
          </div>
        </form>
        <Problem error={send.error} />
      </Section>
      {checked ? (
        <Section
          title={checked.result.saved ? '2. Saved' : '2. Look at the result'}
          icon="tasks"
          about={`${checked.result.good} good, ${checked.result.bad} refused`}
          actions={
            checked.result.saved ? null : (
              <button
                type="button"
                className="button main"
                disabled={send.isPending || checked.result.good === 0}
                onClick={() => send.mutate({ body: checked.body, save: true })}
              >
                Save {plural(checked.result.good, 'good row')}
              </button>
            )
          }
        >
          <Table
            label="Rows"
            empty="No rows."
            rows={checked.result.rows}
            rowKey={(row) => String(row.line)}
            columns={[
              { name: 'Row', show: (row) => row.line },
              { name: 'What', show: (row) => row.what },
              {
                name: 'Status',
                show: (row) => (
                  <Tag tone={row.ok ? 'good' : 'bad'}>{row.ok ? 'Good' : 'Refused'}</Tag>
                ),
              },
              { name: 'Result', show: (row) => row.result },
            ]}
          />
        </Section>
      ) : null}
    </Page>
  );
};

export const DailyPage = () => {
  const run = useAct();
  return (
    <Page
      title="Daily checks"
      lead="Once a day: licenses are checked, state answers collected and expiry emails sent."
      tags={<Sim />}
      actions={
        <button
          type="button"
          className="button main"
          disabled={run.isPending}
          onClick={() => run.mutate({ path: '/daily', said: 'Checks finished' })}
        >
          {run.isPending ? 'Checking' : 'Run now'}
        </button>
      }
    >
      <Problem error={run.error} />
      <Load<{ ranOn: string; finishedAt: string; summary: string | null }[]> path="/daily">
        {(rows) => (
          <Table
            label="Daily checks"
            empty="No checks have run yet."
            rows={rows}
            rowKey={(row) => row.ranOn}
            columns={[
              { name: 'Day', show: (row) => showDate(row.ranOn) },
              { name: 'Result', show: (row) => row.summary },
            ]}
          />
        )}
      </Load>
    </Page>
  );
};
