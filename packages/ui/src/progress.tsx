import type { Score } from '@pmc/domain';
import { useMutation } from '@tanstack/react-query';
import { dec, formatMoney } from '@pmc/domain';
import { type ReactNode, useState } from 'react';
import { api, post } from './api.js';
import { plural } from './format.js';
import { FormDrawer, FormValues, useAct } from './forms.js';
import { Field, Load, Money, Problem, Section, Table, Tag } from './ui.js';

type GoalMeasure = 'PREMIUM' | 'POLICY_COUNT';
export interface Progress {
  readonly year: number;
  /** The figures include everyone in an agency's team. */
  readonly withTeam: boolean;
  readonly score: Score;
  readonly goals: {
    readonly measure: GoalMeasure;
    readonly target: string;
    readonly reached: string;
    readonly expected: string;
    readonly setBy: string;
  }[];
  readonly ranking: {
    readonly place: number;
    readonly of: number;
    readonly rows: {
      readonly place: number;
      readonly name: string | null;
      readonly premium: string;
      readonly isYou: boolean;
    }[];
  } | null;
  readonly rankingOn: boolean;
}

/** A share of the whole, drawn as a bar. The value is always written beside it. */
const Share = ({ pct }: { readonly pct: number }) => (
  <span className="share" aria-hidden>
    <span style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />
  </span>
);

/** FIX-15: one number, what it is made of, and what would raise each part. */
export const ScoreCard = ({
  score,
  withTeam,
}: {
  readonly score: Score;
  readonly withTeam: boolean;
}) => (
  <Section
    title="Performance score"
    icon="chart"
    about={withTeam ? 'Own and team sales together' : undefined}
  >
    <p>
      <span className="big">{score.index ?? '–'}</span>{' '}
      <span className="quiet">
        {score.index === null
          ? 'Too early to measure. It starts with the first sales.'
          : 'out of 100. Each part counts by its weight, and a part that cannot be measured is left out.'}
      </span>
    </p>
    <ul className="score">
      {score.parts.map((part) => (
        <li key={part.key}>
          <div className="row between">
            <strong>{part.label}</strong>
            <span>
              {part.credits !== null && part.credits !== '0' ? (
                <span className="quiet small">{plural(Number(part.credits), 'credit')} </span>
              ) : null}
              <strong>{part.score ?? 'Not measured'}</strong>
              <span className="quiet small"> weight {part.weight}</span>
            </span>
          </div>
          <Share pct={Number(part.score ?? 0)} />
          <p className="small">{part.why}</p>
          <p className="quiet small">{part.improve}</p>
        </li>
      ))}
    </ul>
  </Section>
);

const GOAL_NAMES: Record<GoalMeasure, string> = { PREMIUM: 'Premium', POLICY_COUNT: 'Policies' };
const amountOf = (measure: GoalMeasure, value: string): string =>
  measure === 'PREMIUM' ? formatMoney(value) : dec(value).toFixed(0);

const GoalDrawer = ({
  path,
  year,
  measure,
  target,
  close,
}: {
  readonly path: string;
  readonly year: number;
  readonly measure: GoalMeasure;
  readonly target: string | null;
  readonly close: () => void;
}) => (
  <FormDrawer
    title={`${GOAL_NAMES[measure]} goal for ${year}`}
    button="Save goal"
    close={close}
    save={async (form) => {
      await api('PUT', `${path}/goals`, { measure, target: form.text('target') });
      return 'Goal saved';
    }}
  >
    <p className="quiet">A goal is only for keeping track. It changes nothing about pay.</p>
    <Field label={measure === 'PREMIUM' ? 'Premium to sell, in dollars' : 'Policies to sell'}>
      <input
        name="target"
        required
        inputMode="decimal"
        pattern={measure === 'PREMIUM' ? '\\d{1,12}(\\.\\d{1,2})?' : '\\d{1,6}'}
        title={measure === 'PREMIUM' ? 'An amount like 120000' : 'A whole number like 40'}
        defaultValue={target === null ? '' : dec(target).toString()}
      />
    </Field>
  </FormDrawer>
);

/** FIX-44. `path` is /me for producers and /producers/ID for Operations. */
export const Goals = ({
  path,
  progress,
}: {
  readonly path: string;
  readonly progress: Progress;
}) => {
  const [open, setOpen] = useState<GoalMeasure | null>(null);
  const act = useAct();
  const goalOf = (measure: GoalMeasure) => progress.goals.find((goal) => goal.measure === measure);
  return (
    <Section
      title={`Goals for ${progress.year}`}
      about={progress.withTeam ? 'Own and team sales together' : undefined}
    >
      <Problem error={act.error} />
      <ul className="score">
        {(['PREMIUM', 'POLICY_COUNT'] as const).map((measure) => {
          const goal = goalOf(measure);
          const share = goal ? dec(goal.reached).dividedBy(goal.target).times(100).toNumber() : 0;
          const ahead = goal ? dec(goal.reached).minus(goal.expected) : dec(0);
          const name = GOAL_NAMES[measure];
          return (
            <li key={measure}>
              <div className="row between">
                <strong>{name}</strong>
                <span className="row">
                  <button
                    type="button"
                    className="button small"
                    aria-label={
                      goal
                        ? `Change ${name.toLowerCase()} goal`
                        : `Set a goal for ${name.toLowerCase()}`
                    }
                    onClick={() => setOpen(measure)}
                  >
                    {goal ? 'Change' : 'Set a goal'}
                  </button>
                  {goal ? (
                    <button
                      type="button"
                      className="button small"
                      aria-label={`Remove ${name.toLowerCase()} goal`}
                      disabled={act.isPending}
                      onClick={() =>
                        act.mutate({
                          method: 'PUT',
                          path: `${path}/goals`,
                          body: { measure, target: null },
                          said: 'Goal removed',
                        })
                      }
                    >
                      Remove
                    </button>
                  ) : null}
                </span>
              </div>
              {goal ? (
                <>
                  <Share pct={share} />
                  <p className="small">
                    {amountOf(measure, goal.reached)} of {amountOf(measure, goal.target)}, or{' '}
                    {Math.floor(share)}%.
                  </p>
                  <p className="quiet small">
                    {share >= 100
                      ? 'Reached.'
                      : ahead.isNegative()
                        ? `${amountOf(measure, ahead.negated().toFixed(2))} behind an even pace through the year.`
                        : 'On pace for the year.'}
                  </p>
                </>
              ) : (
                <p className="quiet small">No goal yet.</p>
              )}
            </li>
          );
        })}
      </ul>
      {open ? (
        <GoalDrawer
          path={path}
          year={progress.year}
          measure={open}
          target={goalOf(open)?.target ?? null}
          close={() => setOpen(null)}
        />
      ) : null}
    </Section>
  );
};

export const RankingTable = ({
  progress,
  you,
}: {
  readonly progress: Progress;
  /** How to name the producer this is about: “You” in the portal, their name in Operations. */
  readonly you: string;
}) => {
  const { ranking, year } = progress;
  return (
    <Section
      title={`Rank by premium in ${year}`}
      about={ranking ? `${ranking.place} of ${ranking.of}` : undefined}
    >
      {ranking ? (
        <Table
          label="Ranking"
          empty=""
          rows={ranking.rows.map((row, index) => ({ ...row, key: String(index) }))}
          rowKey={(row) => row.key}
          columns={[
            { name: 'Place', show: (row) => row.place },
            {
              name: 'Producer',
              show: (row) =>
                row.isYou ? (
                  <strong>{you}</strong>
                ) : (
                  (row.name ?? <span className="quiet">Name hidden</span>)
                ),
            },
            { name: 'Premium', number: true, show: (row) => <Money value={row.premium} /> },
          ]}
        />
      ) : (
        <p className="quiet">The ranking starts with a first sale this year.</p>
      )}
    </Section>
  );
};

interface Choices {
  readonly products: {
    readonly code: string;
    readonly name: string;
    readonly line: string;
    readonly plan: string;
    readonly basis: string;
  }[];
  readonly states: string[];
}
interface Estimate {
  readonly product: string;
  readonly plan: string;
  readonly firstYear: string;
  readonly rate: string | null;
  readonly eachMonth: string | null;
  readonly secondYear: string;
  readonly bonuses: {
    readonly program: string;
    readonly levelNow: string | null;
    readonly levelAfter: string | null;
    readonly payNow: string;
    readonly payAfter: string;
    readonly more: string;
  }[];
  readonly total: string;
  readonly notes: string[];
}

const bonusText = (bonus: Estimate['bonuses'][number]): string => {
  if (dec(bonus.more).isZero()) return 'This sale does not change it.';
  const level =
    bonus.levelAfter !== bonus.levelNow && bonus.levelAfter
      ? `This sale takes you to ${bonus.levelAfter}. `
      : '';
  return `${level}${formatMoney(bonus.payNow)} now, ${formatMoney(bonus.payAfter)} after.`;
};

const EstimateResult = ({ estimate }: { readonly estimate: Estimate }) => (
  <Section title="Your estimate">
    <p>
      <span className="big">{formatMoney(estimate.total)}</span>{' '}
      <span className="quiet">in the first year</span>{' '}
      <Tag tone="wait">Estimate, not a promise</Tag>
    </p>
    <dl className="pairs">
      <div>
        <dt>
          Commission, first year
          <span className="quiet small">
            {' '}
            {estimate.plan}
            {estimate.eachMonth ? `, ${formatMoney(estimate.eachMonth)} a month` : ''}
          </span>
        </dt>
        <dd>
          <Money value={estimate.firstYear} />
        </dd>
      </div>
      {estimate.bonuses.map((bonus) => (
        <div key={bonus.program}>
          <dt>
            {bonus.program}
            <span className="quiet small"> {bonusText(bonus)}</span>
          </dt>
          <dd>
            <Money value={bonus.more} />
          </dd>
        </div>
      ))}
      <div>
        <dt>
          Commission, second year
          <span className="quiet small"> if the policy stays in force</span>
        </dt>
        <dd>
          <Money value={estimate.secondYear} />
        </dd>
      </div>
    </dl>
    {estimate.notes.map((note) => (
      <p key={note} className="note hold">
        {note}
      </p>
    ))}
    <p className="quiet small">
      It uses your own plan and rates today, and what you have sold this year. Your real pay depends
      on the policy that is issued, the premium that is paid and your bonus results at the end.
    </p>
  </Section>
);

/** FIX-42: “If I sell this, what will I earn?” The server answers with the real calculator. */
export const EstimateForm = ({ path }: { readonly path: string }): ReactNode => {
  const [code, setCode] = useState('');
  const ask = useMutation({
    mutationFn: (body: object) => post<Estimate>(`${path}/estimate`, body),
  });
  return (
    <Load<Choices> path={`${path}/estimate`}>
      {({ products, states }) => {
        const product = products.find((item) => item.code === code) ?? products[0];
        if (!product)
          return (
            <p className="empty">
              You have no commission plan yet, so there is nothing to work out.
            </p>
          );
        const perEmployee = product.basis === 'LIVES';
        const life = product.line === 'LIFE' || product.line === 'ANNUITY';
        return (
          <div className="even">
            <Section title="The sale">
              <form
                className="stack"
                onSubmit={(event) => {
                  event.preventDefault();
                  const form = new FormValues(new FormData(event.currentTarget));
                  const age = form.optional('insuredAge');
                  ask.mutate({
                    productCode: product.code,
                    state: form.text('state'),
                    premium: form.text('premium').replaceAll(',', ''),
                    ...(perEmployee ? { employees: form.text('employees') } : {}),
                    ...(age ? { insuredAge: Number(age) } : {}),
                    ...(form.optional('faceAmount')
                      ? { faceAmount: form.text('faceAmount').replaceAll(',', '') }
                      : {}),
                  });
                }}
              >
                <Field label="Product">
                  <select
                    value={product.code}
                    onChange={(event) => {
                      setCode(event.target.value);
                      ask.reset();
                    }}
                  >
                    {products.map((item) => (
                      <option key={item.code} value={item.code}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="State">
                  {states.length > 0 ? (
                    <select name="state">
                      {states.map((state) => (
                        <option key={state}>{state}</option>
                      ))}
                    </select>
                  ) : (
                    <input
                      name="state"
                      required
                      maxLength={2}
                      pattern="[A-Z]{2}"
                      title="Two letters, like TX"
                    />
                  )}
                </Field>
                <Field
                  label={
                    product.basis === 'ACCOUNT_VALUE' ? 'Account value' : 'Premium for a full year'
                  }
                >
                  <input
                    name="premium"
                    required
                    inputMode="decimal"
                    pattern="[\d,]{1,15}(\.\d{1,2})?"
                    title="An amount like 2400"
                  />
                </Field>
                {perEmployee ? (
                  <Field label="Employees who enroll">
                    <input
                      name="employees"
                      required
                      inputMode="numeric"
                      pattern="\d{1,6}"
                      title="A whole number like 40"
                    />
                  </Field>
                ) : null}
                {life ? (
                  <div className="form-grid">
                    <Field label="Age of the insured" hint="Only if you know it">
                      <input
                        name="insuredAge"
                        inputMode="numeric"
                        pattern="\d{1,3}"
                        title="A whole number like 45"
                      />
                    </Field>
                    <Field label="Face amount" hint="Only if you know it">
                      <input
                        name="faceAmount"
                        inputMode="decimal"
                        pattern="[\d,]{1,15}(\.\d{1,2})?"
                        title="An amount like 250000"
                      />
                    </Field>
                  </div>
                ) : null}
                <Problem error={ask.error} />
                <div>
                  <button className="button main" disabled={ask.isPending}>
                    Work it out
                  </button>
                </div>
              </form>
            </Section>
            <div aria-live="polite">
              {ask.data ? (
                <EstimateResult estimate={ask.data} />
              ) : (
                <p className="empty">Fill in a sale to see what it would pay you.</p>
              )}
            </div>
          </div>
        );
      }}
    </Load>
  );
};
