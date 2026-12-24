import { useState } from 'react';
import { kindName, showDate } from './format.js';
import type { Line, Payment } from './types.js';
import { Details, Drawer, ExportLink, Load, Money, Table, Trace } from './ui.js';

interface Statement {
  readonly carrier: string;
  readonly payment: Payment;
  readonly totals: { readonly kind: string; readonly amount: string }[];
  readonly lines: Line[];
}

/** One payment with every line behind it. `ask` lets a producer question a line from here. */
export const StatementDrawer = ({
  path,
  close,
  ask,
}: {
  /** Where to read it: /statements/ID for operations, /me/statements/ID for a producer. */
  readonly path: string;
  readonly close: () => void;
  readonly ask?: (line: Line) => void;
}) => {
  const [open, setOpen] = useState<Line | null>(null);
  return (
    <Drawer title="Commission statement" close={close} wide>
      <Load<Statement> path={path}>
        {({ carrier, payment, totals, lines }) => (
          <>
            <div className="row between">
              <p>
                <strong>{payment.partyName}</strong>, period to {showDate(payment.periodEnd)}
                <br />
                <span className="quiet">{carrier}</span>
              </p>
              <div className="row">
                <ExportLink href={`${path}/file/pdf`}>PDF</ExportLink>
                <ExportLink href={`${path}/file/csv`}>CSV</ExportLink>
              </div>
            </div>
            <Details
              rows={[
                ['Opening balance', <Money key="o" value={payment.openingBalance} />],
                ...totals.map(
                  (item) =>
                    [kindName(item.kind), <Money key={item.kind} value={item.amount} />] as const,
                ),
                ['Total activity', <Money key="a" value={payment.activity} />],
                [
                  'Net pay',
                  <strong key="p">
                    <Money value={payment.paid} />
                  </strong>,
                ],
                ...(Number(payment.withheld) === 0
                  ? []
                  : [
                      ['Tax withheld', <Money key="w" value={payment.withheld} />] as const,
                      [
                        'Sent to the account',
                        <Money
                          key="s"
                          value={(Number(payment.paid) - Number(payment.withheld)).toFixed(2)}
                        />,
                      ] as const,
                    ]),
                ['Carried forward', <Money key="c" value={payment.closingBalance} />],
              ]}
            />
            {payment.parts.length > 1 ? (
              <Details
                rows={payment.parts.map(
                  (part) =>
                    [
                      `Sent to ${part.holder}, ending ${part.ending}`,
                      <Money key={part.ending} value={part.amount} />,
                    ] as const,
                )}
              />
            ) : null}
            {payment.holdReason ? <p className="note hold">On hold: {payment.holdReason}</p> : null}
            <Table
              label="Statement lines"
              empty="No lines in this period. Only the balance was carried."
              rows={lines}
              rowKey={(line) => line.id}
              open={setOpen}
              columns={[
                { name: 'What', show: (line) => kindName(line.kind) },
                { name: 'Policy', show: (line) => line.policyNumber },
                { name: 'Product', show: (line) => line.product },
                { name: 'Earned', show: (line) => showDate(line.earnedOn) },
                { name: 'Amount', number: true, show: (line) => <Money value={line.amount} /> },
              ]}
            />
            {open ? (
              <div className="note stack">
                <h3>
                  {kindName(open.kind)}
                  {open.policyNumber ? ` on ${open.policyNumber}` : ''}
                </h3>
                <Trace steps={open.trace} />
                {ask ? (
                  <div>
                    <button type="button" className="button main" onClick={() => ask(open)}>
                      Ask about this line
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </>
        )}
      </Load>
    </Drawer>
  );
};
