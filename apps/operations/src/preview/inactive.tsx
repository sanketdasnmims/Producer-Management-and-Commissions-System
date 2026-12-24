import { Field, Load, Money, Page, Table, plural, showDate } from '@pmc/ui';
import { formatMoney } from '@pmc/domain';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { BulkDrawer } from './filings.js';

interface Row {
  readonly partyId: string;
  readonly name: string;
  readonly lastSale: string | null;
  readonly policies: number;
  readonly team: number;
  readonly appointments: { readonly id: string; readonly state: string }[];
  readonly renewalFees: string;
  readonly nextRenewal: string | null;
}

/** FIX-29: who has stopped selling, what their appointments cost, and a way to end them together. */
export const InactivePage = () => {
  const navigate = useNavigate();
  const [months, setMonths] = useState(12);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [ending, setEnding] = useState(false);
  const toggle = (id: string): void => {
    const next = new Set(chosen);
    if (!next.delete(id)) next.add(id);
    setChosen(next);
  };
  return (
    <Page
      title="Not selling"
      lead="Producers with state appointments and no sale. Ending the appointments saves their renewal fees."
      actions={
        <Field label="No sale in">
          <select
            value={months}
            onChange={(event) => {
              setMonths(Number(event.target.value));
              setChosen(new Set());
            }}
          >
            {[3, 6, 12, 18, 24].map((value) => (
              <option key={value} value={value}>
                {value} months
              </option>
            ))}
          </select>
        </Field>
      }
    >
      <Load<Row[]> path={`/inactive?months=${months}`}>
        {(rows) => {
          const picked = rows.filter((row) => chosen.has(row.partyId));
          const fees = picked.reduce((total, row) => total + Number(row.renewalFees), 0);
          return (
            <>
              <Table
                label="Not selling"
                empty="Everyone with an appointment has sold in this time."
                rows={rows}
                rowKey={(row) => row.partyId}
                open={(row) => void navigate(`/production/producers/${row.partyId}/compliance`)}
                columns={[
                  {
                    name: 'Choose',
                    show: (row) => (
                      <input
                        type="checkbox"
                        aria-label={`Choose ${row.name}`}
                        checked={chosen.has(row.partyId)}
                        onClick={(event) => event.stopPropagation()}
                        onChange={() => toggle(row.partyId)}
                      />
                    ),
                  },
                  { name: 'Producer', show: (row) => row.name },
                  { name: 'Last sale', show: (row) => showDate(row.lastSale) || 'Never' },
                  {
                    name: 'Appointed in',
                    show: (row) =>
                      [...new Set(row.appointments.map((item) => item.state))].join(', '),
                  },
                  { name: 'Next renewal', show: (row) => showDate(row.nextRenewal) },
                  {
                    name: 'Look first',
                    show: (row) =>
                      [
                        row.policies > 0 &&
                          `${plural(row.policies, 'policy', 'policies')} in force`,
                        row.team > 0 && `${plural(row.team, 'person', 'people')} below them`,
                      ]
                        .filter(Boolean)
                        .join(', '),
                  },
                  {
                    name: 'Fees to renew',
                    number: true,
                    show: (row) => <Money value={row.renewalFees} />,
                  },
                ]}
              />
              {rows.length > 0 ? (
                <div className="row">
                  <button
                    type="button"
                    className="button main"
                    disabled={picked.length === 0}
                    onClick={() => setEnding(true)}
                  >
                    End their appointments
                  </button>
                  <span className="quiet">
                    {picked.length === 0
                      ? 'Choose who to end.'
                      : `${plural(picked.length, 'producer')}, saves ${formatMoney(fees)} in fees you have entered`}
                  </span>
                </div>
              ) : null}
              {ending ? (
                <BulkDrawer
                  title="End appointments"
                  button="Send to the states"
                  ready
                  close={() => setEnding(false)}
                  request={() => ({
                    action: 'END',
                    appointmentIds: picked.flatMap((row) =>
                      row.appointments.map((item) => item.id),
                    ),
                    reason: `No sale in ${months} months`,
                    forCause: false,
                  })}
                >
                  <p>
                    {plural(picked.length, 'producer')} can no longer sell where an appointment is
                    needed. Their contract, pay and policies stay as they are. To appoint them
                    again, the state may charge a new fee.
                  </p>
                </BulkDrawer>
              ) : null}
            </>
          );
        }}
      </Load>
    </Page>
  );
};
