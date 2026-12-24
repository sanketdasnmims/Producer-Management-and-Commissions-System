import { dec, formatMoney } from '@pmc/domain';
import { Link } from 'react-router';
import { ClearanceMap } from '../ui/clearance.js';
import { kindName, plural, showDate } from '../ui/format.js';
import { StandingNote } from '../ui/standing.js';
import { Load, Money, Page, Section } from '../ui/ui.js';
import type { ClearanceCell, NextPay, Standing } from '../types.js';

interface Home {
  readonly pay: NextPay;
  readonly clearance: ClearanceCell[];
  readonly standings: Standing[];
  readonly expiring: { readonly state: string; readonly expiresOn: string }[];
}

const NextPaySheet = ({ pay }: { readonly pay: NextPay }) => (
  <section className="sheet" aria-labelledby="next-pay">
    <h2 id="next-pay">Your next pay, around {showDate(pay.date)}</h2>
    <p className="total">
      <Money value={pay.amount} />
    </p>
    <div className="sheet-rows">
      {pay.parts.length === 0 ? <div>Nothing earned since your last payment.</div> : null}
      {pay.parts.map((part) => (
        <div key={part.kind}>
          <span>
            {kindName(part.kind)}
            {part.lines > 0 ? (
              <span className="quiet small"> from {plural(part.lines, 'line')}</span>
            ) : null}
          </span>
          <Money value={part.amount} />
        </div>
      ))}
    </div>
    <p className="row between" style={{ marginTop: '1rem' }}>
      <span className="quiet">
        {dec(pay.held).isZero() ? 'Nothing is held.' : `${formatMoney(pay.held)} is held.`}
        {dec(pay.owed).isZero() ? '' : ` ${formatMoney(pay.owed)} of advances is still to repay.`}
      </span>
      <Link to="/pay">See every line</Link>
    </p>
  </section>
);

export const ProducerHome = () => (
  <Load<Home> path="/me/home">
    {(home) => (
      <Page title="Home">
        {home.expiring.map((license) => (
          <p key={license.state} className="note hold">
            Your {license.state} license expires on {showDate(license.expiresOn)}. Renew it to keep
            selling there.
          </p>
        ))}
        <div className="two">
          <NextPaySheet pay={home.pay} />
          <div className="stack wide">
            {home.standings.length > 0 ? (
              <Section title="Your bonus">
                {home.standings.map((standing) => (
                  <StandingNote key={standing.program.id} standing={standing} />
                ))}
              </Section>
            ) : null}
            <Section title="Where you can sell">
              <ClearanceMap cells={home.clearance} />
            </Section>
          </div>
        </div>
      </Page>
    )}
  </Load>
);
