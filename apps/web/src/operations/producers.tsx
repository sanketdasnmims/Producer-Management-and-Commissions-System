import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import type { Line, Producer } from '../types.js';
import { ClearanceMap } from '../ui/clearance.js';
import { LINE_NAMES, kindName, showDate, words } from '../ui/format.js';
import { Drawer, Ledger, Load, Money, Page, Section, Tag, Trace } from '../ui/ui.js';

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
          <Ledger
            label="Producers"
            empty="No producer matches."
            rows={rows}
            rowKey={(row) => row.id}
            open={(row) => void navigate(`/producers/${row.id}`)}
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

export const LineLedger = ({
  lines,
  showParty = false,
}: {
  readonly lines: Line[];
  readonly showParty?: boolean;
}) => {
  const [open, setOpen] = useState<Line | null>(null);
  return (
    <>
      <Ledger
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

export const ProducerPage = () => {
  const { id = '' } = useParams();
  return (
    <Load<Producer> path={`/producers/${id}`}>
      {(producer) => {
        const contract = producer.contracts[0];
        return (
          <Page
            title={producer.name}
            actions={
              <Tag tone={producer.status === 'ACTIVE' ? 'good' : 'wait'}>
                {words(producer.status)}
              </Tag>
            }
          >
            <dl className="facts">
              {[
                ['NPN', producer.npn],
                ['Email', producer.email],
                ['Level', contract?.level],
                [
                  'Advance',
                  contract
                    ? contract.advanceMonths > 0
                      ? `${contract.advanceMonths} months`
                      : 'None'
                    : null,
                ],
                ['Paid', words(producer.payFrequency)],
                [
                  'Bank account',
                  producer.bankLast4 ? `Ending ${producer.bankLast4}` : 'Not on file',
                ],
                [
                  'Under',
                  producer.uplines
                    .map(
                      (up) =>
                        `${up.name}${up.productLine ? ` (${LINE_NAMES[up.productLine as keyof typeof LINE_NAMES]})` : ''}`,
                    )
                    .join(', ') || 'No one',
                ],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd style={{ overflowWrap: 'anywhere' }}>{value ?? 'None'}</dd>
                </div>
              ))}
            </dl>
            <Section title="Where they can sell">
              <ClearanceMap cells={producer.clearance} />
            </Section>
            <Section title="Commission">
              <Load<Line[]> path={`/lines?partyId=${id}`}>
                {(lines) => <LineLedger lines={lines.slice(0, 40)} />}
              </Load>
            </Section>
            <div className="two">
              <Section title="Appointments">
                <Ledger
                  label="Appointments"
                  empty="No appointments."
                  rows={producer.appointments}
                  rowKey={(row) => row.id}
                  columns={[
                    { name: 'State', show: (row) => row.state },
                    { name: 'For', show: (row) => words(row.lineOfAuthority) },
                    {
                      name: 'Status',
                      show: (row) => (
                        <Tag tone={row.status === 'ACTIVE' ? 'good' : 'wait'}>
                          {words(row.status)}
                        </Tag>
                      ),
                    },
                    { name: 'From', show: (row) => showDate(row.effectiveFrom) },
                  ]}
                />
              </Section>
              <Section title="History">
                <ol className="stack">
                  {producer.timeline.length === 0 ? (
                    <li className="quiet">Nothing recorded yet.</li>
                  ) : null}
                  {producer.timeline.map((event, index) => (
                    <li key={index}>
                      {event.summary}
                      <br />
                      <span className="quiet small">
                        {event.via === 'AGENT' ? `${event.actor}, using the agent` : event.actor},{' '}
                        {showDate(event.at)}
                      </span>
                    </li>
                  ))}
                </ol>
              </Section>
            </div>
          </Page>
        );
      }}
    </Load>
  );
};
