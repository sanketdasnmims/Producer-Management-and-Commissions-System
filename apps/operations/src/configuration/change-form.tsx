import {
  COURSE_KINDS,
  courseKind,
  Drawer,
  Field,
  LINE_NAMES,
  Problem,
  type Change,
  type Configuration,
  Load,
  METHODS,
  PAID_ON,
  useSession,
  EffectNote,
  type PayEffect,
  post,
} from '@pmc/ui';
import type { ProgramLevel } from '@pmc/domain';
import { useMutation } from '@tanstack/react-query';
import { type ReactNode, useRef, useState } from 'react';
import { ProfitFields } from './profit.js';
import { LevelsEditor, firstLevel } from '../levels.js';

const TITLES: Record<string, string> = {
  SET_RATE: 'Change a rate',
  CREATE_PLAN: 'New commission plan',
  CREATE_PRODUCT: 'New product',
  SET_PLAN: 'Plan settings',
  SET_PRODUCT: 'Product settings',
  ASSIGN_PLAN: 'Put a producer on a plan',
  SET_STATE_RULE: 'Appointment rule',
  SET_TRAINING_RULE: 'Training rule',
  SET_PARAMETER: 'Change a limit',
  MOVE_PRODUCER: 'Move a producer',
  CREATE_INCENTIVE: 'New bonus program',
  SET_ENTITY: 'Insurance company',
  SET_HOLD_RULE: 'Payment hold',
  CREATE_PROFIT_PROGRAM: 'New profit program',
};

const text = (change: Change, key: string): string => {
  const value = change[key];
  return value === null || value === undefined
    ? ''
    : Array.isArray(value)
      ? value.join(', ')
      : String(value);
};
const options = (values: Record<string, string>): ReactNode =>
  Object.entries(values).map(([value, label]) => (
    <option key={value} value={value}>
      {label}
    </option>
  ));

const bandsText = (bands: unknown): string =>
  Array.isArray(bands)
    ? (bands as { upTo: string | null; ratePct: string }[])
        .map((band) => `${band.upTo ?? 'above'}: ${band.ratePct}%`)
        .join('\n')
    : '';

export const HOLD_KINDS: Record<string, string> = {
  AMOUNT_OVER: 'The payment is over an amount',
  NEW_PRODUCER: 'The producer was approved recently',
  NO_W9: 'There is no accepted W-9',
  OWES_OVER: 'The producer owes more than an amount',
  HOME_STATE: 'The producer lives in certain states',
};

const HoldFields = ({ change }: { readonly change: Change }) => {
  const { levels } = useSession();
  const [kind, setKind] = useState(text(change, 'kind') || 'AMOUNT_OVER');
  const chosen = (change.levels as string[] | undefined) ?? [];
  return (
    <>
      <Field label="Hold a payment when">
        <select name="kind" value={kind} onChange={(event) => setKind(event.target.value)}>
          {options(HOLD_KINDS)}
        </select>
      </Field>
      {['AMOUNT_OVER', 'OWES_OVER', 'NEW_PRODUCER'].includes(kind) ? (
        <Field label={kind === 'NEW_PRODUCER' ? 'Days after approval' : 'Amount, dollars'}>
          <input
            name="value"
            inputMode="decimal"
            required
            pattern="\d+(\.\d{1,2})?"
            defaultValue={text(change, 'value')}
          />
        </Field>
      ) : null}
      {kind === 'HOME_STATE' ? (
        <Field label="States" hint="Two letters each, such as OH, TX.">
          <input name="states" required defaultValue={text(change, 'states')} />
        </Field>
      ) : null}
      <Field label="Reason" hint="The producer reads this. Say what they can do.">
        <textarea
          name="reason"
          rows={2}
          required
          minLength={5}
          maxLength={200}
          defaultValue={text(change, 'reason')}
        />
      </Field>
      <fieldset className="stack tight">
        <legend>Only for these levels. None chosen means everyone.</legend>
        {Object.entries(levels).map(([code, label]) => (
          <label key={code} className="check">
            <input
              type="checkbox"
              name="levels"
              value={code}
              defaultChecked={chosen.includes(code)}
            />
            {label}
          </label>
        ))}
      </fieldset>
      <label className="check">
        <input type="checkbox" name="isOn" defaultChecked={change.isOn !== false} />
        This hold is on
      </label>
    </>
  );
};

const LINES = { '': 'Every line', ...LINE_NAMES };

const codes = (value: string): string[] => value.split(/[\s,;]+/).filter(Boolean);

/** Turns the form back into a change. Fields it does not show, such as record IDs, are kept. */
const collect = (change: Change, form: FormData): Change => {
  const read = (key: string): string => String(form.get(key) ?? '');
  const optional = (key: string): string | null => read(key) || null;
  const number = (key: string): number | null => (read(key) ? Number(read(key)) : null);
  /** Left out when it was unknown and still is, so an empty box never clears a saved value. */
  const given = (key: string, value: (key: string) => unknown): object =>
    read(key) || (change[key] !== undefined && change[key] !== null) ? { [key]: value(key) } : {};
  switch (change.type) {
    case 'SET_RATE':
      return {
        ...change,
        level: read('level'),
        productCode: optional('productCode'),
        state: optional('state')?.toUpperCase() ?? null,
        yearFrom: Number(read('yearFrom')),
        yearTo: Number(read('yearTo')),
        ageFrom: number('ageFrom'),
        ageTo: number('ageTo'),
        amountFrom: number('amountFrom'),
        amountTo: number('amountTo'),
        value: Number(read('value')),
        effectiveFrom: read('effectiveFrom'),
      };
    case 'CREATE_PLAN':
      return {
        type: change.type,
        code: read('code').toUpperCase(),
        name: read('name'),
        method: read('method'),
        basis: read('basis'),
        bands: read('bands')
          .split('\n')
          .filter((line) => line.trim() !== '')
          .map((line) => {
            const [upTo = '', ratePct = ''] = line
              .split(':')
              .map((part) => part.replace(/[%,$\s]/g, ''));
            return { upTo: /^\d/.test(upTo) ? upTo : null, ratePct };
          }),
      };
    case 'SET_PLAN':
      return {
        ...change,
        name: read('name'),
        renewalHierarchy: read('renewalHierarchy'),
        advanceCap: number('advanceCap'),
      };
    case 'SET_PRODUCT':
      return { ...change, name: read('name'), advanceMonths: number('advanceMonths') };
    case 'ASSIGN_PLAN':
      return {
        type: change.type,
        partyId: change.partyId,
        partyName: change.partyName,
        planCode: read('planCode') || change.planCode,
        productLine: read('productLine'),
        effectiveFrom: read('effectiveFrom'),
      };
    case 'CREATE_PRODUCT':
      return {
        type: change.type,
        code: read('code').toUpperCase(),
        name: read('name'),
        productLine: read('productLine'),
        termMonths: Number(read('termMonths')),
        chargeback: read('chargeback'),
      };
    case 'SET_STATE_RULE':
      return {
        type: change.type,
        state: read('state').toUpperCase(),
        appointmentRule: read('appointmentRule'),
        filingDays: Number(read('filingDays')),
        ...given('appointmentFee', optional),
        ...given('renewalFee', optional),
        ...given('educationHours', number),
        ...given('educationMonths', number),
        ...given('educationKinds', () =>
          Object.fromEntries(
            [...read('educationKinds').matchAll(/([a-z][a-z -]*?)\s*:\s*(\d+(?:\.\d+)?)/gi)].map(
              (part) => [
                Object.entries(COURSE_KINDS).find(
                  ([, label]) => label.toLowerCase() === part[1]?.trim().toLowerCase(),
                )?.[0] ??
                  (part[1] ?? '')
                    .trim()
                    .toUpperCase()
                    .replace(/[^A-Z]+/g, '_'),
                Number(part[2]),
              ],
            ),
          ),
        ),
      };
    case 'SET_TRAINING_RULE':
      return {
        type: change.type,
        productLine: read('productLine'),
        state: optional('state')?.toUpperCase() ?? null,
        course: read('course'),
        required: read('required') === 'yes',
      };
    case 'SET_PARAMETER': {
      const value = read('value');
      return {
        type: change.type,
        key: change.key,
        value:
          typeof change.value === 'boolean'
            ? value === 'true'
            : Array.isArray(change.value)
              ? value.split(',').map(Number)
              : Number(value),
      };
    }
    case 'CREATE_INCENTIVE':
      return {
        ...change,
        name: read('name'),
        productLine: optional('productLine'),
        periodStart: read('periodStart'),
        periodEnd: read('periodEnd'),
        levels: JSON.parse(read('levelsJson')) as ProgramLevel[],
        paySchedule: read('paySchedule'),
        finalAfterDays: Number(read('finalAfterDays')),
        filters: {
          levels: form.getAll('filterLevels').map(String),
          productCodes: form.getAll('filterProducts').map(String),
          states: codes(read('filterStates').toUpperCase()),
          npns: codes(read('filterNpns')),
        },
      };
    case 'CREATE_PROFIT_PROGRAM':
      return {
        type: change.type,
        name: read('name'),
        periodStart: read('periodStart'),
        periodEnd: read('periodEnd'),
        rules: {
          method: read('method'),
          minimumPremium: read('minimumPremium') || '0',
          bands: (
            JSON.parse(read('bandsJson') || '[]') as {
              lossRatioUpTo: string;
              growthAtLeast: string;
              pct: string;
            }[]
          ).map((band) => ({ ...band, growthAtLeast: band.growthAtLeast || null })),
          expensePct: read('expensePct') || '0',
          sharePct: read('sharePct') || '0',
          carriesLoss: form.get('carriesLoss') !== null,
          mostPaid: read('mostPaid') || null,
        },
      };
    case 'SET_HOLD_RULE':
      return {
        type: change.type,
        code: change.code ?? `HOLD_${Date.now().toString(36).toUpperCase()}`,
        kind: read('kind'),
        value: read('value') ? Number(read('value')) : null,
        states: codes(read('states').toUpperCase()),
        levels: form.getAll('levels').map(String),
        reason: read('reason'),
        isOn: form.get('isOn') !== null,
      };
    case 'SET_ENTITY':
      return {
        type: change.type,
        code: read('code').toUpperCase(),
        name: read('name'),
        naic: read('naic'),
        productCodes: form.getAll('productCodes').map(String),
      };
    default:
      return {
        ...change,
        productLine: optional('productLine'),
        effectiveFrom: read('effectiveFrom'),
      };
  }
};

/** The levels travel with the form in one hidden field, as they have no fixed number of inputs. */
const LevelFields = ({ start }: { readonly start: ProgramLevel[] | undefined }) => {
  const [levels, setLevels] = useState<ProgramLevel[]>(start ?? [firstLevel]);
  return (
    <>
      <input type="hidden" name="levelsJson" value={JSON.stringify(levels)} />
      <LevelsEditor levels={levels} change={setLevels} />
    </>
  );
};

/** A rate for one product goes before the plan's rate for every product. */
const ProductSelect = ({ now }: { readonly now: string }) => (
  <Load<Configuration> path="/configuration">
    {({ products }) => (
      <Field label="Product">
        <select name="productCode" defaultValue={now}>
          {options({
            '': 'Every product',
            ...Object.fromEntries(products.map((product) => [product.code, product.name])),
          })}
        </select>
      </Field>
    )}
  </Load>
);

const ProductChecks = ({
  name,
  title,
  chosen,
}: {
  readonly name: string;
  readonly title: string;
  readonly chosen: readonly string[];
}) => (
  <Load<Configuration> path="/configuration">
    {({ products }) => (
      <fieldset className="stack tight">
        <legend>{title}</legend>
        {products.map((product) => (
          <label key={product.code} className="check">
            <input
              type="checkbox"
              name={name}
              value={product.code}
              defaultChecked={chosen.includes(product.code)}
            />
            {product.name}
          </label>
        ))}
      </fieldset>
    )}
  </Load>
);

type Filters = Configuration['programs'][number]['filters'];
/** Hidden until wanted, because most programs are for everyone. */
const ProgramFilters = ({ filters }: { readonly filters: Filters | undefined }) => {
  const { levels } = useSession();
  return (
    <details open={Object.values(filters ?? {}).some((list) => list.length > 0)}>
      <summary>Only some producers or products</summary>
      <div className="stack">
        <p className="quiet small">Leave a list empty to include everyone or everything.</p>
        <fieldset className="stack tight">
          <legend>Levels</legend>
          {Object.entries(levels).map(([code, label]) => (
            <label key={code} className="check">
              <input
                type="checkbox"
                name="filterLevels"
                value={code}
                defaultChecked={filters?.levels.includes(code) ?? false}
              />
              {label}
            </label>
          ))}
        </fieldset>
        <ProductChecks
          name="filterProducts"
          title="Products"
          chosen={filters?.productCodes ?? []}
        />
        <Field label="States" hint="Two letters each, such as OH, TX.">
          <input name="filterStates" defaultValue={filters?.states.join(', ')} />
        </Field>
        <Field label="Named producers" hint="One NPN on each line.">
          <textarea name="filterNpns" rows={3} defaultValue={filters?.npns.join('\n')} />
        </Field>
      </div>
    </details>
  );
};

/** The plan's own name, never only its code. */
const PlanName = ({ code }: { readonly code: string }) => (
  <Load<Configuration> path="/configuration">
    {({ plans }) => <p>{plans.find((plan) => plan.code === code)?.name ?? code}</p>}
  </Load>
);

const Fields = ({ change }: { readonly change: Change }) => {
  const { levels } = useSession();
  const input = (
    name: string,
    label: string,
    props: Record<string, unknown> = {},
    hint?: string,
  ) => (
    <Field label={label} hint={hint}>
      <input name={name} defaultValue={text(change, name)} required {...props} />
    </Field>
  );
  const select = (name: string, label: string, values: Record<string, string>) => (
    <Field label={label}>
      <select name={name} defaultValue={text(change, name)}>
        {options(values)}
      </select>
    </Field>
  );
  const day = { type: 'date' };
  const state = { maxLength: 2, required: false, placeholder: 'All states' };
  switch (change.type) {
    case 'SET_RATE':
      return (
        <>
          <PlanName code={String(change.planCode)} />
          <div className="form-grid">
            {input('value', 'New rate', { inputMode: 'decimal' })}
            {input('effectiveFrom', 'Starts', day, 'For policies sold from this day.')}
            {select('level', 'Level', levels)}
            {input('state', 'State', state)}
            <ProductSelect now={text(change, 'productCode')} />
            {input('yearFrom', 'From policy year', { type: 'number', min: 1, max: 99 })}
            {input(
              'yearTo',
              'To policy year',
              { type: 'number', min: 1, max: 99 },
              '99 means every later year.',
            )}
          </div>
          <details open={text(change, 'ageFrom') !== '' || text(change, 'amountFrom') !== ''}>
            <summary>Only for some ages or face amounts</summary>
            <div className="form-grid">
              {input('ageFrom', 'Ages from', { type: 'number', min: 0, max: 120, required: false })}
              {input('ageTo', 'to', { type: 'number', min: 0, max: 120, required: false })}
              {input('amountFrom', 'Face amount from', { inputMode: 'decimal', required: false })}
              {input('amountTo', 'to', { inputMode: 'decimal', required: false })}
            </div>
          </details>
        </>
      );
    case 'CREATE_PLAN':
      return (
        <>
          {input('name', 'Name')}
          {input('code', 'Code', {}, 'Capital letters, numbers and underscores.')}
          {select('method', 'How it pays', METHODS)}
          {select('basis', 'Paid on', PAID_ON)}
          <Field
            label="Tiers"
            hint="For tiered plans, one per line, such as 10000: 10%. Last line: above: 2%."
          >
            <textarea name="bands" rows={4} defaultValue={bandsText(change.bands)} />
          </Field>
        </>
      );
    case 'SET_PLAN':
      return (
        <>
          <PlanName code={String(change.planCode)} />
          {input('name', 'Name')}
          {select('renewalHierarchy', 'Who earns overrides on renewals', {
            AT_ISSUE: 'The uplines when it was sold',
            CURRENT: 'The uplines today',
          })}
          {input(
            'advanceCap',
            'Most to pay one producer early in 12 months, dollars',
            { inputMode: 'decimal', required: false },
            'Leave empty for no limit. An advance over it is made smaller, and they see why.',
          )}
        </>
      );
    case 'SET_PRODUCT':
      return (
        <>
          <p>{String(change.productCode)}</p>
          {input('name', 'Name')}
          {input(
            'advanceMonths',
            'Months of commission paid early',
            { type: 'number', min: 0, max: 12, required: false },
            'For example 6 for auto. Leave empty to follow each producer’s contract.',
          )}
        </>
      );
    case 'ASSIGN_PLAN':
      return (
        <>
          <p>
            Pay {String(change.partyName)}
            {Array.isArray(change.plans) ? '' : ` on ${String(change.planCode)}`}.
          </p>
          {Array.isArray(change.plans)
            ? select(
                'planCode',
                'Plan',
                Object.fromEntries(
                  (change.plans as { code: string; name: string }[]).map((plan) => [
                    plan.code,
                    plan.name,
                  ]),
                ),
              )
            : null}
          {select('productLine', 'For', LINE_NAMES)}
          {input('effectiveFrom', 'Starts', day, 'Sales from this day use this plan.')}
        </>
      );
    case 'CREATE_PRODUCT':
      return (
        <>
          {input('name', 'Name')}
          {input('code', 'Code', {}, 'Capital letters, numbers and underscores.')}
          {select('productLine', 'Product line', LINE_NAMES)}
          {input('termMonths', 'Policy term in months', { type: 'number', min: 1, max: 1200 })}
          {select('chargeback', 'If a policy ends early', {
            NONE: 'Take nothing back',
            UNEARNED_PREMIUM: 'Take back the unused share of the term',
            FIRST_YEAR: 'All in months 1 to 6, half in months 7 to 12',
          })}
        </>
      );
    case 'SET_STATE_RULE':
      return (
        <>
          {input('state', 'State', { maxLength: 2 })}
          {select('appointmentRule', 'Appoint', {
            BEFORE_SALE: 'Before the first sale',
            FIRST_BUSINESS: 'With the first sale',
            NONE: 'Not required',
          })}
          <div className="form-grid">
            {input('filingDays', 'Days to file', { type: 'number', min: 1, max: 90 })}
            {input('appointmentFee', 'Fee to appoint, dollars', {
              inputMode: 'decimal',
              required: false,
            })}
            {input('renewalFee', 'Fee to renew, dollars', {
              inputMode: 'decimal',
              required: false,
            })}
            {input('educationHours', 'Education hours', {
              type: 'number',
              min: 0,
              max: 100,
              required: false,
            })}
            {input('educationMonths', 'Every how many months', {
              type: 'number',
              min: 1,
              max: 60,
              required: false,
            })}
          </div>
          <Field
            label="Hours that must be of one type"
            hint="Such as Ethics: 3, Laws and rules: 2. Leave empty if any hours count."
          >
            <input
              name="educationKinds"
              defaultValue={Object.entries(
                (change.educationKinds as Record<string, number> | undefined) ?? {},
              )
                .map(([kind, hours]) => `${courseKind(kind)}: ${hours}`)
                .join(', ')}
            />
          </Field>
        </>
      );
    case 'SET_TRAINING_RULE':
      return (
        <>
          {input('course', 'Course')}
          {select('productLine', 'Product line', LINE_NAMES)}
          {input('state', 'State', state)}
          <Field label="Rule">
            <select name="required" defaultValue={change.required === false ? 'no' : 'yes'}>
              {options({ yes: 'Required before selling', no: 'No longer required' })}
            </select>
          </Field>
        </>
      );
    case 'SET_PARAMETER':
      return typeof change.value === 'boolean'
        ? select('value', String(change.label ?? 'Value'), { true: 'Yes', false: 'No' })
        : input(
            'value',
            String(change.label ?? 'Value'),
            { inputMode: 'decimal' },
            change.unit ? `In ${String(change.unit)}` : undefined,
          );
    case 'CREATE_INCENTIVE':
      return (
        <>
          {input('name', 'Name')}
          {select('productLine', 'Product line', LINES)}
          <div className="form-grid">
            {input('periodStart', 'Starts', day)}
            {input('periodEnd', 'Ends', day)}
          </div>
          <LevelFields start={change.levels as ProgramLevel[] | undefined} />
          <div className="form-grid">
            {select('paySchedule', 'When it pays', {
              ONCE: 'Once, when results are final',
              QUARTERLY: 'Every quarter so far, then the rest',
              MONTHLY: 'Every month so far, then the rest',
            })}
            <Field
              label="Days until results are final"
              hint="After the last day, so late endings still count."
            >
              <input
                name="finalAfterDays"
                type="number"
                min={0}
                max={365}
                required
                defaultValue={text(change, 'finalAfterDays') || '30'}
              />
            </Field>
          </div>
          <ProgramFilters filters={change.filters as Filters | undefined} />
        </>
      );
    case 'CREATE_PROFIT_PROGRAM':
      return <ProfitFields change={change} />;
    case 'SET_HOLD_RULE':
      return <HoldFields change={change} />;
    case 'SET_ENTITY':
      return (
        <>
          {input('name', 'Legal name')}
          <div className="form-grid">
            {input('code', 'Code in files', {
              pattern: '[A-Za-z0-9_]{2,20}',
              readOnly: Boolean(change.existing),
            })}
            {input('naic', 'NAIC company code', { pattern: '\\d{5}', required: false })}
          </div>
          <ProductChecks
            name="productCodes"
            title="Products it issues"
            chosen={(change.productCodes as string[] | undefined) ?? []}
          />
        </>
      );
    default:
      return (
        <>
          <p>
            {String(change.partyName)} moves under {String(change.uplineName)}.
          </p>
          {select('productLine', 'Product line', LINES)}
          {input('effectiveFrom', 'Starts', day, 'Sales before this day stay with the old upline.')}
        </>
      );
  }
};

/** One editor for every setting. The agent fills in this same form, so there is one way in. */
export const ChangeForm = ({
  change,
  save,
  close,
}: {
  readonly change: Change;
  readonly save: (change: Change) => Promise<void>;
  readonly close: () => void;
}) => {
  const add = useMutation({ mutationFn: save });
  const effect = useMutation({
    mutationFn: (next: Change) => post<PayEffect>('/changes/effect', next),
  });
  const form = useRef<HTMLFormElement>(null);
  return (
    <Drawer title={TITLES[change.type] ?? 'Change a setting'} close={close} beside>
      <form
        ref={form}
        className="stack"
        data-agent="change-form"
        onChange={() => effect.reset()}
        onSubmit={(event) => {
          event.preventDefault();
          add.mutate(collect(change, new FormData(event.currentTarget)));
        }}
      >
        <Fields change={change} />
        {effect.data ? <EffectNote effect={effect.data} /> : null}
        <Problem error={add.error ?? effect.error} />
        <div className="row">
          <button className="button main" data-agent="save-change" disabled={add.isPending}>
            Add to changes
          </button>
          {change.type === 'SET_RATE' || change.type === 'MOVE_PRODUCER' ? (
            <button
              type="button"
              className="button"
              disabled={effect.isPending}
              onClick={() => {
                if (form.current?.reportValidity())
                  effect.mutate(collect(change, new FormData(form.current)));
              }}
            >
              {effect.isPending ? 'Working it out' : 'See the effect on pay'}
            </button>
          ) : null}
        </div>
        <p className="quiet small">Nothing goes live until you test it and choose Go live.</p>
      </form>
    </Drawer>
  );
};
