import { dec, formatMoney } from '@pmc/domain';
import {
  type ClearanceCell,
  ClearanceMap,
  Load,
  Money,
  MonthBars,
  type NextPay,
  Page,
  type Payment,
  Section,
  type Standing,
  StandingNote,
  kindName,
  plural,
  showDate,
} from '@pmc/ui';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { useSettings } from '../settings.js';

interface Home {
  readonly name: string;
  readonly pay: NextPay;
  readonly clearance: ClearanceCell[];
  readonly standings: Standing[];
  readonly expiring: { readonly state: string; readonly expiresOn: string }[];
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
            {kindName(part.kind)}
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
      <Link to="/pay">See every line</Link>
    </p>
  </div>
);

/** Each piece can be moved, renamed or hidden in the portal's Configuration view. */
const widgets: Record<string, (home: Home) => ReactNode> = {
  alerts: (home) =>
    home.expiring.length === 0
      ? null
      : home.expiring.map((license) => (
          <p key={license.state} className="note hold">
            Your {license.state} license expires on {showDate(license.expiresOn)}. Renew it to keep
            selling there.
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
  clearance: (home) => <ClearanceMap cells={home.clearance} />,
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
  return (
    <Load<Home> path="/me/home">
      {(home) => (
        <Page title={`${settings.brand.welcome}, ${home.name.split(' ')[0] ?? ''}`}>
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
