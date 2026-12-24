import {
  Field,
  FormDrawer,
  Load,
  Money,
  Section,
  Table,
  Tag,
  post,
  showDate,
  useSession,
} from '@pmc/ui';
import { useState } from 'react';

interface Agreement {
  readonly id: string;
  readonly kind: 'LOAN' | 'DRAW';
  readonly amount: string | null;
  readonly perRun: string;
  readonly recoverable: boolean;
  readonly startsOn: string;
  readonly endsOn: string | null;
  readonly status: 'WAITING' | 'ACTIVE' | 'DECLINED';
  readonly balance: string;
}

/** FIX-28: loans and guaranteed amounts, with what is still owed on each. */
export const Agreements = ({ id }: { readonly id: string }) => {
  const { today } = useSession();
  const [adding, setAdding] = useState(false);
  const [ending, setEnding] = useState<Agreement | null>(null);
  const [kind, setKind] = useState<Agreement['kind']>('LOAN');
  const money = {
    inputMode: 'decimal',
    pattern: '\\d+(\\.\\d{1,2})?',
    title: 'Dollars, such as 500',
  } as const;
  return (
    <Section
      title="Loans and guaranteed pay"
      actions={
        <button type="button" className="button" onClick={() => setAdding(true)}>
          Add one
        </button>
      }
    >
      <Load<Agreement[]> path={`/producers/${id}/agreements`}>
        {(rows) => (
          <Table
            label="Loans and guaranteed pay"
            empty="None. A loan is paid back from each payment. A guarantee tops up a low payment."
            rows={rows}
            rowKey={(row) => row.id}
            columns={[
              {
                name: 'What',
                show: (row) =>
                  row.kind === 'LOAN' ? (
                    <>
                      Loan of <Money value={row.amount ?? '0'} />
                    </>
                  ) : (
                    `Guaranteed pay, ${row.recoverable ? 'earned back later' : 'never paid back'}`
                  ),
              },
              { name: 'Each payment', number: true, show: (row) => <Money value={row.perRun} /> },
              {
                name: 'From',
                show: (row) =>
                  `${showDate(row.startsOn)}${row.endsOn ? ` to ${showDate(row.endsOn)}` : ''}`,
              },
              { name: 'Still owed', number: true, show: (row) => <Money value={row.balance} /> },
              {
                name: 'Status',
                show: (row) => (
                  <Tag
                    tone={
                      ({ WAITING: 'wait', ACTIVE: 'good', DECLINED: 'plain' } as const)[row.status]
                    }
                  >
                    {
                      {
                        WAITING: 'Waits for a second person',
                        ACTIVE: 'Agreed',
                        DECLINED: 'Declined',
                      }[row.status]
                    }
                  </Tag>
                ),
              },
              {
                name: 'Action',
                show: (row) =>
                  row.kind === 'DRAW' && row.status === 'ACTIVE' && !row.endsOn ? (
                    <button type="button" className="link-button" onClick={() => setEnding(row)}>
                      End it
                    </button>
                  ) : null,
              },
            ]}
          />
        )}
      </Load>
      {adding ? (
        <FormDrawer
          title="Loan or guaranteed pay"
          button="Ask for approval"
          close={() => setAdding(false)}
          save={async (form) => {
            await post(`/producers/${id}/agreements`, {
              kind,
              amount: kind === 'LOAN' ? form.text('amount') : null,
              perRun: form.text('perRun'),
              recoverable: kind === 'LOAN' || form.checked('recoverable'),
              mostOwed: form.optional('mostOwed'),
              startsOn: form.text('startsOn'),
              endsOn: form.optional('endsOn'),
              reason: form.text('reason'),
            });
            return 'Sent to a colleague to approve';
          }}
        >
          <Field label="What is it?">
            <select value={kind} onChange={(event) => setKind(event.target.value as typeof kind)}>
              <option value="LOAN">A loan, paid back from later payments</option>
              <option value="DRAW">A guaranteed amount in every payment</option>
            </select>
          </Field>
          {kind === 'LOAN' ? (
            <Field label="Amount lent" hint="No interest is charged.">
              <input name="amount" {...money} required />
            </Field>
          ) : null}
          <Field
            label={
              kind === 'LOAN' ? 'Most to take from each payment' : 'Guaranteed in each payment'
            }
          >
            <input name="perRun" {...money} required />
          </Field>
          {kind === 'DRAW' ? (
            <>
              <label className="check">
                <input type="checkbox" name="recoverable" defaultChecked />
                They earn it back from pay above the guarantee
              </label>
              <Field label="Most they may owe" hint="Leave empty for no limit.">
                <input name="mostOwed" {...money} />
              </Field>
            </>
          ) : null}
          <div className="form-grid">
            <Field label="Starts">
              <input name="startsOn" type="date" required defaultValue={today} />
            </Field>
            {kind === 'DRAW' ? (
              <Field label="Ends" hint="Leave empty if not decided.">
                <input name="endsOn" type="date" />
              </Field>
            ) : null}
          </div>
          <Field label="Reason">
            <textarea name="reason" rows={2} required minLength={3} />
          </Field>
        </FormDrawer>
      ) : null}
      {ending ? (
        <FormDrawer
          title="End the guaranteed amount"
          button="End it"
          close={() => setEnding(null)}
          save={async (form) => {
            await post(`/agreements/${ending.id}/end`, { endsOn: form.text('endsOn') });
            return 'The guarantee has a last day';
          }}
        >
          <p>What is still owed on it is taken from later payments.</p>
          <Field label="Last day">
            <input name="endsOn" type="date" required min={ending.startsOn} defaultValue={today} />
          </Field>
        </FormDrawer>
      ) : null}
    </Section>
  );
};
