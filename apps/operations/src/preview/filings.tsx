import { dec, formatMoney } from '@pmc/domain';
import {
  Drawer,
  ExportLink,
  Field,
  Load,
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
  words,
} from '@pmc/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { Link } from 'react-router';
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
}

const FILING = {
  DRAFT: ['Not sent', 'plain'],
  SUBMITTED: ['With the state', 'wait'],
  ACCEPTED: ['Accepted', 'good'],
  REJECTED: ['Refused', 'bad'],
} as const;
const ACTIONS = { APPOINT: 'Appoint', RENEW: 'Renew', END: 'End' } as const;

export const AuthoritySelect = () => (
  <Field label="For">
    <select name="lineOfAuthority">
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
        empty="No filings."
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
          { name: 'For', show: (row) => words(row.lineOfAuthority) },
          {
            name: 'Status',
            show: (row) => (
              <>
                <Tag tone={FILING[row.status][1]}>{FILING[row.status][0]}</Tag>
                {row.reason ? <div className="quiet small">{row.reason}</div> : null}
              </>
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

type Show = 'OPEN' | 'SUBMITTED' | 'REJECTED' | 'ACCEPTED';
const matches = (row: Filing, show: Show): boolean =>
  show === 'OPEN' ? row.status !== 'ACCEPTED' : row.status === show;

export const FilingsPage = () => {
  const [show, setShow] = useState<Show>('OPEN');
  return (
    <Page
      title="State filings"
      lead="Appointments, renewals and endings sent to each state."
      tags={<Sim />}
      actions={<ExportLink href="/export/filings" />}
    >
      <Load<Filing[]> path="/filings">
        {(filings) => (
          <>
            <Pills
              label="Status"
              value={show}
              choose={setShow}
              options={(
                [
                  ['OPEN', 'Not finished'],
                  ['SUBMITTED', 'With the state'],
                  ['REJECTED', 'Refused'],
                  ['ACCEPTED', 'Accepted'],
                ] as const
              ).map(([key, label]) => ({
                key,
                label,
                count: filings.filter((row) => matches(row, key)).length,
              }))}
            />
            <FilingTable filings={filings.filter((row) => matches(row, show))} />
          </>
        )}
      </Load>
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

export const BulkAppointDrawer = ({
  producers,
  close,
}: {
  readonly producers: ProducerRow[];
  readonly close: () => void;
}) => {
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [state, setState] = useState('');
  const [line, setLine] = useState('LIFE');
  const active = producers.filter((row) => row.status === 'ACTIVE');
  const toggle = (id: string): void => {
    const next = new Set(chosen);
    if (!next.delete(id)) next.add(id);
    setChosen(next);
  };
  return (
    <BulkDrawer
      title="Appoint many producers"
      button="Send filings"
      ready={chosen.size > 0 && state.length === 2}
      request={() => ({
        action: 'APPOINT',
        partyIds: [...chosen],
        state: state.toUpperCase(),
        lineOfAuthority: line,
      })}
      close={close}
    >
      <div className="form-grid">
        <Field label="State">
          <input maxLength={2} value={state} onChange={(event) => setState(event.target.value)} />
        </Field>
        <Field label="For">
          <select value={line} onChange={(event) => setLine(event.target.value)}>
            <option value="LIFE">Life and annuities</option>
            <option value="PROPERTY_CASUALTY">Property and casualty</option>
            <option value="HEALTH">Health and group</option>
          </select>
        </Field>
      </div>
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
              <input type="checkbox" checked={chosen.has(row.id)} onChange={() => toggle(row.id)} />
              {row.name}
            </label>
          </li>
        ))}
      </ul>
    </BulkDrawer>
  );
};
