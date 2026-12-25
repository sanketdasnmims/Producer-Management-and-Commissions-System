import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type AgentPlan, draftPlan, finishPlan, loadAgentSetup } from '../src/ai/agent.js';
import type { LanguageModel } from '../src/ai/language-model.js';
import type { Ctx } from '../src/modules/context.js';
import { TODAY, type World, createWorld, people } from './helpers.js';

type Setup = Awaited<ReturnType<typeof loadAgentSetup>>;
let world: World;
let setup: Setup;
beforeAll(async () => {
  world = await createWorld();
  const [me] = await world.db.system((tx) =>
    tx.query<{ id: string; tenantId: string }>(
      'SELECT id, tenant_id AS "tenantId" FROM app_user WHERE email = $1',
      [people.operations],
    ),
  );
  if (!me) throw new Error('Nobody in Operations.');
  setup = await world.db.tenant(me.tenantId, (tx) =>
    loadAgentSetup({
      tx,
      today: TODAY,
      via: 'UI',
      actor: { ...me, role: 'OPERATIONS' },
    } as unknown as Ctx),
  );
});
afterAll(() => world.close());

const ask = async (prompt: string, before: AgentPlan | null = null): Promise<AgentPlan> =>
  finishPlan(setup, await draftPlan({ prompt, earlier: before }, setup, null));

const heaped = (level: string, years: readonly [number, number], value: number, more = {}) => ({
  type: 'SET_RATE',
  planCode: 'LIFE_HEAPED',
  level,
  yearFrom: years[0],
  yearTo: years[1],
  value,
  ...more,
});
const FIRST = [1, 1] as const;
const LATER = [2, 99] as const;

/** Requests as people type them, and every change each one means. */
const REQUESTS: readonly (readonly [string, readonly object[]])[] = [
  [
    'From January 2027, producers in Florida selling Term 20 should get 85% in the first year on the Life heaped plan',
    [
      heaped('STREET', FIRST, 85, {
        state: 'FL',
        productCode: 'TERM20',
        effectiveFrom: '2027-01-01',
      }),
    ],
  ],
  [
    'Starting in March, pay general agencies 92% first year on life heaped',
    [heaped('GA', FIRST, 92, { state: null, productCode: null, effectiveFrom: '2027-03-01' })],
  ],
  [
    'We want to pay producers eighty-five percent in year one on the heaped plan starting next quarter',
    [heaped('STREET', FIRST, 85, { effectiveFrom: '2027-01-01' })],
  ],
  [
    'Can you bump renewals up by half a point for brokerage agencies on Life heaped from next year?',
    [heaped('BGA', LATER, 7.5, { effectiveFrom: '2027-01-01' })],
  ],
  [
    'Change the first-year commission for producers from 80% to 82% on Life heaped, effective 1 February 2027',
    [heaped('STREET', FIRST, 82, { effectiveFrom: '2027-02-01' })],
  ],
  [
    'On Life heaped give producers 82% first year and 6% on renewals from Jan 1, 2027',
    [heaped('STREET', FIRST, 82), heaped('STREET', LATER, 6)],
  ],
  [
    'Raise brokerage agency by 2 points and general agency by 1 point for the first year on Life heaped next year',
    [heaped('BGA', FIRST, 102), heaped('GA', FIRST, 91)],
  ],
  [
    'Producers in Florida and Texas should earn 84% on Whole Life 10 in the first year on Life heaped',
    [
      heaped('STREET', FIRST, 84, { state: 'FL', productCode: 'WL10' }),
      heaped('STREET', FIRST, 84, { state: 'TX', productCode: 'WL10' }),
    ],
  ],
  [
    'cut everyone on life level by 1 point from april',
    [
      ['BGA', 24],
      ['GA', 22],
      ['IMO', 25],
      ['STREET', 19],
    ].map(([level, value]) => ({
      planCode: 'LIFE_LEVEL',
      level,
      value,
      effectiveFrom: '2027-04-01',
    })),
  ],
  [
    'Agencies should get 16% on new P&C business: P&C new and renewal, first year, from January',
    [{ planCode: 'PC_STANDARD', level: 'AGENCY', yearFrom: 1, yearTo: 1, value: 16 }],
  ],
  [
    'Annuity single premium: producers in Florida now get 3.75%, starting January 15, 2027',
    [
      {
        planCode: 'ANNUITY_SINGLE',
        level: 'STREET',
        state: 'FL',
        value: 3.75,
        effectiveFrom: '2027-01-15',
      },
    ],
  ],
  [
    'Sam Rivera should report to Lakeside Agency from January 2027',
    [{ type: 'MOVE_PRODUCER', partyName: 'Sam Rivera', effectiveFrom: '2027-01-01' }],
  ],
  [
    'Please put Sam Rivera on the level life plan for life starting in February',
    [
      {
        type: 'ASSIGN_PLAN',
        partyName: 'Sam Rivera',
        planCode: 'LIFE_LEVEL',
        productLine: 'LIFE',
        effectiveFrom: '2027-02-01',
      },
    ],
  ],
  [
    "Don't require appointments in Ohio until the first sale",
    [{ type: 'SET_STATE_RULE', state: 'OH', appointmentRule: 'FIRST_BUSINESS' }],
  ],
  [
    'We need to appoint people in Texas before they sell, and give us 20 days to file',
    [{ type: 'SET_STATE_RULE', state: 'TX', appointmentRule: 'BEFORE_SALE', filingDays: 20 }],
  ],
  [
    'Anyone selling annuities in Florida must take the annuity suitability course',
    [
      {
        type: 'SET_TRAINING_RULE',
        productLine: 'ANNUITY',
        state: 'FL',
        course: 'Annuity suitability',
        required: true,
      },
    ],
  ],
  ["Don't send payments under $50", [{ type: 'SET_PARAMETER', key: 'min_payment', value: 50 }]],
  [
    'Wait 5 days after someone changes their bank account before we pay them',
    [{ type: 'SET_PARAMETER', key: 'bank_change_hold_days', value: 5 }],
  ],
  [
    'E&O cover has to be at least $2 million',
    [{ type: 'SET_PARAMETER', key: 'eo_limit_min', value: 2_000_000 }],
  ],
  [
    'Withhold 24% when there is no W-9',
    [{ type: 'SET_PARAMETER', key: 'withholding_pct', value: 24 }],
  ],
  [
    'We should answer disputes within 3 days',
    [{ type: 'SET_PARAMETER', key: 'dispute_due_days', value: 3 }],
  ],
  [
    'Let us pay six months of Term 20 commission up front',
    [{ type: 'SET_PRODUCT', productCode: 'TERM20', advanceMonths: 6 }],
  ],
  [
    'Stop paying Whole Life 10 early',
    [{ type: 'SET_PRODUCT', productCode: 'WL10', advanceMonths: 0 }],
  ],
  [
    'Run a contest called Spring Sprint for life next year in Texas: $500 for 20 policies',
    [
      {
        type: 'CREATE_INCENTIVE',
        name: 'Spring Sprint',
        productLine: 'LIFE',
        periodStart: '2027-01-01',
        periodEnd: '2027-12-31',
      },
    ],
  ],
  [
    'Set up a new plan called Starter Life on collected premium that pays producers 70% in the first year and 4% on renewals from March 2027',
    [
      { type: 'CREATE_PLAN', name: 'Starter Life', basis: 'COLLECTED' },
      { type: 'SET_RATE', level: 'STREET', yearFrom: 1, value: 70, effectiveFrom: '2027-03-01' },
      { type: 'SET_RATE', level: 'STREET', yearFrom: 2, yearTo: 99, value: 4 },
    ],
  ],
  [
    'Life heaped first year should be 80 for producers, 90 for general agencies and 101 for brokerage agencies',
    [heaped('STREET', FIRST, 80), heaped('GA', FIRST, 90), heaped('BGA', FIRST, 101)],
  ],
  [
    'Agency commission on P&C should go to 17% first year, 13% after',
    [
      { planCode: 'PC_STANDARD', level: 'AGENCY', yearFrom: 1, value: 17 },
      { planCode: 'PC_STANDARD', level: 'AGENCY', yearFrom: 2, yearTo: 99, value: 13 },
    ],
  ],
  [
    'bump up brokers in group to $5.50 per employee next month',
    [{ planCode: 'GROUP_PEPM', level: 'BROKER', value: 5.5, effectiveFrom: '2027-01-01' }],
  ],
  [
    'Remove the annuity best interest training requirement in Ohio',
    [{ type: 'SET_TRAINING_RULE', productLine: 'ANNUITY', state: 'OH', required: false }],
  ],
  [
    'hold payments for a week after bank changes',
    [{ type: 'SET_PARAMETER', key: 'bank_change_hold_days', value: 7 }],
  ],
];

describe('the agent understands everyday wording (FIX-38)', () => {
  it.each(REQUESTS)('%s', async (prompt, expected) => {
    const plan = await ask(prompt);
    expect(plan.questions).toEqual([]);
    expect(plan.steps.map((step) => step.change)).toMatchObject(expected);
    expect(plan.steps).toHaveLength(expected.length);
  });

  it('asks only for what is missing, and keeps what was given', async () => {
    const first = await ask('Producers should get more on Life heaped in the first year');
    expect(first.questions).toEqual(['What should the new rate be for Life heaped?']);
    const second = await ask('86', first);
    expect(second.questions).toEqual([]);
    expect(second.steps.map((step) => step.change)).toMatchObject([heaped('STREET', FIRST, 86)]);
  });

  it('takes several answers in turn, and asks each question once', async () => {
    const asked: string[] = [];
    let plan = await ask('Change the commission to 30% in Ohio');
    for (const answer of ['the heaped one', 'general agency', 'the first']) {
      asked.push(...plan.questions);
      plan = await ask(answer, plan);
    }
    expect(asked).toHaveLength(3);
    expect(new Set(asked).size).toBe(3);
    expect(plan.steps.map((step) => step.change)).toMatchObject([
      heaped('GA', FIRST, 30, { state: 'OH' }),
    ]);
  });

  it('never repeats a question when an answer does not help', async () => {
    const first = await ask('Set Life heaped to 30% in the first year');
    const second = await ask('purple', first);
    expect(second.questions).toHaveLength(1);
    expect(second.questions[0]).toMatch(/could not use "purple"/);
  });

  it('gives an answer only to the part it belongs to', async () => {
    const first = await ask('Set Life level to 22% for all; set the minimum payment to $40');
    expect(first.questions).toHaveLength(1);
    const second = await ask('all levels', first);
    expect(second.steps).toHaveLength(5);
  });

  it('starts fresh with a new request instead of joining it to the last question', async () => {
    const first = await ask('Set Life heaped to 30%');
    expect(first.questions).toHaveLength(1);
    const second = await ask('Set the minimum payment to $60', first);
    expect(second).toMatchObject({ questions: [], answers: [] });
    expect(second.steps.map((step) => step.change)).toMatchObject([
      { key: 'min_payment', value: 60 },
    ]);
    // Also when the new one has a question of its own.
    const third = await ask('Create a new plan for our Ohio agencies', first);
    expect(third.request).toMatch(/^Create/);
    expect(third.questions).toEqual(['What should the new plan be called?']);
  });

  it.each([
    ['Producers under 40 get 90% on Life heaped first year', /cannot limit a rate to "under 40"/],
    ["Change Sam Rivera's rate to 85%", /belong to a level, not to one producer/],
    ['Reduce Life level by 2% for everybody', /2 points.*78%.*2% of the rate.*78\.4%/],
    ['Pay producers 80% or 85% on Life heaped in the first year', /You gave 80% and 85%/],
  ])(
    'asks instead of changing pay for the wrong people or amount: %s',
    async (prompt, question) => {
      const plan = await ask(prompt);
      expect(plan.steps).toEqual([]);
      expect(plan.questions[0]).toMatch(question);
    },
  );

  it('works out a share of the rate once it knows that is meant', async () => {
    const first = await ask('Reduce Life level by 2% for producers');
    const change = async (answer: string) => (await ask(answer, first)).steps[0]?.change;
    expect(await change('points')).toMatchObject({ value: 18 });
    expect(await change('of the rate')).toMatchObject({ value: 19.6 });
  });

  it('says so when it leaves a date out, and never drops an exception', async () => {
    expect(
      (await ask('Set the minimum payment to $50 from March 1')).steps[0]?.change,
    ).toMatchObject({
      value: 50,
    });
    expect((await ask('Set the minimum payment to $50 from March 1')).refused[0]).toMatch(
      /start date was left out/,
    );
    expect(
      (await ask('Raise Life level by 1 point for all levels except producers')).questions[0],
    ).toMatch(/cannot leave some out/);
  });
});

describe('a rate change that goes against its own words (FIX-38)', () => {
  const BUMP =
    'Can you bump first year commission on Term 20 in Florida to 70% for agents starting Feb 1 2027';
  const values = (plan: AgentPlan) =>
    plan.steps.map(({ change }) => ('value' in change ? change.value : null));

  it('asks before a "bump" becomes a cut, and lists every level', async () => {
    const which = await ask(BUMP);
    const level = await ask('Life heaped', which);
    const cut = await ask('all levels', level);
    expect(cut.steps).toEqual([]);
    expect(cut.questions).toHaveLength(1);
    expect(cut.questions[0]).toMatch(/Producer is at 80%/);
    expect(cut.questions[0]).toMatch(/Brokerage agency is at 100%/);
    expect(cut.questions[0]).toMatch(
      /70% is a cut.*lower them to 70%, or did you mean another rate/,
    );

    // Once it is confirmed the plan appears, the question does not, and old and new rates are shown.
    const plan = await ask('yes', cut);
    expect(plan.questions).toEqual([]);
    expect(values(plan)).toEqual([70, 70, 70, 70]);
    expect(plan.steps.map((step) => step.say)).toContain(
      'Life heaped, Producer, FL, Term 20, year 1: 80% to 70% from Feb 1, 2027',
    );
    expect(plan.warnings).toEqual([
      'Every level would have the same rate, so uplines earn no override on these sales.',
    ]);
  });

  it.each([
    'yes',
    'Yes, please lower it',
    'Yes I really want to lower the rate for them',
    'lower it to 70%',
    '70%',
    'go ahead',
  ])('takes "%s" as a yes', async (answer) => {
    const asked = await ask('Bump producers to 70% in the first year on Life heaped');
    expect(asked.questions[0]).toBe(
      'Producer is at 80% now, so 70% is a cut. Do you want to lower it to 70%, or did you mean another rate?',
    );
    const plan = await ask(answer, asked);
    expect(plan.questions).toEqual([]);
    expect(values(plan)).toEqual([70]);
  });

  it('takes another rate, or asks for one', async () => {
    const asked = await ask('Bump producers to 70% in the first year on Life heaped');
    expect(values(await ask('I meant 87%', asked))).toEqual([87]);
    const no = await ask('no', asked);
    expect(no.steps).toEqual([]);
    expect(no.questions).toEqual(['What should the new rate be for Life heaped?']);
    expect(values(await ask('88', no))).toEqual([88]);
    // Another rate that is also a cut is asked about again, with its own number.
    expect((await ask('75%', asked)).questions[0]).toMatch(/75% is a cut/);
  });

  it('asks when "lower" would raise pay', async () => {
    const asked = await ask('Lower producers to 85% in the first year on Life heaped');
    expect(asked.steps).toEqual([]);
    expect(asked.questions[0]).toBe(
      'Producer is at 80% now, so 85% is a raise. Do you want to raise it to 85%, or did you mean another rate?',
    );
    expect(values(await ask('yes', asked))).toEqual([85]);
  });

  it('lists each level when some would go up and some down', async () => {
    const asked = await ask('Raise all levels to 95% in the first year on Life heaped');
    expect(asked.steps).toEqual([]);
    expect(asked.questions[0]).toMatch(/Producer would go up from 80% to 95%/);
    expect(asked.questions[0]).toMatch(/Brokerage agency would go down from 100% to 95%/);
    expect(values(await ask('yes', asked))).toEqual([95, 95, 95, 95]);
  });

  it.each([
    ['Raise producers to 85% in the first year on Life heaped', 85, '80% to 85%'],
    ['Set producers to 70% in the first year on Life heaped', 70, '80% to 70%'],
    ['Lower producers to 75% in the first year on Life heaped', 75, '80% to 75%'],
    ['Lower producers by 5 points in the first year on Life heaped', 75, '80% to 75%'],
  ])('needs no extra question for: %s', async (prompt, value, shown) => {
    const plan = await ask(prompt);
    expect(plan.questions).toEqual([]);
    expect(values(plan)).toEqual([value]);
    expect(plan.steps[0]?.say).toContain(shown);
    expect(plan.warnings).toEqual([]);
  });

  it.each([
    'Producers should get more on Life heaped first year: 75%',
    'Move producers up to 75% in the first year on Life heaped',
    'Give producers a raise to 75% first year on Life heaped',
  ])('reads the direction in: %s', async (prompt) => {
    expect((await ask(prompt)).questions[0]).toMatch(/75% is a cut/);
  });

  it('keeps the question open after an answer it cannot use', async () => {
    const asked = await ask('Bump producers to 70% in the first year on Life heaped');
    const lost = await ask('purple', asked);
    expect(lost.questions[0]).toMatch(/could not use "purple"/);
    expect(values(await ask('yes', lost))).toEqual([70]);
  });

  it('never gives one level two rates', async () => {
    const asked = await ask(
      'Set producers and general agencies to 70% and 60% first year on Life heaped',
    );
    expect(asked.steps).toEqual([]);
    expect(asked.questions[0]).toMatch(/which level each one is for/);
  });

  it('reads each verb with its own amount', async () => {
    const fine = await ask(
      'Raise producers to 85% and lower brokerage agencies to 97% in the first year on Life heaped',
    );
    expect(fine.questions).toEqual([]);
    expect(values(fine)).toEqual([85, 97]);
  });

  it('warns when an override goes to zero, and not when the gaps remain', async () => {
    const same = await ask('Set all levels to 90% in the first year on Life heaped');
    expect(same.questions).toEqual([]);
    expect(same.warnings).toEqual([
      'Every level would have the same rate, so uplines earn no override on these sales.',
    ]);
    const kept = await ask('Raise Life heaped by 1 point for all levels in the first year');
    expect(kept.steps).toHaveLength(4);
    expect(kept.warnings).toEqual([]);
    // One level can catch up with the next one too.
    const caught = await ask('Raise producers to 90% in the first year on Life heaped');
    expect(caught.questions).toEqual([]);
    expect(caught.warnings).toEqual([
      'General agency would earn no override on sales by Producer, because its rate would be no higher.',
    ]);
  });

  it('checks a plan from a model in the same way', async () => {
    const model = {
      extract: () =>
        Promise.resolve({
          title: 'Bump',
          changes: [
            heaped('STREET', FIRST, 70, {
              state: null,
              productCode: null,
              effectiveFrom: '2027-02-01',
            }),
          ],
          questions: [],
          refused: [],
        }),
    } as unknown as LanguageModel;
    const planned = async (prompt: string, before: AgentPlan | null) =>
      finishPlan(setup, await draftPlan({ prompt, earlier: before }, setup, model));
    const asked = await planned('Bump producers to 70% in the first year on Life heaped', null);
    expect(asked.steps).toEqual([]);
    expect(asked.questions[0]).toMatch(/70% is a cut/);
    const plan = await planned('yes', asked);
    expect(plan.questions).toEqual([]);
    expect(plan.steps[0]?.say).toContain('80% to 70%');
  });
});
