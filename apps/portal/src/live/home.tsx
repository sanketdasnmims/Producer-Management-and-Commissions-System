import { dec, formatMoney } from '@pmc/domain';
import {
  type ClearanceCell,
  ClearanceMap,
  DOCUMENT_NAMES,
  Load,
  Money,
  MonthBars,
  type NextPay,
  Page,
  type Payment,
  Section,
  type Standing,
  StandingNote,
  MEANINGS,
  Term,
  Tag,
  kindName,
  plural,
  showDate,
  useSession,
} from '@pmc/ui';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { useSettings } from '../settings.js';

interface Home {
  readonly name: string;
  readonly pay: NextPay;
  readonly clearance: ClearanceCell[];
  readonly standings: Standing[];
  readonly expiring: {
    readonly kind: 'LICENSE' | 'INSURANCE' | 'DOCUMENT';
    readonly state: string | null;
    readonly detail: string;
    readonly expiresOn: string;
  }[];
  /** A new producer's first steps. Empty once they are done, or after a month. */
  readonly checklist: { readonly label: string; readonly done: boolean; readonly to: string }[];
  readonly payments: Payment[];
  readonly production: { readonly month: string; readonly premium: string }[];
}

const NextPayment = ({ pay }: { readonly pay: NextPay }) => (
  <div className="stack">
    <div>
      <p className="big">
        <Money value={pay.amount} />
      </p>
      <p className="quiet">Around {showDate(pay.date)}. It can change until then.</p>
    </div>
    <dl className="pairs">
      {pay.parts.map((part) => (
        <div key={part.kind}>
          <dt>
            {MEANINGS[part.kind] ? (
              <Term means={MEANINGS[part.kind] ?? ''}>{kindName(part.kind)}</Term>
            ) : (
              kindName(part.kind)
            )}
            {part.lines > 0 ? (
              <span className="quiet small"> {plural(part.lines, 'line')}</span>
            ) : null}
          </dt>
          <dd>
            <Money value={part.amount} />
          </dd>
        </div>
      ))}
    </dl>
    {pay.parts.length === 0 ? <p>Nothing earned since your last payment.</p> : null}
    {dec(pay.held).isZero() ? null : <p className="note hold">{formatMoney(pay.held)} is held.</p>}
    {dec(pay.owed).isZero() ? null : (
      <p className="quiet small">{formatMoney(pay.owed)} of advances is still to repay.</p>
    )}
    <p>
      <Link to="/pay?show=lines">See every line</Link>
    </p>
  </div>
);

const expiringName = (item: Home['expiring'][number]): string =>
  item.kind === 'LICENSE'
    ? `${item.state ?? ''} license`
    : item.kind === 'INSURANCE'
      ? 'E&O cover'
      : (DOCUMENT_NAMES[item.detail] ?? 'document');

/** Each piece can be moved, renamed or hidden in the portal's Configuration view. */
const widgets: Record<string, (home: Home) => ReactNode> = {
  alerts: (home) =>
    home.expiring.length === 0
      ? null
      : home.expiring.map((item) => (
          <p key={`${item.kind}${item.state ?? item.detail}`} className="note hold">
            Your {expiringName(item)} ends on {showDate(item.expiresOn)}.{' '}
            {item.kind === 'LICENSE' ? (
              'Renew it to keep selling there.'
            ) : (
              <Link to="/documents">Add the new one</Link>
            )}
          </p>
        )),
  nextPay: (home) => <NextPayment pay={home.pay} />,
  bonus: (home) =>
    home.standings.length === 0 ? (
      <p className="quiet">No bonus program is open now.</p>
    ) : (
      home.standings.map((standing) => (
        <StandingNote key={standing.program.id} standing={standing} />
      ))
    ),
  clearance: (home) => (
    <>
      <ClearanceMap
        cells={home.clearance}
        fix={() => (
          <Link className="button small" to="/credentials">
            Fix this
          </Link>
        )}
        ask={() => (
          <Link className="button small" to="/credentials">
            Ask to sell here
          </Link>
        )}
      />
    </>
  ),
  recentPay: (home) =>
    home.payments.length === 0 ? (
      <p className="quiet">Your payments will show here.</p>
    ) : (
      <dl className="pairs">
        {home.payments.map((payment) => (
          <div key={payment.id}>
            <dt>{showDate(payment.periodEnd)}</dt>
            <dd>
              <Money value={payment.paid} />
            </dd>
          </div>
        ))}
      </dl>
    ),
  production: (home) => (
    <MonthBars
      label="Premium sold by month"
      rows={home.production.map((row) => ({ month: row.month, amount: row.premium }))}
    />
  ),
};

export const ProducerHome = () => {
  const settings = useSettings();
  const { partyKind } = useSession();
  return (
    <Load<Home> path="/me/home">
      {(home) => (
        <Page
          title={`${settings.brand.welcome}, ${partyKind === 'BUSINESS' ? home.name : (home.name.split(' ')[0] ?? '')}`}
        >
          {home.checklist.length > 0 ? (
            <Section
              title="Your first week"
              about={`${home.checklist.filter((item) => item.done).length} of ${home.checklist.length} done`}
            >
              <ul className="rows">
                {home.checklist.map((item) => (
                  <li key={item.label}>
                    <span className="grow">
                      {item.done ? item.label : <Link to={item.to}>{item.label}</Link>}
                    </span>
                    <Tag tone={item.done ? 'good' : 'plain'}>{item.done ? 'Done' : 'To do'}</Tag>
                  </li>
                ))}
              </ul>
            </Section>
          ) : null}
          <div className="home-grid">
            {settings.home
              .filter((item) => item.visible)
              .map((item) => {
                const content = widgets[item.key]?.(home);
                return content ? (
                  <div key={item.key} className={item.wide ? 'wide' : undefined}>
                    <Section title={item.title}>{content}</Section>
                  </div>
                ) : null;
              })}
          </div>
        </Page>
      )}
    </Load>
  );
};
