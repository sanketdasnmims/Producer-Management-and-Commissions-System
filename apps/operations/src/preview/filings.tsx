import { type ProductLine, dec, formatMoney, sum } from '@pmc/domain';
import {
  Drawer,
  ExportLink,
  Field,
  type Configuration,
  LINE_NAMES,
  Load,
  MonthBars,
  Section,
  Money,
  Page,
  Pills,
  Problem,
  Table,
  Tag,
  plural,
  post,
  showDate,
  useAct,
  useToast,
  authorityName,
} from '@pmc/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { Link } from 'react-router';
import { SavedViews, useFilter } from '../lists.js';
import { Sim } from './parts.js';
import type { ProducerRow } from './producers.js';

export interface Filing {
  readonly id: string;
  readonly partyId: string;
  readonly partyName: string;
  readonly action: 'APPOINT' | 'RENEW' | 'END';
  readonly state: string;
  readonly lineOfAuthority: string;
  readonly status: 'DRAFT' | 'SUBMITTED' | 'ACCEPTED' | 'REJECTED';
  readonly reason: string | null;
  readonly fee: string | null;
  readonly dueOn: string | null;
  readonly tries: number;
  readonly submittedAt: string | null;
  readonly company: string | null;
}

const FILING = {
  DRAFT: ['Not sent', 'plain'],
  SUBMITTED: ['Waiting on state', 'wait'],
  ACCEPTED: ['Accepted', 'good'],
  REJECTED: ['Refused', 'bad'],
} as const;
const ACTIONS = { APPOINT: 'Appoint', RENEW: 'Renew', END: 'End' } as const;

const AUTHORITY_OF: Record<ProductLine, string> = {
  LIFE: 'LIFE',
  ANNUITY: 'LIFE',
  GROUP: 'HEALTH',
  PC: 'PROPERTY_CASUALTY',
};
export const AuthoritySelect = ({ line }: { readonly line?: ProductLine | undefined }) => (
  <Field label="For">
    <select name="lineOfAuthority" defaultValue={line ? AUTHORITY_OF[line] : 'LIFE'}>
      <option value="LIFE">Life and annuities</option>
      <option value="PROPERTY_CASUALTY">Property and casualty</option>
      <option value="HEALTH">Health and group</option>
    </select>
  </Field>
);

export const FilingTable = ({
  filings,
  named = true,
}: {
  readonly filings: Filing[];
  readonly named?: boolean;
}) => {
  const act = useAct();
  return (
    <>
      <Problem error={act.error} />
      <Table
        label="State filings"
        empty="Nothing here. Appoint a producer, and the request to the state shows here."
        rows={filings}
        rowKey={(row) => row.id}
        columns={[
          {
            name: 'Filing',
            show: (row) => `${ACTIONS[row.action]} in ${row.state}`,
          },
          ...(named
            ? [
                {
                  name: 'Producer',
                  show: (row: Filing) => (
                    <Link to={`/production/producers/${row.partyId}/compliance`}>
                      {row.partyName}
                    </Link>
                  ),
                },
              ]
            : []),
          { name: 'For', show: (row) => authorityName(row.lineOfAuthority) },
          ...(filings.some((row) => row.company)
            ? [{ name: 'Company', show: (row: Filing) => row.company }]
            : []),
          {
            name: 'Status',
            show: (row) => (
              <span className="stack tight">
                <Tag tone={FILING[row.status][1]}>{FILING[row.status][0]}</Tag>
                {row.reason ? <span className="quiet small">{row.reason}</span> : null}
              </span>
            ),
          },
          {
            name: 'File by',
            show: (row) => (row.status === 'ACCEPTED' ? '' : showDate(row.dueOn)),
          },
          { name: 'Fee', number: true, show: (row) => (row.fee ? <Money value={row.fee} /> : '') },
          {
            name: 'Action',
            show: (row) =>
              row.status === 'DRAFT' || row.status === 'REJECTED' ? (
                <span className="row">
                  <button
                    type="button"
                    className="link-button"
                    disabled={act.isPending}
                    onClick={() =>
                      act.mutate({ path: `/filings/${row.id}/submit`, said: 'Sent to the state' })
                    }
                  >
                    {row.status === 'DRAFT' ? 'Send' : 'Send again'}
                  </button>
                  <button
                    type="button"
                    className="link-button"
                    disabled={act.isPending}
                    onClick={() =>
                      act.mutate({
                        method: 'DELETE',
                        path: `/filings/${row.id}`,
                        said: 'Filing withdrawn',
                      })
                    }
                  >
                    Withdraw
                  </button>
                </span>
              ) : null,
          },
        ]}
      />
    </>
  );
};

type Show = 'OPEN' | 'SUBMITTED' | 'REJECTED' | 'ACCEPTED' | 'WAITING';
const SHOWS: readonly Show[] = ['OPEN', 'SUBMITTED', 'REJECTED', 'ACCEPTED', 'WAITING'];
const matches = (row: Filing, show: Show): boolean =>
  show === 'OPEN' ? row.status !== 'ACCEPTED' : row.status === show;

export const FilingsPage = () => {
  const [show, setShow] = useFilter<Show>('show', 'OPEN', SHOWS);
  const [appointing, setAppointing] = useState(false);
  return (
    <Page
      title="State filings"
      lead="Appointments, renewals and endings sent to each state."
      tags={<Sim />}
      actions={
        <button type="button" className="button main" onClick={() => setAppointing(true)}>
          Appoint producers
        </button>
      }
    >
      <Load<WaitingData> path="/appointments/waiting">
        {(waiting) => (
          <Load<Filing[]> path="/filings">
            {(filings) => (
              <>
                <div className="toolbar">
                  <Pills
                    label="Status"
                    value={show}
                    choose={setShow}
                    options={[
                      ...(
                        [
                          ['OPEN', 'Not finished'],
                          ['SUBMITTED', 'Waiting on state'],
                          ['REJECTED', 'Refused'],
                          ['ACCEPTED', 'Accepted'],
                        ] as const
                      ).map(([key, label]) => ({
                        key,
                        label,
                        count: filings.filter((row) => matches(row, key)).length,
                      })),
                      {
                        key: 'WAITING' as const,
                        label: 'Wait for first application',
                        count: waiting.rows.length,
                      },
                    ]}
                  />
                  <span className="push row">
                    <SavedViews />
                    <ExportLink href="/export/filings" />
                  </span>
                </div>
                {show === 'WAITING' ? (
                  <WaitingList data={waiting} />
                ) : (
                  <FilingTable filings={filings.filter((row) => matches(row, show))} />
                )}
              </>
            )}
          </Load>
        )}
      </Load>
      {appointing ? (
        <Load<ProducerRow[]> path="/producers">
          {(rows) => <BulkAppointDrawer producers={rows} close={() => setAppointing(false)} />}
        </Load>
      ) : null}
    </Page>
  );
};

interface BulkRow {
  readonly partyName: string;
  readonly state: string;
  readonly ok: boolean;
  readonly reason: string;
  readonly fee: string | null;
}

/** APT-11: shows what each filing would do and cost before anything is sent. */
export const BulkDrawer = ({
  title,
  button,
  ready,
  request,
  close,
  children,
}: {
  readonly title: string;
  readonly button: string;
  readonly ready: boolean;
  readonly request: () => object;
  readonly close: () => void;
  readonly children: ReactNode;
}) => {
  const client = useQueryClient();
  const toast = useToast();
  const [checked, setChecked] = useState<{ body: object; rows: BulkRow[] } | null>(null);
  const [sent, setSent] = useState(false);
  const run = useMutation({
    mutationFn: async (send: boolean) => {
      const body = send && checked ? checked.body : request();
      return {
        body,
        send,
        rows: await post<BulkRow[]>('/filings/bulk', { ...body, preview: !send }),
      };
    },
    onSuccess: async ({ body, rows, send }) => {
      setChecked({ body, rows });
      setSent(send);
      if (send) {
        toast(`${plural(rows.filter((row) => row.ok).length, 'filing')} done`);
        await client.invalidateQueries();
      }
    },
  });
  const good = checked?.rows.filter((row) => row.ok) ?? [];
  const fees = good.reduce((total, row) => total.plus(row.fee ?? 0), dec(0));
  return (
    <Drawer title={title} close={close} wide>
      {checked ? null : children}
      {checked ? (
        <Table
          label="What will happen"
          empty="Nobody was chosen."
          rows={checked.rows}
          rowKey={(row) => `${row.partyName}${row.state}`}
          columns={[
            { name: 'Producer', show: (row) => row.partyName },
            { name: 'State', show: (row) => row.state },
            {
              name: 'Result',
              show: (row) => (
                <Tag tone={row.ok ? 'good' : 'bad'}>
                  {row.ok ? (sent ? 'Done' : 'Ready') : 'Not possible'}
                </Tag>
              ),
            },
            { name: 'Detail', show: (row) => row.reason },
            {
              name: 'State fee',
              number: true,
              show: (row) => (row.fee ? <Money value={row.fee} /> : ''),
            },
          ]}
        />
      ) : null}
      <Problem error={run.error} />
      <div className="row">
        {!checked ? (
          <button
            type="button"
            className="button main"
            disabled={!ready || run.isPending}
            onClick={() => run.mutate(false)}
          >
            Check first
          </button>
        ) : sent ? null : (
          <>
            <button
              type="button"
              className="button main"
              disabled={good.length === 0 || run.isPending}
              onClick={() => run.mutate(true)}
            >
              {button} ({good.length})
            </button>
            <button type="button" className="button" onClick={() => setChecked(null)}>
              Change
            </button>
            {fees.isZero() ? null : (
              <span className="quiet">State fees: {formatMoney(fees.toFixed(2))}</span>
            )}
          </>
        )}
      </div>
    </Drawer>
  );
};

interface BatchRow {
  readonly partyId: string;
  readonly partyName: string;
  readonly state: string;
  readonly productLine: ProductLine;
  readonly group: 'NOW' | 'WAIT' | 'NO';
  readonly reason: string;
  readonly fee: string | null;
  readonly entityId: string | null;
  readonly company: string | null;
}
const feesOf = (rows: readonly BatchRow[]): string =>
  formatMoney(sum(rows.map((row) => row.fee ?? '0')).toFixed(2));

/** FIX-40: several states and lines at once, sorted into send now, wait and cannot. */
export const BulkAppointDrawer = ({
  producers,
  close,
}: {
  readonly producers: ProducerRow[];
  readonly close: () => void;
}) => {
  const client = useQueryClient();
  const toast = useToast();
  const active = producers.filter((row) => row.status === 'ACTIVE');
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [states, setStates] = useState('');
  const [lines, setLines] = useState<ReadonlySet<string>>(new Set(['LIFE']));
  const [entities, setEntities] = useState<ReadonlySet<string>>(new Set());
  const toggle = (
    set: ReadonlySet<string>,
    keep: (next: ReadonlySet<string>) => void,
    key: string,
  ): void => {
    const next = new Set(set);
    if (!next.delete(key)) next.add(key);
    keep(next);
  };
  const body = {
    partyIds: [...chosen],
    states: [
      ...new Set(
        states
          .toUpperCase()
          .split(/[\s,]+/)
          .filter(Boolean),
      ),
    ],
    lines: [...lines],
    ...(entities.size > 0 ? { entityIds: [...entities] } : {}),
  };
  const plan = useMutation({ mutationFn: () => post<BatchRow[]>('/appointments/plan', body) });
  const send = useMutation({
    mutationFn: () => post<{ sent: number; waiting: number }>('/appointments/send', body),
    onSuccess: async ({ sent, waiting }) => {
      toast(`${plural(sent, 'request')} sent, ${waiting} waiting for a first application`);
      close();
      await client.invalidateQueries();
    },
  });
  const rows = plan.data;
  const of = (group: BatchRow['group']): BatchRow[] =>
    (rows ?? []).filter((row) => row.group === group);
  const list = (title: string, about: string, group: BatchRow['group']) =>
    of(group).length === 0 ? null : (
      <section className="stack tight">
        <h3>
          {title} ({of(group).length})
        </h3>
        <p className="quiet small">{about}</p>
        <Table
          label={title}
          empty=""
          rows={of(group)}
          rowKey={(row) => `${row.partyId}${row.state}${row.productLine}${row.entityId}`}
          columns={[
            { name: 'Producer', show: (row) => row.partyName },
            { name: 'Where', show: (row) => `${LINE_NAMES[row.productLine]} in ${row.state}` },
            ...((rows ?? []).some((row) => row.company)
              ? [{ name: 'Company', show: (row: BatchRow) => row.company }]
              : []),
            { name: 'Why', show: (row) => row.reason },
            {
              name: 'Fee',
              number: true,
              show: (row) => (row.fee ? <Money value={row.fee} /> : ''),
            },
          ]}
        />
      </section>
    );
  if (rows)
    return (
      <Drawer title="Check before you send" close={close} wide>
        {list('Send now', 'The state needs these before the first sale.', 'NOW')}
        {list(
          'Wait for the first application',
          'Nothing is sent or paid until an application arrives. Then it goes by itself.',
          'WAIT',
        )}
        {list('Cannot be appointed', 'Fix the reason first.', 'NO')}
        <p>
          State fees now: <strong>{feesOf(of('NOW'))}</strong>. Fees not spent yet:{' '}
          <strong>{feesOf(of('WAIT'))}</strong>.
        </p>
        <Problem error={send.error} />
        <div className="row">
          <button
            type="button"
            className="button main"
            disabled={of('NOW').length === 0 || send.isPending}
            onClick={() => send.mutate()}
          >
            Send {plural(of('NOW').length, 'request')}
          </button>
          <button type="button" className="button" onClick={() => plan.reset()}>
            Change
          </button>
        </div>
      </Drawer>
    );
  return (
    <Drawer title="Appoint producers" close={close} wide>
      <Field label="States" hint="Two letters each, such as OH, TX.">
        <input value={states} onChange={(event) => setStates(event.target.value)} />
      </Field>
      <fieldset className="stack tight">
        <legend>
          <h3>Product lines</h3>
        </legend>
        <div className="row">
          {Object.entries(LINE_NAMES).map(([key, label]) => (
            <label key={key} className="check">
              <input
                type="checkbox"
                checked={lines.has(key)}
                onChange={() => toggle(lines, setLines, key)}
              />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
      <Load<Configuration> path="/configuration">
        {(config) =>
          config.entities.length > 1 ? (
            <fieldset className="stack tight">
              <legend>
                <h3>Companies</h3>
              </legend>
              <p className="quiet small">Choose none to appoint for every company that sells it.</p>
              <div className="row">
                {config.entities.map((item) => (
                  <label key={item.id} className="check">
                    <input
                      type="checkbox"
                      checked={entities.has(item.id)}
                      onChange={() => toggle(entities, setEntities, item.id)}
                    />
                    {item.name}
                  </label>
                ))}
              </div>
            </fieldset>
          ) : null
        }
      </Load>
      <div className="row between">
        <h3>Producers</h3>
        <button
          type="button"
          className="button text"
          onClick={() =>
            setChosen(
              chosen.size === active.length ? new Set() : new Set(active.map((row) => row.id)),
            )
          }
        >
          {chosen.size === active.length ? 'Choose none' : `Choose all ${active.length}`}
        </button>
      </div>
      <ul className="even" style={{ gap: '0.4rem' }}>
        {active.map((row) => (
          <li key={row.id}>
            <label className="check">
              <input
                type="checkbox"
                checked={chosen.has(row.id)}
                onChange={() => toggle(chosen, setChosen, row.id)}
              />
              {row.name}
            </label>
          </li>
        ))}
      </ul>
      <Problem error={plan.error} />
      <div>
        <button
          type="button"
          className="button main"
          disabled={
            chosen.size === 0 || body.states.length === 0 || lines.size === 0 || plan.isPending
          }
          onClick={() => plan.mutate()}
        >
          Check first
        </button>
      </div>
    </Drawer>
  );
};

interface WaitingRow {
  readonly partyId: string;
  readonly partyName: string;
  readonly state: string;
  readonly productLine: ProductLine;
  readonly since: string;
  readonly fee: string | null;
}

const saved = (row: WaitingData['avoided'][number] | undefined): string =>
  dec(row?.atOnce ?? 0)
    .minus(row?.spent ?? 0)
    .toFixed(2);

interface WaitingData {
  readonly rows: WaitingRow[];
  readonly feesHeld: string;
  readonly avoided: { readonly month: string; readonly atOnce: string; readonly spent: string }[];
}

/** Approved producers in states that appoint with the first application. */
const WaitingList = ({ data }: { readonly data: WaitingData }) => (
  <>
    {dec(saved(data.avoided.at(-1))).isZero() ? null : (
      <Section
        title="State fees avoided by waiting"
        icon="money"
        about={`${formatMoney(saved(data.avoided.at(-1)))} by now, since the first approval`}
      >
        <MonthBars
          label="Fees avoided by the end of each month"
          rows={data.avoided.map((row) => ({ month: row.month, amount: saved(row) }))}
        />
      </Section>
    )}
    <p className="note">
      These wait for a first application, which the policy system reports. Until then the state fees
      are not spent: <strong>{formatMoney(data.feesHeld)}</strong> so far.
    </p>
    <Table
      label="Waiting for a first application"
      empty="Nobody is waiting. Approve someone in a state that appoints with the first application, and they appear here."
      rows={data.rows}
      rowKey={(row) => `${row.partyId}${row.state}${row.productLine}`}
      columns={[
        {
          name: 'Producer',
          show: (row) => (
            <Link to={`/production/producers/${row.partyId}/compliance`}>{row.partyName}</Link>
          ),
        },
        { name: 'Where', show: (row) => `${LINE_NAMES[row.productLine]} in ${row.state}` },
        { name: 'Approved on', show: (row) => showDate(row.since) },
        {
          name: 'Fee not spent',
          number: true,
          show: (row) => (row.fee ? <Money value={row.fee} /> : ''),
        },
      ]}
    />
  </>
);
