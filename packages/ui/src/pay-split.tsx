import type { PayRule, ProductLine } from '@pmc/domain';
import { formatMoney } from '@pmc/domain';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, post } from './api.js';
import { LINE_NAMES, showDate } from './format.js';
import { useAct } from './forms.js';
import { BankFields } from './person-forms.js';
import { FormDrawer } from './forms.js';
import { useSession } from './session.js';
import { Drawer, Field, Load, Problem, Section, Tag, useToast } from './ui.js';

interface Account {
  readonly id: string;
  readonly holder: string;
  readonly bankName: string;
  readonly ending: string;
  readonly isMain: boolean;
  readonly confirmed: boolean;
}
interface Split {
  readonly id: string;
  readonly effectiveFrom: string;
  readonly rules: PayRule[];
}
interface Setup {
  readonly accounts: Account[];
  readonly current: Split | null;
  readonly coming: Split[];
}

const nameOf = (accounts: readonly Account[], id: string): string => {
  const found = accounts.find((item) => (id === 'MAIN' ? item.isMain : item.id === id));
  return found ? `${found.holder}, ending ${found.ending}` : 'an account that was removed';
};

/** One rule in a sentence, in the order it is used. */
const sayRule = (rule: PayRule, accounts: readonly Account[], first: boolean): string => {
  const what = [
    rule.upTo ? `the first ${formatMoney(rule.upTo)}` : first ? 'everything' : 'the rest',
    rule.line ? `earned on ${LINE_NAMES[rule.line]}` : '',
  ]
    .filter(Boolean)
    .join(' ');
  const where = rule.shares
    .map((share) => {
      const name = nameOf(accounts, share.accountId);
      return rule.shares.length === 1 ? name : `${Number(share.pct)}% to ${name}`;
    })
    .join('; ');
  return `${what.charAt(0).toUpperCase()}${what.slice(1)}: ${where}`;
};

const RULE: PayRule = { line: null, upTo: null, shares: [{ accountId: 'MAIN', pct: '100' }] };
const START: readonly PayRule[] = [RULE];

const RuleFields = ({
  rule,
  last,
  accounts,
  change,
  remove,
}: {
  readonly rule: PayRule;
  readonly last: boolean;
  readonly accounts: readonly Account[];
  readonly change: (rule: PayRule) => void;
  readonly remove: (() => void) | null;
}) => {
  const total = rule.shares.reduce((sum, share) => sum + (Number(share.pct) || 0), 0);
  const share = (index: number, next: Partial<PayRule['shares'][number]>): void =>
    change({
      ...rule,
      shares: rule.shares.map((item, at) => (at === index ? { ...item, ...next } : item)),
    });
  return (
    <fieldset className="note stack tight">
      <legend className="quiet small">{last ? 'Everything that is left' : 'First'}</legend>
      {last ? null : (
        <div className="form-grid">
          <Field label="Only pay earned on">
            <select
              value={rule.line ?? ''}
              onChange={(event) =>
                change({ ...rule, line: (event.target.value || null) as ProductLine | null })
              }
            >
              <option value="">Every line</option>
              {Object.entries(LINE_NAMES).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="At most, each payment" hint="Empty means no limit.">
            <input
              inputMode="decimal"
              value={rule.upTo ?? ''}
              onChange={(event) =>
                change({ ...rule, upTo: event.target.value.replace(/[^\d.]/g, '') || null })
              }
            />
          </Field>
        </div>
      )}
      {rule.shares.map((item, index) => (
        <div key={index} className="share-row">
          <input
            inputMode="decimal"
            aria-label={`Percent of share ${index + 1}`}
            value={item.pct}
            onChange={(event) => share(index, { pct: event.target.value.replace(/[^\d.]/g, '') })}
          />
          <span>% to</span>
          <select
            aria-label={`Account of share ${index + 1}`}
            value={item.accountId}
            onChange={(event) => share(index, { accountId: event.target.value })}
          >
            {accounts.map((account) => (
              <option key={account.id} value={account.isMain ? 'MAIN' : account.id}>
                {account.holder}, ending {account.ending}
              </option>
            ))}
          </select>
          {rule.shares.length > 1 ? (
            <button
              type="button"
              className="button text small"
              onClick={() =>
                change({ ...rule, shares: rule.shares.filter((_, at) => at !== index) })
              }
            >
              Remove
            </button>
          ) : null}
        </div>
      ))}
      <div className="row between">
        <span className="row">
          <button
            type="button"
            className="button text small"
            onClick={() =>
              change({
                ...rule,
                shares: [
                  ...rule.shares,
                  {
                    accountId:
                      accounts.find(
                        (account) =>
                          !rule.shares.some((item) => item.accountId === account.id) &&
                          !account.isMain,
                      )?.id ?? 'MAIN',
                    pct: String(Math.max(0, 100 - total)),
                  },
                ],
              })
            }
          >
            Add an account to this
          </button>
          {remove ? (
            <button type="button" className="button text small" onClick={remove}>
              Remove this step
            </button>
          ) : null}
        </span>
        <Tag tone={total === 100 ? 'good' : 'bad'}>Adds up to {total}%</Tag>
      </div>
    </fieldset>
  );
};

const SplitDrawer = ({
  path,
  setup,
  close,
}: {
  readonly path: string;
  readonly setup: Setup;
  readonly close: () => void;
}) => {
  const { today } = useSession();
  const client = useQueryClient();
  const toast = useToast();
  const [rules, setRules] = useState<readonly PayRule[]>(setup.current?.rules ?? START);
  const [from, setFrom] = useState(today);
  const check = useMutation({
    mutationFn: () =>
      post<{
        amount: string;
        parts: { accountId: string; holder: string; ending: string; amount: string }[];
      }>(`${path}/pay-split/preview`, { rules }),
  });
  const save = useMutation({
    mutationFn: () => api('PUT', `${path}/pay-split`, { effectiveFrom: from, rules }),
    onSuccess: async () => {
      toast('Saved. The next payment waits for a safety check.');
      close();
      await client.invalidateQueries();
    },
  });
  const update = (index: number, rule: PayRule): void => {
    check.reset();
    setRules(rules.map((item, at) => (at === index ? rule : item)));
  };
  return (
    <Drawer title="Divide the pay" close={close} wide>
      <p>Each step takes its part of the payment, from the top. The last takes what is left.</p>
      {rules.map((rule, index) => (
        <RuleFields
          key={index}
          rule={rule}
          last={index === rules.length - 1}
          accounts={setup.accounts}
          change={(next) => update(index, next)}
          remove={
            index === rules.length - 1
              ? null
              : () => {
                  check.reset();
                  setRules(rules.filter((_, at) => at !== index));
                }
          }
        />
      ))}
      <div>
        <button
          type="button"
          className="button"
          onClick={() => {
            check.reset();
            setRules([{ ...RULE, upTo: '500' }, ...rules]);
          }}
        >
          Add a step before these
        </button>
      </div>
      <Field label="Starts on" hint="Payments prepared from this day are divided.">
        <input
          type="date"
          min={today}
          value={from}
          onChange={(event) => setFrom(event.target.value)}
        />
      </Field>
      {check.data ? (
        <section className="note accent stack tight" role="status">
          <strong>The next payment, about {formatMoney(check.data.amount)}, would go to:</strong>
          {check.data.parts.length === 0 ? (
            <p>Nothing is due yet, so there is nothing to divide.</p>
          ) : (
            <ul>
              {check.data.parts.map((part) => (
                <li key={part.accountId} className="row between">
                  <span>
                    {part.holder}, ending {part.ending}
                  </span>
                  <strong>{formatMoney(part.amount)}</strong>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
      <Problem error={check.error ?? save.error} />
      <div className="row">
        {check.data ? (
          <button
            type="button"
            className="button main"
            disabled={save.isPending || !from}
            onClick={() => save.mutate()}
          >
            Save it
          </button>
        ) : (
          <button
            type="button"
            className="button main"
            disabled={check.isPending}
            onClick={() => check.mutate()}
          >
            See the next payment
          </button>
        )}
      </div>
    </Drawer>
  );
};

/** FIX-10: one account stays one step. More accounts and rules appear only when someone adds them. */
export const PaySplit = ({
  path,
  person,
  canChange = true,
}: {
  /** /me for a producer, /producers/ID for operations. */
  readonly path: string;
  readonly person: { readonly name: string };
  readonly canChange?: boolean;
}) => {
  const [open, setOpen] = useState<'account' | 'split' | null>(null);
  const act = useAct();
  const { today } = useSession();
  return (
    <Load<Setup> path={`${path}/pay-split`}>
      {(setup) => {
        const more = setup.accounts.filter((item) => !item.isMain);
        if (setup.accounts.length === 0) return null;
        return (
          <Section
            title="More than one account"
            actions={
              canChange ? (
                <div className="row">
                  <button type="button" className="button" onClick={() => setOpen('account')}>
                    Add an account
                  </button>
                  {more.length > 0 ? (
                    <button type="button" className="button" onClick={() => setOpen('split')}>
                      Divide the pay
                    </button>
                  ) : null}
                </div>
              ) : null
            }
          >
            <Problem error={act.error} />
            {setup.current ? (
              <ol className="stack tight">
                {setup.current.rules.map((rule, index) => (
                  <li key={index}>{sayRule(rule, setup.accounts, index === 0)}</li>
                ))}
              </ol>
            ) : (
              <p className="quiet">Everything goes to the main account.</p>
            )}
            {setup.coming.map((split) => (
              <p key={split.id} className="note">
                From {showDate(split.effectiveFrom)}:{' '}
                {split.rules.length === 0
                  ? 'everything goes to the main account.'
                  : split.rules
                      .map((rule, index) => sayRule(rule, setup.accounts, index === 0))
                      .join('. ')}
              </p>
            ))}
            {more.length > 0 ? (
              <ul className="rows">
                {more.map((account) => (
                  <li key={account.id}>
                    <span className="grow">
                      {account.holder}, {account.bankName}, ending {account.ending}
                    </span>
                    {account.confirmed ? null : <Tag tone="wait">We are checking this payee</Tag>}
                    {canChange ? (
                      <button
                        type="button"
                        className="link-button"
                        disabled={act.isPending}
                        onClick={() =>
                          act.mutate({
                            method: 'DELETE',
                            path: `${path}/accounts/${account.id}`,
                            said: 'Account removed',
                          })
                        }
                      >
                        Remove
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
            {setup.current && canChange ? (
              <div>
                <button
                  type="button"
                  className="button text"
                  disabled={act.isPending}
                  onClick={() =>
                    act.mutate({
                      method: 'PUT',
                      path: `${path}/pay-split`,
                      body: { effectiveFrom: today, rules: [] },
                      said: 'Everything goes to the main account again',
                    })
                  }
                >
                  Send everything to the main account again
                </button>
              </div>
            ) : null}
            {open === 'account' ? (
              <FormDrawer
                title="Add another account"
                button="Add account"
                close={() => setOpen(null)}
                save={async (form) => {
                  await post(`${path}/accounts`, Object.fromEntries(form.data));
                  return 'Account added. Divide the pay to use it.';
                }}
              >
                <p>
                  An account in someone else’s name waits until we check who they are. Commission
                  can only be shared with people who may receive it.
                </p>
                <BankFields
                  holder={person.name}
                  readPath={path === '/me' ? '/me/read-check' : '/read-check'}
                />
              </FormDrawer>
            ) : null}
            {open === 'split' ? (
              <SplitDrawer path={path} setup={setup} close={() => setOpen(null)} />
            ) : null}
          </Section>
        );
      }}
    </Load>
  );
};
