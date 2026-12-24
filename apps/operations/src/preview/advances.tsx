import {
  type Advance,
  Drawer,
  Field,
  Load,
  Money,
  Page,
  Problem,
  Table,
  Tag,
  post,
  showDate,
  useToast,
} from '@pmc/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

/** ADV-5: a person can slow, stop or forgive recovery, always with a reason. */
const RecoveryDrawer = ({
  advance,
  close,
}: {
  readonly advance: Advance;
  readonly close: () => void;
}) => {
  const client = useQueryClient();
  const toast = useToast();
  const [action, setAction] = useState<'PAUSE' | 'SET_PERCENT' | 'WRITE_OFF'>('PAUSE');
  const save = useMutation({
    mutationFn: (form: FormData) =>
      post(`/advances/${advance.id}`, {
        action,
        reason: form.get('reason'),
        ...(action === 'PAUSE' ? { until: form.get('until') } : {}),
        ...(action === 'SET_PERCENT' ? { percent: Number(form.get('percent')) } : {}),
        ...(action === 'WRITE_OFF' ? { amount: form.get('amount') } : {}),
      }),
    onSuccess: async () => {
      toast('Recovery changed');
      close();
      await client.invalidateQueries();
    },
  });
  return (
    <Drawer title={`${advance.partyName}, ${advance.policyNumber}`} close={close}>
      <dl className="facts">
        {[
          ['Advanced', advance.advanced],
          ['Repaid', advance.repaid],
          ['Recovered from other pay', advance.recovered],
          ['Still owed', advance.balance],
        ].map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>
              <Money value={value ?? '0'} />
            </dd>
          </div>
        ))}
      </dl>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate(new FormData(event.currentTarget));
        }}
      >
        <Field label="Change">
          <select
            value={action}
            onChange={(event) => setAction(event.target.value as typeof action)}
          >
            <option value="PAUSE">Pause recovery until a date</option>
            <option value="SET_PERCENT">Take a different share of other pay</option>
            <option value="WRITE_OFF">Forgive some or all of it</option>
          </select>
        </Field>
        {action === 'PAUSE' ? (
          <Field label="Until">
            <input name="until" type="date" required />
          </Field>
        ) : null}
        {action === 'SET_PERCENT' ? (
          <Field label="Percent of other pay">
            <input
              name="percent"
              type="number"
              min={0}
              max={100}
              required
              defaultValue={Number(advance.recoveryPct)}
            />
          </Field>
        ) : null}
        {action === 'WRITE_OFF' ? (
          <Field label="Amount to forgive">
            <input
              name="amount"
              inputMode="decimal"
              pattern="\d+(\.\d{1,2})?"
              required
              defaultValue={advance.balance}
            />
          </Field>
        ) : null}
        <Field label="Reason">
          <textarea name="reason" rows={2} required minLength={3} />
        </Field>
        <Problem error={save.error} />
        <div>
          <button className="button main" disabled={save.isPending}>
            Save change
          </button>
        </div>
      </form>
    </Drawer>
  );
};

export const AdvancesPage = () => {
  const [open, setOpen] = useState<Advance | null>(null);
  return (
    <Page title="Advances" lead="Commission paid early that has not been earned back yet.">
      <Load<Advance[]> path="/advances">
        {(advances) => (
          <Table
            label="Advances"
            empty="No advances are owed."
            rows={advances}
            rowKey={(row) => row.id}
            open={setOpen}
            columns={[
              { name: 'Producer', show: (row) => row.partyName },
              { name: 'Policy', show: (row) => row.policyNumber },
              {
                name: 'Recovery',
                show: (row) =>
                  row.pausedUntil ? (
                    <Tag tone="wait">Paused until {showDate(row.pausedUntil)}</Tag>
                  ) : row.policyStatus === 'ENDED' ? (
                    `Policy ended: ${Number(row.recoveryPct)}% of other pay`
                  ) : (
                    'As premium comes in'
                  ),
              },
              { name: 'Advanced', number: true, show: (row) => <Money value={row.advanced} /> },
              { name: 'Still owed', number: true, show: (row) => <Money value={row.balance} /> },
            ]}
          />
        )}
      </Load>
      {open ? <RecoveryDrawer advance={open} close={() => setOpen(null)} /> : null}
    </Page>
  );
};
