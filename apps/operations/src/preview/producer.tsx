import {
  EducationDetail,
  ExtraContacts,
  type Advance,
  ClearanceMap,
  type Configuration,
  Details,
  LINE_NAMES,
  type Line,
  Load,
  Money,
  Page,
  type Payment,
  PaySplit,
  type Policy,
  PolicyTable,
  Problem,
  type Producer,
  type Progress,
  Goals,
  Pills,
  RankingTable,
  ScoreCard,
  Section,
  type Standing,
  StandingNote,
  StatementDrawer,
  type StoredDocument,
  Table,
  Tag,
  ActionMenu,
  Figure,
  MonthBars,
  Meters,
  plural,
  post,
  showDate,
  useAct,
  useToast,
  useLevelName,
  useSession,
  words,
  authorityName,
} from '@pmc/ui';
import { type ProductLine, type Score, formatMoney, spokenText } from '@pmc/domain';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { Link, NavLink, Navigate, useNavigate, useParams, useSearchParams } from 'react-router';
import { Tray } from '../configuration/draft.js';
import { EditButton, useNextMonth } from '../configuration/shared.js';
import { DebtDrawer } from './balances.js';
import { DocumentTable } from './credentials.js';
import { type Filing, FilingTable } from './filings.js';
import { LineTable, Notes, Sim, Changed } from './parts.js';
import { Agreements } from './agreements.js';
import { type Opened, ProducerDrawer, TAX_NAMES } from './producer-drawers.js';
import { StatusTag } from './producers.js';

interface TabProps {
  readonly producer: Producer;
  readonly open: (opened: Opened) => void;
}

interface ChainStep {
  readonly id: string;
  readonly name: string;
  readonly level: string | null;
  readonly since: string | null;
}
interface Hierarchy {
  readonly line: ProductLine;
  readonly plan: string | null;
  readonly from: string | null;
  readonly level: string | null;
  readonly advanceMonths: number;
  readonly uplineSince: string | null;
  readonly chain: ChainStep[];
}

/** From the top down to this producer, one step under the other. */
export const Ladder = ({ chain }: { readonly chain: readonly ChainStep[] }) => {
  const levelName = useLevelName();
  return (
    <ol className="ladder">
      {chain.map((step, index) => (
        <li key={step.id}>
          {index === chain.length - 1 ? (
            <strong>{step.name}</strong>
          ) : (
            <Link to={`/production/producers/${step.id}`}>{step.name}</Link>
          )}
          <span className="quiet small">{levelName(step.level) || 'No level'}</span>
        </li>
      ))}
    </ol>
  );
};

const Profile = ({ producer, open }: TabProps) => {
  const [contract] = producer.contracts;
  const levelName = useLevelName();
  const next = useNextMonth();
  const hold = useAct();
  const session = useSession();
  return (
    <div className="columns">
      <div>
        <Section
          title="Details"
          icon="people"
          actions={
            <button type="button" className="button" onClick={() => open({ kind: 'contact' })}>
              Change
            </button>
          }
        >
          <Details
            rows={[
              ['Type', producer.kind === 'PERSON' ? 'Person' : 'Agency'],
              ['NPN', producer.npn],
              ['Works with us since', showDate(producer.since)],
              ['Channel', words(producer.channel)],
              [
                producer.kind === 'PERSON' ? 'SSN' : 'Tax ID',
                producer.taxIdEnding ? (
                  <TaxId key="tax" id={producer.id} ending={producer.taxIdEnding} />
                ) : null,
              ],
              ...(producer.kind === 'PERSON'
                ? [['Birth date', showDate(producer.birthDate) || 'Not shown'] as const]
                : []),
              ['Email', producer.email],
              ['Phone', producer.phone],
              [
                'Address',
                [
                  producer.addressLine,
                  producer.city,
                  [producer.homeState, producer.postalCode].filter(Boolean).join(' '),
                ]
                  .filter(Boolean)
                  .join(', '),
              ],
              [
                'Best way to reach them',
                { EMAIL: 'Email', TEXT: 'Text message', MAIL: 'Post' }[producer.contactBy],
              ],
            ]}
          />
          <ExtraContacts path={`/producers/${producer.id}`} rows={producer.contacts} />
          {session.seesSensitive ? (
            <div>
              <button
                type="button"
                className="button text"
                onClick={() => open({ kind: 'identity' })}
              >
                Change {producer.kind === 'PERSON' ? 'SSN or birth date' : 'tax ID'}
              </button>
            </div>
          ) : null}
        </Section>
        {producer.conditions.some((item) => !item.met) ? (
          <div className="note hold stack tight">
            <strong>Approved with something still open</strong>
            <ul>
              {producer.conditions
                .filter((item) => !item.met)
                .map((item) => (
                  <li key={item.id}>
                    {item.label}, by {showDate(item.dueOn)}. After that day they cannot sell until
                    it is done.
                  </li>
                ))}
            </ul>
          </div>
        ) : null}
        {producer.endedOn ? (
          <div className="note hold row between">
            <span>
              {producer.status === 'TERMINATED' ? 'Contract ended' : 'Contract ends'}{' '}
              {showDate(producer.endedOn)}: {producer.endedReason}.{' '}
              {producer.renewalsEndOn ? 'Renewals stop that day.' : 'Renewals are still paid.'}
            </span>
            {producer.status === 'ACTIVE' ? (
              <button
                type="button"
                className="button"
                onClick={() =>
                  hold.mutate({
                    method: 'DELETE',
                    path: `/producers/${producer.id}/ending`,
                    said: 'The contract no longer ends',
                  })
                }
              >
                Cancel the ending
              </button>
            ) : null}
          </div>
        ) : null}
        <Section
          title="Contract"
          icon="file"
          actions={
            <button type="button" className="button" onClick={() => open({ kind: 'contract' })}>
              Change terms
            </button>
          }
        >
          {contract ? (
            <Details
              rows={[
                ['Level', levelName(contract.level)],
                ['Since', showDate(contract.effectiveFrom)],
                ['Ends', showDate(contract.effectiveTo)],
                [
                  'Commission paid early',
                  contract.advanceMonths > 0 ? plural(contract.advanceMonths, 'month') : 'None',
                ],
                [
                  'Most paid early',
                  contract.advanceCap
                    ? `${formatMoney(contract.advanceCap)} in ${plural(contract.advanceCapMonths, 'month')}`
                    : 'No limit',
                ],
                ['Most recovered from other pay', `${Number(contract.recoveryPct)}%`],
              ]}
            />
          ) : (
            <p className="quiet">No contract yet.</p>
          )}
        </Section>
        <Load<Configuration> path="/configuration">
          {(config) => (
            <Section
              title="Commission plans"
              actions={
                config.plans[0] ? (
                  <EditButton
                    anchor="assign"
                    change={{
                      type: 'ASSIGN_PLAN',
                      partyId: producer.id,
                      partyName: producer.name,
                      productLine: 'LIFE',
                      planCode: '',
                      plans: config.plans.map(({ code, name }) => ({ code, name })),
                      effectiveFrom: next,
                    }}
                  >
                    Set a plan
                  </EditButton>
                ) : null
              }
            >
              <Table
                label="Commission plans"
                empty="No plan yet. A sale must name one."
                rows={config.assignments.filter(
                  (item) => item.partyId === producer.id && item.effectiveTo === null,
                )}
                rowKey={(item) => item.id}
                columns={[
                  { name: 'For', show: (item) => LINE_NAMES[item.productLine] },
                  {
                    name: 'Plan',
                    show: (item) => config.plans.find((plan) => plan.code === item.planCode)?.name,
                  },
                  { name: 'From', show: (item) => showDate(item.effectiveFrom) },
                ]}
              />
            </Section>
          )}
        </Load>{' '}
      </div>
      <div>
        <Section title="Who is above them" icon="tree">
          <Load<Hierarchy[]> path={`/producers/${producer.id}/hierarchies`}>
            {([first]) => (first ? <Ladder chain={first.chain} /> : <p>No one.</p>)}
          </Load>
          <Link to={`/production/producers/${producer.id}/hierarchies`}>Every line and date</Link>
        </Section>
        <Section title="Pay" icon="money">
          <Details
            rows={[
              ['Paid', words(producer.payFrequency)],
              ['Bank account', producer.bankLast4 ? `Ending ${producer.bankLast4}` : 'Not on file'],
              ['Changed on', showDate(producer.bankChangedOn)],
              ['Advances owed', <Money key="owed" value={producer.owed} />],
              ['Tax', TAX_NAMES[producer.taxTreatment]],
            ]}
          />
          {producer.payHold ? (
            <div className="note hold stack tight">
              <p>All pay is on hold: {producer.payHold}</p>
              <Problem error={hold.error} />
              <div>
                <button
                  type="button"
                  className="button"
                  disabled={hold.isPending}
                  onClick={() =>
                    hold.mutate({
                      method: 'PUT',
                      path: `/producers/${producer.id}/pay-hold`,
                      body: { reason: null },
                      said: 'Hold released',
                    })
                  }
                >
                  Release the hold
                </button>
              </div>
            </div>
          ) : null}
          <div className="row">
            <button type="button" className="button" onClick={() => open({ kind: 'bank' })}>
              Change bank
            </button>
            <button type="button" className="button" onClick={() => open({ kind: 'tax' })}>
              Change tax treatment
            </button>
            {producer.payHold ? null : (
              <button type="button" className="button" onClick={() => open({ kind: 'hold' })}>
                Hold pay
              </button>
            )}
          </div>
        </Section>
        <PaySplit path={`/producers/${producer.id}`} person={producer} />
        <Agreements id={producer.id} />
      </div>
    </div>
  );
};

const CHECKED: Record<string, string> = {
  CLEAR: 'Clear',
  REVIEW: 'In review',
  FAILED: 'Not clear',
  PENDING: 'Not done',
};
const RESULT: Record<string, 'good' | 'wait' | 'bad'> = { CLEAR: 'good', FAILED: 'bad' };

/** FIX-05: four digits, and the rest only for those allowed. Each look is in History. */
const TaxId = ({ id, ending }: { readonly id: string; readonly ending: string }) => {
  const { seesSensitive } = useSession();
  const look = useMutation({
    mutationFn: () => post<{ taxId: string }>(`/producers/${id}/tax-id`),
  });
  if (look.data) return look.data.taxId;
  return (
    <span className="row">
      Ending {ending}
      {seesSensitive ? (
        <button
          type="button"
          className="link-button"
          disabled={look.isPending}
          onClick={() => look.mutate()}
        >
          Show it
        </button>
      ) : null}
    </span>
  );
};

/** FIX-33: asks the training provider by NPN. */
const TrainingLookUp = ({ id }: { readonly id: string }) => {
  const client = useQueryClient();
  const toast = useToast();
  const look = useMutation({
    mutationFn: () => post<{ added: number }>(`/producers/${id}/training/look-up`),
    onSuccess: async ({ added }) => {
      toast(added > 0 ? `${plural(added, 'course')} confirmed` : 'The provider has nothing new');
      await client.invalidateQueries();
    },
  });
  return (
    <button
      type="button"
      className="button"
      disabled={look.isPending}
      onClick={() => look.mutate()}
    >
      Check with provider
    </button>
  );
};

const FIX: Partial<Record<string, 'authority' | 'appoint' | 'training' | 'document' | 'contract'>> =
  {
    AUTHORITY: 'authority',
    APPOINTMENT: 'appoint',
    TRAINING: 'training',
    INSURANCE: 'document',
    CONTRACT: 'contract',
  };
const FIX_LABELS = {
  authority: 'Approve',
  appoint: 'Appoint',
  training: 'Add the training',
  document: 'Add the certificate',
  contract: 'Set the contract',
} as const;

const Compliance = ({ producer, open }: TabProps) => {
  const sync = useAct();
  const { today, tenant } = useSession();
  return (
    <>
      <div className="note row between">
        <span>
          {producer.syncProblem ? (
            <>
              <Tag tone="bad">Last check failed</Tag> {producer.syncProblem}
            </>
          ) : (
            <>Licenses last checked {producer.syncedAt ? showDate(producer.syncedAt) : 'never'}.</>
          )}{' '}
          <Sim />
        </span>
        <span className="row">
          {tenant.usesSampleData ? (
            <button type="button" className="button" onClick={() => open({ kind: 'simulate' })}>
              Open simulator
            </button>
          ) : null}
          <button
            type="button"
            className="button"
            disabled={sync.isPending}
            onClick={() =>
              sync.mutate({ path: `/producers/${producer.id}/sync`, said: 'Licenses checked' })
            }
          >
            Check now
          </button>
        </span>
      </div>
      <Problem error={sync.error} />
      <Section title="Where they can sell" icon="shield">
        <ClearanceMap
          cells={producer.clearance}
          fix={(cell, code) => {
            const kind = FIX[code];
            return kind ? (
              <button
                type="button"
                className="button small"
                onClick={() => open({ kind, state: cell.state, line: cell.productLine })}
              >
                {FIX_LABELS[kind]}
              </button>
            ) : null;
          }}
          ask={(cell) => (
            <button
              type="button"
              className="button small"
              onClick={() => open({ kind: 'authority', state: cell.state, line: cell.productLine })}
            >
              Approve
            </button>
          )}
        />
      </Section>
      <Section
        title="Appointments"
        icon="file"
        actions={
          <button type="button" className="button" onClick={() => open({ kind: 'appoint' })}>
            Appoint in a state
          </button>
        }
      >
        <Table
          label="Appointments"
          empty="No appointments."
          rows={producer.appointments}
          rowKey={(row) => row.id}
          columns={[
            { name: 'State', show: (row) => row.state },
            { name: 'For', show: (row) => authorityName(row.lineOfAuthority) },
            {
              name: 'Status',
              show: (row) => (
                <Tag tone={row.status === 'ACTIVE' ? 'good' : 'plain'}>{words(row.status)}</Tag>
              ),
            },
            { name: 'From', show: (row) => showDate(row.effectiveFrom) },
            { name: 'Renews', show: (row) => showDate(row.renewsOn) },
            {
              name: 'Action',
              show: (row) =>
                row.status === 'ACTIVE' ? (
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => open({ kind: 'end', id: row.id, state: row.state })}
                  >
                    End {row.state}
                  </button>
                ) : null,
            },
          ]}
        />
      </Section>
      <div className="even">
        <Section title="Licenses" icon="file">
          <Table
            label="Licenses"
            empty="No license on file."
            rows={producer.licenses}
            rowKey={(row) => row.id}
            columns={[
              { name: 'State', show: (row) => row.state },
              { name: 'For', show: (row) => authorityName(row.lineOfAuthority) },
              {
                name: 'Status',
                show: (row) =>
                  row.status === 'ACTIVE' && row.expiresOn >= today ? (
                    <Tag tone="good">Active</Tag>
                  ) : (
                    <Tag tone="bad">Lapsed</Tag>
                  ),
              },
              { name: 'Ends', show: (row) => showDate(row.expiresOn) },
            ]}
          />
        </Section>
        <Section
          title="Checks and training"
          icon="tasks"
          actions={
            <div className="row">
              <TrainingLookUp id={producer.id} />
              <button type="button" className="button" onClick={() => open({ kind: 'training' })}>
                Add training
              </button>
            </div>
          }
        >
          <Table
            label="Checks and training"
            empty="Nothing on file."
            rows={[
              ...producer.checks.map((check) => ({
                key: check.kind,
                name: { BACKGROUND: 'Background', SANCTIONS: 'Sanctions', INSURANCE: 'E&O cover' }[
                  check.kind
                ],
                tone: RESULT[check.result] ?? 'wait',
                status: CHECKED[check.result] ?? words(check.result),
                detail: check.expiresOn ? `Until ${showDate(check.expiresOn)}` : check.detail,
              })),
              ...producer.training.map((course) => ({
                key: course.id,
                name: course.course,
                tone: course.verified ? ('good' as const) : ('wait' as const),
                status: course.verified ? 'Verified' : 'To check',
                detail: [
                  course.provider,
                  `finished ${showDate(course.completedOn)}`,
                  course.source ? `confirmed by ${course.source}` : '',
                ]
                  .filter(Boolean)
                  .join(', '),
              })),
            ]}
            rowKey={(row) => row.key}
            columns={[
              { name: 'What', show: (row) => row.name },
              { name: 'Result', show: (row) => <Tag tone={row.tone}>{row.status}</Tag> },
              { name: 'Detail', tall: true, show: (row) => row.detail },
            ]}
          />
        </Section>
        <Section
          title="Education"
          icon="book"
          actions={
            <button type="button" className="button" onClick={() => open({ kind: 'education' })}>
              Add a course
            </button>
          }
        >
          <EducationDetail rows={producer.education} courses={producer.courses} />
        </Section>
        <Section title="State filings" icon="mail" about={<Sim />}>
          <Load<Filing[]> path={`/filings?partyId=${producer.id}`}>
            {(filings) => <FilingTable filings={filings} named={false} />}
          </Load>
        </Section>
      </div>
    </>
  );
};

const Hierarchies = ({ producer }: TabProps) => {
  const { today } = useSession();
  const levelName = useLevelName();
  const [date, setDate] = useState(today);
  return (
    <>
      <div className="row between">
        <label className="row">
          <strong>As it stood on</strong>
          <input
            className="search"
            type="date"
            value={date}
            onChange={(event) => event.target.value && setDate(event.target.value)}
          />
        </label>
        <Link className="button" to="/production/hierarchy">
          Move in the hierarchy
        </Link>
      </div>
      <Load<Hierarchy[]> path={`/producers/${producer.id}/hierarchies?date=${date}`}>
        {(cards) => (
          <div className="even">
            {cards.map((card) => (
              <Section key={card.line} title={LINE_NAMES[card.line]} icon="tree">
                <Details
                  rows={[
                    ['Commission plan', card.plan],
                    ['On this plan since', showDate(card.from)],
                    ['Level', levelName(card.level)],
                    [
                      'Paid early',
                      card.advanceMonths > 0 ? plural(card.advanceMonths, 'month') : 'No',
                    ],
                    ['Under this upline since', showDate(card.uplineSince)],
                  ]}
                />
                <Ladder chain={card.chain} />
              </Section>
            ))}
          </div>
        )}
      </Load>
    </>
  );
};

interface Pay {
  readonly next: { readonly amount: string; readonly date: string; readonly held: string };
  readonly payments: Payment[];
  readonly standings: Standing[];
}

const Statements = ({ id }: { readonly id: string }) => {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Load<Pay> path={`/producers/${id}/pay`}>
      {({ next, payments }) => (
        <>
          <div className="figures">
            <Figure
              label="Next payment"
              value={<Money value={next.amount} />}
              note={`around ${showDate(next.date)}`}
            />
            <Figure
              label="Held"
              value={<Money value={next.held} />}
              note="until the reason is fixed"
            />
          </div>
          <Table
            label="Statements"
            empty="Nothing has been paid yet."
            rows={payments}
            rowKey={(row) => row.id}
            open={(row) => setOpen(row.id)}
            columns={[
              { name: 'Period to', show: (row) => showDate(row.periodEnd) },
              {
                name: 'Opening',
                number: true,
                show: (row) => <Money value={row.openingBalance} />,
              },
              { name: 'Activity', number: true, show: (row) => <Money value={row.activity} /> },
              {
                name: 'Carried forward',
                number: true,
                show: (row) => <Money value={row.closingBalance} />,
              },
              {
                name: 'Net pay',
                number: true,
                show: (row) => (
                  <strong>
                    <Money value={row.paid} />
                  </strong>
                ),
              },
            ]}
          />
          {open ? (
            <StatementDrawer path={`/statements/${open}`} close={() => setOpen(null)} />
          ) : null}
        </>
      )}
    </Load>
  );
};

const Advances = ({ id }: { readonly id: string }) => {
  const [open, setOpen] = useState<Advance | null>(null);
  return (
    <Load<Advance[]> path={`/advances?partyId=${id}`}>
      {(advances) => (
        <>
          <Table
            label="Advances"
            empty="No advances."
            rows={advances}
            rowKey={(row) => row.id}
            open={setOpen}
            columns={[
              { name: 'Policy', show: (row) => row.policyNumber },
              {
                name: 'Policy is',
                show: (row) => (
                  <Tag tone={row.policyStatus === 'ENDED' ? 'bad' : 'good'}>
                    {row.policyStatus === 'ENDED' ? 'Ended' : 'In force'}
                  </Tag>
                ),
              },
              { name: 'Paid early', number: true, show: (row) => <Money value={row.advanced} /> },
              { name: 'Earned back', number: true, show: (row) => <Money value={row.repaid} /> },
              { name: 'Recovered', number: true, show: (row) => <Money value={row.recovered} /> },
              { name: 'Still owed', number: true, show: (row) => <Money value={row.balance} /> },
            ]}
          />
          {open ? <DebtDrawer advance={open} close={() => setOpen(null)} /> : null}
        </>
      )}
    </Load>
  );
};

const PAY = {
  statements: 'Statements',
  lines: 'Commission lines',
  advances: 'Advances',
  bonuses: 'Bonuses',
} as const;

const Compensation = ({ producer }: TabProps) => {
  const { sub = 'statements' } = useParams();
  const { id } = producer;
  return (
    <>
      <nav className="sub-tabs" aria-label="Compensation">
        {Object.entries(PAY).map(([key, label]) => (
          <NavLink key={key} to={`/production/producers/${id}/pay/${key}`}>
            {label}
          </NavLink>
        ))}
      </nav>
      {sub === 'statements' ? <Statements id={id} /> : null}
      {sub === 'lines' ? (
        <Load<Line[]> path={`/lines?partyId=${id}`}>{(lines) => <LineTable lines={lines} />}</Load>
      ) : null}
      {sub === 'advances' ? <Advances id={id} /> : null}
      {sub === 'bonuses' ? (
        <Load<Pay> path={`/producers/${id}/pay`}>
          {({ standings }) =>
            standings.length === 0 ? (
              <p className="note quiet">No bonus program is open now.</p>
            ) : (
              <div className="even">
                {standings.map((standing) => (
                  <Section key={standing.program.id} title={standing.program.name}>
                    <StandingNote standing={standing} named={false} />
                  </Section>
                ))}
              </div>
            )
          }
        </Load>
      ) : null}
    </>
  );
};

interface Compared {
  readonly value: string;
  readonly change: string | null;
}
interface Scorecard {
  readonly teamSize: number;
  readonly withTeam: boolean;
  readonly score: Score;
  readonly premium: Compared;
  readonly policies: Compared;
  readonly earned: Compared;
  readonly persistency: string | null;
  readonly chargebacks: string;
  readonly debt: string;
  readonly months: {
    readonly month: string;
    readonly premium: string;
    readonly policies: number;
    readonly earned: string;
    readonly advanced: string;
  }[];
  readonly byLine: { readonly line: ProductLine; readonly amount: string }[];
}

const Insights = ({ producer }: TabProps) => {
  // An agency sells through its team, so its own sales alone would say little.
  const [who, setWho] = useState<'OWN' | 'TEAM'>(producer.kind === 'BUSINESS' ? 'TEAM' : 'OWN');
  return (
    <>
      <Figures producer={producer} who={who} setWho={setWho} />
      <Load<Progress> path={`/producers/${producer.id}/progress`}>
        {(progress) => (
          <div className="even">
            <Goals path={`/producers/${producer.id}`} progress={progress} />
            {progress.rankingOn ? <RankingTable progress={progress} you={producer.name} /> : null}
          </div>
        )}
      </Load>
    </>
  );
};

const Figures = ({
  producer,
  who,
  setWho,
}: Pick<TabProps, 'producer'> & {
  readonly who: 'OWN' | 'TEAM';
  readonly setWho: (who: 'OWN' | 'TEAM') => void;
}) => (
  <Load<Scorecard> path={`/producers/${producer.id}/scorecard?team=${who === 'TEAM' ? '1' : '0'}`}>
    {(card) => (
      <>
        {card.teamSize > 0 ? (
          <Pills
            label="Whose sales"
            value={who}
            choose={setWho}
            options={[
              { key: 'OWN', label: 'Own sales' },
              { key: 'TEAM', label: `With team of ${card.teamSize}` },
            ]}
          />
        ) : null}
        <div className="figures">
          <Figure
            label="Premium sold, 12 months"
            value={<Money value={card.premium.value} />}
            change={card.premium.change}
            note={card.premium.change ? 'on the year before' : 'no sales the year before'}
          />
          <Figure
            label="Policies sold, 12 months"
            value={card.policies.value}
            change={card.policies.change}
            note={card.policies.change ? 'on the year before' : 'no sales the year before'}
          />
          <Figure
            label="Commission earned, 12 months"
            value={<Money value={card.earned.value} />}
            change={card.earned.change}
            note={card.earned.change ? 'on the year before' : 'none the year before'}
          />
          <Figure
            label="13-month persistency"
            value={card.persistency ? `${card.persistency}%` : '–'}
            note={card.persistency ? 'of premium lasted 13 months' : 'too early to measure'}
          />
          <Figure
            label="Chargebacks, 12 months"
            value={<Money value={card.chargebacks} />}
            note="taken back"
          />
          <Figure label="Advances owed" value={<Money value={card.debt} />} note="today" />
        </div>
        <ScoreCard score={card.score} withTeam={card.withTeam} />
        <div className="even">
          <Section title="Premium sold each month" icon="chart">
            <MonthBars
              label="Premium sold each month"
              rows={card.months.map((row) => ({ month: row.month, amount: row.premium }))}
            />
          </Section>
          <Section title="Commission earned each month" icon="chart">
            <MonthBars
              label="Commission earned each month"
              rows={card.months.map((row) => ({ month: row.month, amount: row.earned }))}
            />
          </Section>
        </div>
        <Section title="Premium by line, 12 months">
          {card.byLine.length === 0 ? (
            <p className="quiet">No sales in this time.</p>
          ) : (
            <Meters
              rows={card.byLine.map((row) => ({
                label: LINE_NAMES[row.line],
                value: Number(row.amount),
                text: formatMoney(row.amount),
              }))}
            />
          )}
        </Section>
      </>
    )}
  </Load>
);

const Policies = ({ producer }: TabProps) => {
  const navigate = useNavigate();
  return (
    <Load<Policy[]> path={`/policies?partyId=${producer.id}`}>
      {(policies) => (
        <PolicyTable
          policies={policies}
          open={(policy) => void navigate(`/production/policies/${policy.id}`)}
        />
      )}
    </Load>
  );
};

const Activity = ({ producer }: TabProps) => (
  <Table
    label="Activity"
    empty="Nothing recorded yet."
    rows={producer.timeline.map((event, index) => ({ ...event, index }))}
    rowKey={(event) => String(event.index)}
    columns={[
      {
        name: 'What',
        tall: true,
        show: (event) => (
          <>
            {spokenText(event.summary)}
            <Changed before={event.before} after={event.after} />
          </>
        ),
      },
      { name: 'Kind', show: (event) => words(event.action) },
      {
        name: 'Who',
        show: (event) => (event.via === 'AGENT' ? `${event.actor}, using the agent` : event.actor),
      },
      { name: 'When', show: (event) => showDate(event.at) },
    ]}
  />
);

interface Message {
  readonly id: string;
  readonly recipient: string;
  readonly subject: string;
  readonly body: string;
  readonly simulated: boolean;
  readonly status: 'SENT' | 'WAITING';
  readonly sentBy: string;
  readonly sentAt: string;
}

const Messages = ({ producer, open }: TabProps) => (
  <Section
    title="Emails"
    icon="mail"
    actions={
      <button type="button" className="button" onClick={() => open({ kind: 'message' })}>
        Write an email
      </button>
    }
  >
    <Load<Message[]> path={`/producers/${producer.id}/messages`}>
      {(messages) =>
        messages.length === 0 ? (
          <p className="quiet">No emails yet.</p>
        ) : (
          <ul className="rows">
            {messages.map((message) => (
              <li key={message.id}>
                <details className="grow">
                  <summary>
                    <strong>{message.subject}</strong>
                  </summary>
                  <p style={{ whiteSpace: 'pre-wrap', marginTop: '0.5rem' }}>{message.body}</p>
                </details>
                <span className="quiet small">
                  {message.sentBy} to {message.recipient}, {showDate(message.sentAt)}
                </span>
                {message.status === 'WAITING' ? <Tag tone="wait">Waiting to be sent</Tag> : null}
                {message.simulated ? <Sim /> : null}
              </li>
            ))}
          </ul>
        )
      }
    </Load>
  </Section>
);

interface WorkflowRun {
  readonly id: string;
  readonly name: string;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly steps: readonly {
    readonly id: string;
    readonly label: string;
    readonly status: 'WAITING' | 'OPEN' | 'DONE' | 'SKIPPED';
    readonly owner: string | null;
    readonly dueOn: string | null;
    readonly note: string;
    readonly doneBy: string | null;
  }[];
}
const STEP_SHOWN = {
  WAITING: ['Waits its turn', 'plain'],
  OPEN: ['Open', 'wait'],
  DONE: ['Done', 'good'],
  SKIPPED: ['Not needed', 'plain'],
} as const;

/** FIX-14: the carrier's own steps for this producer, with who has each and when it is due. */
const WorkflowRuns = ({ id }: { readonly id: string }) => (
  <Load<WorkflowRun[]> path={`/producers/${id}/workflows`}>
    {(runs) =>
      runs.length === 0 ? null : (
        <Section title="Workflows" icon="tasks">
          {runs.map((run) => (
            <details key={run.id} open={run.finishedAt === null}>
              <summary>
                <strong>{run.name}</strong>{' '}
                <span className="quiet small">
                  {run.finishedAt
                    ? `finished ${showDate(run.finishedAt)}`
                    : `started ${showDate(run.startedAt)}`}
                </span>
              </summary>
              <ul className="rows">
                {run.steps.map((step) => (
                  <li key={step.id}>
                    <div className="grow">
                      {step.label}
                      <p className="quiet small">
                        {step.status === 'OPEN'
                          ? `${step.owner ?? 'No one yet'}, due ${showDate(step.dueOn)}`
                          : step.status === 'DONE'
                            ? `${step.doneBy ?? ''}${step.note ? `: ${step.note}` : ''}`
                            : step.note}
                      </p>
                    </div>
                    <Tag tone={STEP_SHOWN[step.status][1]}>{STEP_SHOWN[step.status][0]}</Tag>
                  </li>
                ))}
              </ul>
            </details>
          ))}
        </Section>
      )
    }
  </Load>
);

const Talk = (props: TabProps) => (
  <>
    <WorkflowRuns id={props.producer.id} />
    <div className="even">
      <Section title="Notes" icon="note" about="Only colleagues see these.">
        <Notes type="party" id={props.producer.id} />
      </Section>
      <Messages {...props} />
    </div>
    <Section title="History" icon="data" about="Nobody can edit or delete this.">
      <Activity {...props} />
    </Section>
  </>
);

type Tab = readonly [label: string, show: (props: TabProps) => ReactNode];
const DOCUMENTS_TAB: Tab = [
  'Documents',
  ({ producer, open }) => (
    <Section
      title="Documents"
      icon="file"
      actions={
        <button type="button" className="button" onClick={() => open({ kind: 'document' })}>
          Add a document
        </button>
      }
    >
      <Load<StoredDocument[]> path={`/documents?partyId=${producer.id}`}>
        {(documents) => <DocumentTable documents={documents} />}
      </Load>
    </Section>
  ),
];

const TABS: Record<string, readonly [label: string, show: (props: TabProps) => ReactNode]> = {
  overview: ['Profile', Profile],
  compliance: ['Compliance', Compliance],
  hierarchies: ['Hierarchies', Hierarchies],
  policies: ['Policies', Policies],
  pay: ['Compensation', Compensation],
  insights: ['Insights', Insights],
  documents: DOCUMENTS_TAB,
  activity: ['Notes and history', Talk],
};

export const ProducerPage = () => {
  const { id = '', tab } = useParams();
  const [chosen, setOpened] = useState<Opened | null>(null);
  const levelName = useLevelName();
  // A task can link straight to the form that fixes it.
  const [params, setParams] = useSearchParams();
  const asked = params.get('do');
  const opened = chosen ?? (asked ? ({ kind: asked } as Opened) : null);
  const close = (): void => {
    setOpened(null);
    if (asked) setParams({}, { replace: true });
  };
  const base = `/production/producers/${id}`;
  const Shown = tab ? TABS[tab]?.[1] : undefined;
  if (!Shown) return <Navigate to={`${base}/overview`} replace />;
  return (
    <>
      <Load<Producer> path={`/producers/${id}`}>
        {(producer) => (
          <Page
            title={producer.name}
            back={{ to: '/production/producers', label: 'producers' }}
            tags={
              <>
                <StatusTag status={producer.status} />
                {producer.payHold ? <Tag tone="wait">Pay on hold</Tag> : null}
                {producer.syncProblem ? <Tag tone="bad">License check failed</Tag> : null}
              </>
            }
            facts={[
              ['NPN', producer.npn ?? 'None'],
              ['Level', levelName(producer.contracts[0]?.level) || 'None'],
              ['Under', producer.uplines.map((upline) => upline.name).join(', ') || 'No one'],
              ['Email', producer.email ?? 'None'],
            ]}
            tabs={Object.entries(TABS).map(([key, [label]]) => ({ to: `${base}/${key}`, label }))}
            actions={
              <ActionMenu
                label="Actions"
                main
                items={[
                  { label: 'Write an email', act: () => setOpened({ kind: 'message' }) },
                  { label: 'Appoint in a state', act: () => setOpened({ kind: 'appoint' }) },
                  { label: 'Change contract terms', act: () => setOpened({ kind: 'contract' }) },
                  { label: 'Add a document', act: () => setOpened({ kind: 'document' }) },
                  { label: 'Change contact details', act: () => setOpened({ kind: 'contact' }) },
                  { label: 'Move policies', act: () => setOpened({ kind: 'transfer' }) },
                  ...(producer.payHold
                    ? []
                    : [{ label: 'Hold all pay', act: () => setOpened({ kind: 'hold' as const }) }]),
                  ...(producer.status === 'ACTIVE' && !producer.endedOn
                    ? [
                        {
                          label: 'End the contract',
                          act: () => setOpened({ kind: 'ending' as const }),
                        },
                      ]
                    : []),
                ]}
              />
            }
          >
            <Shown producer={producer} open={setOpened} />
            {opened ? <ProducerDrawer producer={producer} opened={opened} close={close} /> : null}
          </Page>
        )}
      </Load>
      <Tray />
    </>
  );
};
