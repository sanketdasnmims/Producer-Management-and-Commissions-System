import { randomBytes } from 'node:crypto';
import { type IsoDate, addDays, addMonths, money } from '@pmc/domain';
import type { Database, Tx } from '../db/database.js';
import { postAdjustment } from '../modules/commissions.js';
import type { Ctx } from '../modules/context.js';
import { raiseDispute } from '../modules/disputes.js';
import { hashPassword } from '../modules/identity.js';
import { addDocument } from '../modules/documents.js';
import { addNote } from '../modules/messages.js';
import { answerStep, invite, startOnboarding } from '../modules/onboarding.js';
import type { Role } from '../modules/permissions.js';
import { type Frequency, approveRun, payRun, prepareRun } from '../modules/runs.js';
import { recordEvent, recordPolicy } from '../modules/sales.js';
import { DEMO_ISSUER } from '../ports/identity.js';
import type { Ports } from '../ports/registry.js';
import { AML_COURSE } from '../ports/sample.js';
import { type SeedParty, addParty, addRates, createRandom, insert, seedCtx } from './build.js';

export interface DemoUser {
  readonly email: string;
  readonly name: string;
  readonly role: Role;
  readonly party?: string;
  readonly seesSensitive?: boolean;
}

interface DemoTenant {
  readonly slug: string;
  readonly name: string;
  readonly brandColor: string;
  readonly users: readonly DemoUser[];
}

const NORTHFIELD: DemoTenant = {
  slug: 'northfield',
  name: 'Northfield Life & Casualty',
  brandColor: '#1d5fd0',
  users: [
    {
      email: 'grace@northfield.example',
      name: 'Grace Kim',
      role: 'OPERATIONS',
      seesSensitive: true,
    },
    { email: 'alex@northfield.example', name: 'Alex Morgan', role: 'OPERATIONS' },
    { email: 'sam@northfield.example', name: 'Sam Rivera', role: 'PRODUCER', party: 'Sam Rivera' },
    {
      email: 'john@northfield.example',
      name: 'John Carter',
      role: 'PRODUCER',
      party: 'John Carter',
    },
    {
      email: 'blueridge@northfield.example',
      name: 'Dana Whitfield, Blue Ridge Partners',
      role: 'PRODUCER',
      party: 'Blue Ridge Partners',
    },
  ],
};

const HARBOR: DemoTenant = {
  slug: 'harbor',
  name: 'Harbor Group Benefits',
  brandColor: '#1f4e79',
  users: [
    { email: 'ana@harbor.example', name: 'Ana Lopes', role: 'OPERATIONS', seesSensitive: true },
    { email: 'marcus@harbor.example', name: 'Marcus Reed', role: 'OPERATIONS' },
    {
      email: 'felicity@harbor.example',
      name: 'Felicity Ward',
      role: 'PRODUCER',
      party: 'Felicity Ward',
    },
  ],
};

export const DEMO_USERS: readonly (DemoUser & { readonly tenant: string })[] = [
  NORTHFIELD,
  HARBOR,
].flatMap((tenant) => tenant.users.map((user) => ({ ...user, tenant: tenant.name })));

const ANNUITY_COURSE = 'Annuity best interest';

const PEOPLE: readonly SeedParty[] = [
  {
    name: 'Summit Marketing',
    kind: 'BUSINESS',
    npn: '10020010',
    level: 'IMO',
    states: ['TX', 'OH', 'FL'],
    authorities: ['LIFE', 'HEALTH'],
  },
  {
    name: 'Blue Ridge Partners',
    kind: 'BUSINESS',
    npn: '10020021',
    level: 'BGA',
    upline: 'Summit Marketing',
    states: ['TX', 'OH', 'FL'],
    authorities: ['LIFE', 'HEALTH'],
  },
  {
    name: 'Lakeside Agency',
    kind: 'BUSINESS',
    npn: '10020032',
    level: 'GA',
    upline: 'Blue Ridge Partners',
    states: ['TX', 'OH'],
    authorities: ['LIFE'],
  },
  {
    name: 'John Carter',
    npn: '10020043',
    level: 'STREET',
    upline: 'Lakeside Agency',
    states: ['TX', 'OH'],
    authorities: ['LIFE', 'PROPERTY_CASUALTY'],
    courses: [ANNUITY_COURSE],
  },
  {
    name: 'Sam Rivera',
    npn: '10020054',
    level: 'STREET',
    upline: 'Lakeside Agency',
    states: ['TX', 'OH', 'FL'],
    authorities: ['LIFE'],
    advanceMonths: 9,
  },
  {
    name: 'Maya Chen',
    npn: '10020065',
    level: 'STREET',
    upline: 'Blue Ridge Partners',
    states: ['FL', 'OH'],
    authorities: ['LIFE'],
    courses: [ANNUITY_COURSE],
  },
  {
    name: 'Priya Natarajan',
    npn: '10020076',
    level: 'STREET',
    upline: 'Lakeside Agency',
    states: ['TX', 'FL'],
    authorities: ['LIFE'],
    advanceMonths: 6,
  },
  {
    name: 'Tom Becker',
    npn: '10020081',
    level: 'STREET',
    upline: 'Blue Ridge Partners',
    states: ['OH'],
    authorities: ['LIFE'],
    sellsAnnuities: true,
  },
  {
    name: 'Harmon Insurance Agency',
    kind: 'BUSINESS',
    npn: '10020092',
    level: 'AGENCY',
    states: ['TX', 'OH'],
    authorities: ['PROPERTY_CASUALTY'],
    channel: 'AGENCY',
    frequency: 'QUARTERLY',
  },
  {
    name: 'Alder Benefits',
    kind: 'BUSINESS',
    npn: '10020103',
    level: 'BROKER',
    states: ['TX', 'OH', 'FL'],
    authorities: ['HEALTH'],
    channel: 'BROKER',
  },
];

const addUsers = async (
  tx: Tx,
  tenantId: string,
  users: readonly DemoUser[],
  parties: ReadonlyMap<string, string>,
): Promise<Map<string, string>> => {
  const ids = new Map<string, string>();
  for (const user of users) {
    const id = await insert(tx, 'app_user', {
      tenant_id: tenantId,
      email: user.email,
      name: user.name,
      role: user.role,
      sees_sensitive: user.seesSensitive ?? false,
      party_id: (user.party && parties.get(user.party)) ?? null,
      // Nobody knows these. Demo sign-in works by choosing a person, and only in demo mode.
      password_hash: await hashPassword(randomBytes(24).toString('hex')),
    });
    ids.set(user.name, id);
  }
  return ids;
};

/** Plans, rates, products and rules for a carrier that sells every line. */
const addNorthfieldSetup = async (tx: Tx, start: IsoDate, today: IsoDate): Promise<void> => {
  const plans = [
    { code: 'LIFE_LEVEL', name: 'Life level', method: 'PERCENT', basis: 'COLLECTED' },
    { code: 'LIFE_HEAPED', name: 'Life heaped', method: 'PERCENT', basis: 'COLLECTED' },
    { code: 'ANNUITY_SINGLE', name: 'Annuity single premium', method: 'PERCENT', basis: 'WRITTEN' },
    { code: 'ANNUITY_TRAIL', name: 'Annuity trail', method: 'TRAIL', basis: 'ACCOUNT_VALUE' },
    { code: 'PC_STANDARD', name: 'P&C new and renewal', method: 'PERCENT', basis: 'WRITTEN' },
    { code: 'GROUP_PEPM', name: 'Group per employee', method: 'PEPM', basis: 'LIVES' },
    {
      code: 'GROUP_GRADED',
      name: 'Group graded scale',
      method: 'MARGINAL_TIER',
      basis: 'COLLECTED',
      bands: JSON.stringify([
        { upTo: '10000', ratePct: '10' },
        { upTo: '50000', ratePct: '5' },
        { upTo: null, ratePct: '2' },
      ]),
    },
  ];
  for (const plan of plans) await insert(tx, 'commission_plan', plan);
  await addRates(tx, 'LIFE_LEVEL', start, [
    ['STREET', 1, 99, 20],
    ['GA', 1, 99, 23],
    ['BGA', 1, 99, 25],
    ['IMO', 1, 99, 26],
  ]);
  await addRates(tx, 'LIFE_HEAPED', start, [
    ['STREET', 1, 1, 80],
    ['STREET', 2, 99, 5],
    ['GA', 1, 1, 90],
    ['GA', 2, 99, 6],
    ['BGA', 1, 1, 100],
    ['BGA', 2, 99, 7],
    ['IMO', 1, 1, 105],
    ['IMO', 2, 99, 7.5],
  ]);
  await addRates(tx, 'ANNUITY_SINGLE', start, [
    ['STREET', 1, 1, 4],
    ['STREET', 1, 1, 3.5, 'FL'],
    ['GA', 1, 1, 4.5],
    ['BGA', 1, 1, 5],
    ['IMO', 1, 1, 5.25],
  ]);
  await addRates(tx, 'ANNUITY_TRAIL', start, [['STREET', 1, 99, 0.25]]);
  await addRates(tx, 'PC_STANDARD', start, [
    ['AGENCY', 1, 1, 15],
    ['AGENCY', 2, 99, 12],
    ['STREET', 1, 1, 12],
    ['STREET', 2, 99, 10],
  ]);
  await addRates(tx, 'GROUP_PEPM', start, [['BROKER', 1, 99, 4]]);
  const heapedReturn = JSON.stringify({
    kind: 'MONTH_BANDS',
    bands: [
      { throughMonth: 6, pct: '100' },
      { throughMonth: 12, pct: '50' },
    ],
  });
  const products = [
    ['WL10', 'Whole Life 10', 'LIFE', 'LIFE', 1200, heapedReturn],
    ['TERM20', 'Term 20', 'LIFE', 'LIFE', 240, '{"kind":"NONE"}'],
    ['FIA7', 'Fixed Index Annuity 7', 'ANNUITY', 'LIFE', 84, heapedReturn],
    ['HOME', 'Homeowners', 'PC', 'PROPERTY_CASUALTY', 12, '{"kind":"UNEARNED_PREMIUM"}'],
    ['AUTO', 'Personal Auto', 'PC', 'PROPERTY_CASUALTY', 6, '{"kind":"UNEARNED_PREMIUM"}'],
    ['GDENT', 'Group Dental', 'GROUP', 'HEALTH', 12, '{"kind":"NONE"}'],
    ['GDIS', 'Group Disability', 'GROUP', 'HEALTH', 12, '{"kind":"NONE"}'],
  ] as const;
  for (const [code, name, line, authority, term, rule] of products) {
    await insert(tx, 'product', {
      code,
      name,
      product_line: line,
      line_of_authority: authority,
      term_months: term,
      chargeback_rule: rule,
    });
  }
  // Made-up fees and hours, so the screens have something to show. They are not state rules.
  for (const [state, rule, days, fee, renewal, hours] of [
    ['TX', 'FIRST_BUSINESS', 30, 11, 11, 24],
    ['OH', 'FIRST_BUSINESS', 30, 16, 21, 24],
    ['FL', 'BEFORE_SALE', 45, 61, 61, 24],
    ['CO', 'NONE', 15, null, null, null],
  ] as const) {
    await tx.query(
      `INSERT INTO state_rule (state, appointment_rule, filing_days, appointment_fee, renewal_fee, education_hours, education_kinds)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [state, rule, days, fee, renewal, hours, hours ? { ETHICS: 3 } : {}],
    );
  }
  await insert(tx, 'training_rule', { product_line: 'ANNUITY', course: ANNUITY_COURSE });
  for (const line of ['LIFE', 'ANNUITY'])
    await insert(tx, 'training_rule', { product_line: line, course: AML_COURSE });
  for (const [name, kind, hours] of [
    ['Ethics for producers', 'ETHICS', 3],
    ['State law and products', 'GENERAL', 12],
    [ANNUITY_COURSE, 'ANNUITY', 4],
  ] as const)
    await insert(tx, 'course', {
      name,
      kind,
      hours,
      provider: 'Sample Learning',
      link: 'https://example.com/courses',
      effective_from: addMonths(today, -12),
    });
  const year = Number(today.slice(0, 4));
  await insert(tx, 'incentive_program', {
    name: `Life leaders ${year}`,
    product_line: 'LIFE',
    period_start: `${year}-01-01`,
    period_end: `${year}-12-31`,
    levels: JSON.stringify([
      { name: 'Silver', bonusPct: '1', gates: [{ measure: 'PREMIUM', atLeast: '20000' }] },
      {
        name: 'Gold',
        bonusPct: '2.5',
        gates: [
          { measure: 'PREMIUM', atLeast: '40000' },
          { measure: 'PERSISTENCY_13', atLeast: '85' },
        ],
      },
      {
        name: 'Platinum',
        bonusPct: '4',
        gates: [
          { measure: 'PREMIUM', atLeast: '80000' },
          { measure: 'PERSISTENCY_13', atLeast: '90' },
          { measure: 'GROWTH', atLeast: '10' },
        ],
      },
    ]),
  });
};

type Step = { readonly date: IsoDate; readonly run: (ctx: Ctx) => Promise<unknown> };

const CUSTOMERS = [
  'Avery',
  'Bennett',
  'Castillo',
  'Dawson',
  'Ellis',
  'Foster',
  'Grant',
  'Hayes',
  'Ibarra',
  'Jensen',
  'Khan',
  'Lowe',
  'Mercer',
  'Nolan',
  'Ortiz',
  'Pruitt',
  'Quinn',
  'Rowe',
  'Sato',
  'Tran',
  'Usman',
  'Vance',
  'Walsh',
  'Young',
];

/** Two years of sales, premium and lapses, in date order, through the same use cases as live work. */
const northfieldBusiness = (
  start: IsoDate,
  today: IsoDate,
  ids: ReadonlyMap<string, string>,
  ports: Ports,
): Step[] => {
  const random = createRandom(42);
  const steps: Step[] = [];
  const idOf = (name: string): string => ids.get(name) ?? '';
  let serial = 200_000;
  const annualDates = (from: IsoDate, months: number, end: IsoDate | null): IsoDate[] => {
    const dates: IsoDate[] = [];
    for (let date = from; date <= today && (!end || date < end); date = addMonths(date, months)) {
      dates.push(date);
    }
    return dates;
  };
  const sell = (sale: {
    readonly number?: string;
    readonly product: string;
    readonly state: string;
    readonly date: IsoDate;
    readonly annual: number;
    readonly sellers: readonly (readonly [name: string, plan: string, pct: number])[];
    readonly events: 'WRITTEN' | 'ANNUAL' | 'MONTHLY' | 'LIVES';
    readonly termMonths: number;
    readonly ends?: {
      readonly after: number;
      readonly reason: 'LAPSED' | 'CANCELLED' | 'FREE_LOOK';
    };
    readonly lives?: number;
  }): void => {
    serial += 1;
    const number = sale.number ?? `NL-${serial}`;
    const customer = `${CUSTOMERS[Math.floor(random() * CUSTOMERS.length)]} ${sale.product.startsWith('G') ? 'Industries' : 'family'}`;
    const annual = money(sale.annual);
    const monthly = money(sale.annual / 12);
    const end = sale.ends ? addMonths(sale.date, sale.ends.after) : null;
    steps.push({
      date: sale.date,
      run: async (ctx) => {
        await recordPolicy(ctx, ports, {
          number,
          productCode: sale.product,
          state: sale.state,
          customer,
          saleDate: sale.date,
          effectiveOn: sale.date,
          termEndsOn: addMonths(sale.date, sale.termMonths),
          annualPremium: annual,
          monthlyPremium: monthly,
          sellers: sale.sellers.map(([name, planCode, pct]) => ({
            partyId: idOf(name),
            planCode,
            premiumPct: String(pct),
          })),
        });
        await recordEvent(ctx, {
          sourceEventId: `${number}-issued`,
          policyNumber: number,
          kind: 'ISSUED',
          amount: annual,
          date: sale.date,
        });
      },
    });
    const event = (
      kind: 'COLLECTED' | 'ENROLLMENT' | 'ISSUED',
      date: IsoDate,
      amount: string,
    ): void => {
      steps.push({
        date,
        run: (ctx) =>
          recordEvent(ctx, {
            sourceEventId: `${number}-${kind.toLowerCase()}-${date}`,
            policyNumber: number,
            kind,
            amount,
            date,
          }),
      });
    };
    if (sale.events === 'ANNUAL') {
      for (const date of annualDates(sale.date, 12, end)) event('COLLECTED', date, annual);
    } else if (sale.events === 'MONTHLY') {
      for (const date of annualDates(sale.date, 1, end)) event('COLLECTED', date, monthly);
    } else if (sale.events === 'LIVES') {
      for (const date of annualDates(sale.date, 1, end))
        event('ENROLLMENT', date, String(sale.lives));
    } else {
      for (const date of annualDates(sale.date, sale.termMonths, end).slice(1))
        event('ISSUED', date, annual);
    }
    if (sale.ends && end && end <= today) {
      const { reason } = sale.ends;
      steps.push({
        date: end,
        run: (ctx) =>
          recordEvent(ctx, {
            sourceEventId: `${number}-ended`,
            policyNumber: number,
            kind: 'ENDED',
            reason,
            date: end,
          }),
      });
    }
  };

  // The worked example from the specification: one sale, two sellers, two methods.
  sell({
    number: 'NL-100200',
    product: 'WL10',
    state: 'TX',
    date: addDays(today, -40),
    annual: 12_000,
    sellers: [
      ['John Carter', 'LIFE_LEVEL', 60],
      ['Sam Rivera', 'LIFE_HEAPED', 40],
    ],
    events: 'ANNUAL',
    termMonths: 1200,
  });
  // An advance that was not earned before the policy lapsed, so recovery is still running.
  sell({
    number: 'NL-100300',
    product: 'TERM20',
    state: 'TX',
    date: addDays(addMonths(today, -3), 10),
    annual: 5400,
    sellers: [['Priya Natarajan', 'LIFE_HEAPED', 100]],
    events: 'MONTHLY',
    termMonths: 240,
    ends: { after: 2, reason: 'LAPSED' },
  });
  // Held: Tom sold an annuity before he took the course Ohio needs.
  sell({
    number: 'NL-100400',
    product: 'FIA7',
    state: 'OH',
    date: addDays(today, -12),
    annual: 60_000,
    sellers: [['Tom Becker', 'ANNUITY_SINGLE', 100]],
    events: 'WRITTEN',
    termMonths: 84,
  });

  const lifeSellers = [
    ['John Carter', 'LIFE_LEVEL', ['TX', 'OH']],
    ['Sam Rivera', 'LIFE_HEAPED', ['TX', 'OH', 'FL']],
    ['Maya Chen', 'LIFE_HEAPED', ['FL', 'OH']],
    ['Priya Natarajan', 'LIFE_HEAPED', ['TX', 'FL']],
    ['Tom Becker', 'LIFE_LEVEL', ['OH']],
  ] as const;
  for (let month = 0; addMonths(start, month) < today; month += 1) {
    for (const [name, plan, states] of lifeSellers) {
      const date = addDays(addMonths(start, month), Math.floor(random() * 26));
      if (date > today || random() < 0.25) continue;
      const lapses = random() < 0.12;
      const advanced = name === 'Priya Natarajan' || name === 'Sam Rivera';
      const monthly = advanced && month > 20;
      const product = monthly || random() < 0.4 ? 'TERM20' : 'WL10';
      sell({
        product,
        state: states[Math.floor(random() * states.length)] ?? 'OH',
        date,
        annual: 1200 + Math.floor(random() * 60) * 100,
        sellers: [[name, plan, 100]],
        events: monthly ? 'MONTHLY' : 'ANNUAL',
        termMonths: product === 'TERM20' ? 240 : 1200,
        ...(lapses
          ? { ends: { after: 2 + Math.floor(random() * 11), reason: 'LAPSED' as const } }
          : {}),
      });
    }
    const pcDate = addDays(addMonths(start, month), Math.floor(random() * 26));
    if (pcDate <= today) {
      sell({
        product: random() < 0.6 ? 'HOME' : 'AUTO',
        state: random() < 0.5 ? 'TX' : 'OH',
        date: pcDate,
        annual: 900 + Math.floor(random() * 30) * 100,
        sellers: [['Harmon Insurance Agency', 'PC_STANDARD', 100]],
        events: 'WRITTEN',
        termMonths: 12,
        ...(random() < 0.15 ? { ends: { after: 5, reason: 'CANCELLED' as const } } : {}),
      });
    }
    if (month % 4 === 1) {
      sell({
        product: 'FIA7',
        state: 'FL',
        date: addDays(addMonths(start, month), 9),
        annual: 40_000 + Math.floor(random() * 8) * 10_000,
        sellers: [['Maya Chen', 'ANNUITY_SINGLE', 100]],
        events: 'WRITTEN',
        termMonths: 84,
      });
    }
  }
  sell({
    product: 'GDENT',
    state: 'TX',
    date: addMonths(today, -8),
    annual: 86_400,
    sellers: [['Alder Benefits', 'GROUP_PEPM', 100]],
    events: 'LIVES',
    lives: 180,
    termMonths: 12,
  });
  sell({
    product: 'GDIS',
    state: 'OH',
    date: addMonths(today, -6),
    annual: 72_000,
    sellers: [['Alder Benefits', 'GROUP_GRADED', 100]],
    events: 'MONTHLY',
    termMonths: 12,
  });
  return steps;
};

const lastDayOfMonth = (date: IsoDate): IsoDate =>
  addDays(`${addMonths(`${date.slice(0, 7)}-01`, 1)}`, -1);

/** Plays the business forward, closing each month with a run that two people handle. */
const play = async (
  tx: Tx,
  users: ReadonlyMap<string, string>,
  people: { readonly preparer: string; readonly approver: string },
  steps: readonly Step[],
  period: { readonly start: IsoDate; readonly today: IsoDate; readonly quarterly: boolean },
): Promise<void> => {
  const as = (name: string, today: IsoDate): Ctx => seedCtx(tx, users.get(name) ?? '', name, today);
  const ordered = [...steps].sort((a, b) => a.date.localeCompare(b.date));
  let next = 0;
  const playUntil = async (date: IsoDate): Promise<void> => {
    for (let step = ordered[next]; step && step.date <= date; step = ordered[next]) {
      await step.run(as(people.preparer, step.date));
      next += 1;
    }
  };
  for (
    let month = lastDayOfMonth(period.start);
    month < period.today;
    month = lastDayOfMonth(addDays(month, 1))
  ) {
    await playUntil(month);
    const quarterEnds = [3, 6, 9, 12].includes(Number(month.slice(5, 7)));
    const due: Frequency[] = [
      'MONTHLY',
      ...(period.quarterly && quarterEnds ? (['QUARTERLY'] as const) : []),
    ];
    for (const frequency of due) {
      const id = await prepareRun(as(people.preparer, month), { frequency, periodEnd: month });
      await approveRun(as(people.approver, month), id);
      await payRun(as(people.approver, month), id);
    }
  }
  await playUntil(period.today);
};

const createTenant = async (
  db: Database,
  tenant: DemoTenant,
  fill: (tx: Tx, today: IsoDate) => Promise<Map<string, string>>,
  finish: (tx: Tx, parties: Map<string, string>, users: Map<string, string>) => Promise<void>,
  today: IsoDate,
): Promise<void> => {
  const id = await db.system((tx) =>
    insert(tx, 'tenant', {
      slug: tenant.slug,
      name: tenant.name,
      brand_color: tenant.brandColor,
      uses_sample_data: true,
    }),
  );
  const parties = await db.tenant(id, async (tx) => {
    await tx.query(
      `INSERT INTO level (code, name) VALUES ('IMO', 'Marketing organization'), ('BGA', 'Brokerage agency'),
         ('GA', 'General agency'), ('AGENCY', 'Agency'), ('BROKER', 'Broker'), ('STREET', 'Producer')`,
    );
    return fill(tx, today);
  });
  const users = await db.system((tx) => addUsers(tx, id, tenant.users, parties));
  await db.tenant(id, (tx) => finish(tx, parties, users));
};

const seedNorthfield = (db: Database, ports: Ports, today: IsoDate): Promise<void> => {
  const start = `${addMonths(today, -26).slice(0, 7)}-01`;
  const dates = { start: addMonths(start, -6), end: addMonths(today, 15) };
  return createTenant(
    db,
    NORTHFIELD,
    async (tx) => {
      await addNorthfieldSetup(tx, dates.start, today);
      const ids = new Map<string, string>();
      for (const person of PEOPLE) {
        const extra = person.name === 'John Carter' ? { licenseEnds: addDays(today, 24) } : {};
        ids.set(person.name, await addParty(tx, { ...person, ...extra }, dates, ids));
      }
      // Approved in Georgia, which appoints with the first application, so their fees wait.
      for (const [index, name] of ['Priya Natarajan', 'Maya Chen'].entries()) {
        const party_id = ids.get(name);
        await insert(tx, 'license', {
          party_id,
          state: 'GA',
          number: `GA-SAMPLE-${index}`,
          line_of_authority: 'LIFE',
          status: 'ACTIVE',
          effective_from: dates.start,
          expires_on: dates.end,
        });
        await insert(tx, 'selling_authority', {
          party_id,
          state: 'GA',
          product_line: 'LIFE',
          status: 'APPROVED',
          asked_by: name,
          decided_by: 'Grace Kim',
          decided_at: addMonths(today, -7 + index * 3),
        });
        await tx.query(
          `UPDATE simulated_registry SET record = jsonb_set(record, '{licenses}', record->'licenses' || jsonb_build_object(
             'state', 'GA', 'number', $2::text, 'lineOfAuthority', 'LIFE', 'status', 'ACTIVE',
             'effectiveFrom', $3::text, 'expiresOn', $4::text))
           WHERE npn = (SELECT npn FROM party WHERE id = $1)`,
          [party_id, `GA-SAMPLE-${index}`, dates.start, dates.end],
        );
      }
      return ids;
    },
    async (tx, parties, users) => {
      await play(
        tx,
        users,
        { preparer: 'Alex Morgan', approver: 'Grace Kim' },
        northfieldBusiness(start, today, parties, ports),
        { start, today, quarterly: true },
      );
      await addHistory(tx, parties, today);
      const alex = seedCtx(tx, users.get('Alex Morgan') ?? '', 'Alex Morgan', today);
      await recordEvent(alex, {
        sourceEventId: 'NL-999999-collected',
        policyNumber: 'NL-999999',
        kind: 'COLLECTED',
        amount: '640.00',
        date: today,
      });
      // A fresh bank change, so the next run shows the hold working.
      await tx.query('UPDATE party SET bank_changed_on = $2 WHERE id = $1', [
        parties.get('Maya Chen'),
        addDays(today, -1),
      ]);
      await addDisputes(alex, parties);
      await addApplicants(alex, ports);
      await addRecords(alex, ports, parties);
    },
    today,
  );
};

/** Assignments and past applications, so the plan and onboarding screens have something to show. */
const addHistory = async (
  tx: Tx,
  parties: ReadonlyMap<string, string>,
  today: IsoDate,
): Promise<void> => {
  const start = addMonths(today, -30);
  const plans: readonly (readonly [name: string, line: string, plan: string])[] = [
    ['John Carter', 'LIFE', 'LIFE_LEVEL'],
    ['John Carter', 'ANNUITY', 'ANNUITY_SINGLE'],
    ['Sam Rivera', 'LIFE', 'LIFE_HEAPED'],
    ['Maya Chen', 'LIFE', 'LIFE_HEAPED'],
    ['Maya Chen', 'ANNUITY', 'ANNUITY_SINGLE'],
    ['Priya Natarajan', 'LIFE', 'LIFE_HEAPED'],
    ['Tom Becker', 'LIFE', 'LIFE_LEVEL'],
    ['Tom Becker', 'ANNUITY', 'ANNUITY_SINGLE'],
    ['Harmon Insurance Agency', 'PC', 'PC_STANDARD'],
    ['Alder Benefits', 'GROUP', 'GROUP_PEPM'],
  ];
  for (const [name, line, plan] of plans) {
    await insert(tx, 'plan_assignment', {
      party_id: parties.get(name),
      product_line: line,
      plan_code: plan,
      effective_from: start,
    });
  }
  let days = 2;
  for (const id of parties.values()) {
    // Every step comes before the contract starts, in the order it really happens.
    const applied = addDays(start, -20 - (days % 9));
    const decided = addDays(applied, (days % 7) + 3);
    await insert(tx, 'onboarding_case', {
      access_hash: `history-${id}`,
      party_id: id,
      status: 'APPROVED',
      requested_states: ['OH'],
      requested_lines: ['LIFE'],
      consent_at: applied,
      signed_at: applied,
      created_at: applied,
      submitted_at: addDays(applied, days % 3),
      decided_at: decided,
      updated_at: decided,
    });
    await tx.query(
      "UPDATE credential_check SET updated_at = $2 WHERE party_id = $1 AND kind IN ('BACKGROUND', 'SANCTIONS')",
      [id, addDays(applied, 2)],
    );
    days += 1;
  }
};

/** One question the numbers answer, and one real mistake that a person must confirm. */
const addDisputes = async (ctx: Ctx, parties: ReadonlyMap<string, string>): Promise<void> => {
  const maya = parties.get('Maya Chen') ?? '';
  const [line] = await ctx.tx.query<{ id: string }>(
    `SELECT id FROM commission_line WHERE party_id = $1 AND kind = 'COMMISSION' AND status = 'READY'
     ORDER BY seq DESC LIMIT 1`,
    [maya],
  );
  if (!line) return;
  await postAdjustment(ctx, {
    partyId: maya,
    amount: '-184.50',
    reason: 'Keyed against the wrong policy',
    correctsId: line.id,
  });
  const asMaya: Ctx = {
    ...ctx,
    via: 'PERSON',
    actor: { id: '', name: 'Maya Chen', partyId: maya, role: 'PRODUCER' },
  };
  await raiseDispute(asMaya, {
    partyId: maya,
    lineId: line.id,
    question: 'My commission on this policy is lower than my contract says. Why?',
  });
};

const addApplicants = async (ctx: Ctx, ports: Ports): Promise<void> => {
  const applicants = [
    { npn: '20030017', name: 'Riley Stone', lines: ['LIFE'], consents: true },
    { npn: '20030022', name: 'Jordan Blake', lines: ['LIFE', 'ANNUITY'], consents: true },
    { npn: '20030039', name: 'Casey Dunn', lines: ['PC'], consents: false },
  ] as const;
  for (const person of applicants) {
    const { token } = await startOnboarding(ctx, ports, {
      npn: person.npn,
      name: person.name,
      email: `${person.name.toLowerCase().replace(' ', '.')}@example.com`,
      states: ['OH'],
      lines: person.lines,
    });
    if (person.consents) await answerStep(ctx, ports, token, { step: 'consent', agreed: true });
  }
  // One applicant has been waiting for more than a week.
  await ctx.tx.query(
    `UPDATE onboarding_case c SET created_at = now() - interval '11 days'
     FROM party p WHERE p.id = c.party_id AND p.name = 'Casey Dunn'`,
  );
};

const paper = (title: string, lines: readonly string[]): Buffer =>
  Buffer.from([title, '', 'Fictional. Made for the demo.', '', ...lines].join('\n'));

/** Files, hours, notes and an invitation, so every tab of a producer has something on it. */
const addRecords = async (
  ctx: Ctx,
  ports: Ports,
  parties: ReadonlyMap<string, string>,
): Promise<void> => {
  const { tx, today } = ctx;
  const idOf = (name: string): string => parties.get(name) ?? '';
  for (const [name, id] of parties) {
    await tx.query(
      `UPDATE party SET phone = $2, address_line = $3, city = $4, postal_code = $5 WHERE id = $1`,
      [
        id,
        `(555) 01${String(10 + (name.length % 90)).padStart(2, '0')}-${String(1000 + name.length * 37).slice(0, 4)}`,
        `${100 + name.length * 7} Sample Street`,
        { TX: 'Austin', OH: 'Columbus', FL: 'Tampa' }[
          PEOPLE.find((person) => person.name === name)?.states[0] ?? 'OH'
        ] ?? 'Columbus',
        '00000',
      ],
    );
    await insert(tx, 'payment_method', {
      party_id: id,
      bank_name: 'Sample Bank',
      holder: name,
      account_type: 'CHECKING',
      account_last4: PEOPLE.find((person) => person.name === name)?.npn.slice(-4) ?? '0000',
      token: `sim_${name.length}`,
      added_by: 'Demo data',
    });
    if (name === 'Tom Becker') continue;
    await addDocument(ctx, ports, {
      partyId: id,
      kind: 'W9',
      name: `W-9 ${name}.txt`,
      mediaType: 'text/plain',
      contents: paper('FORM W-9 (SAMPLE)', [`Name: ${name}`, 'Taxpayer ID: not shown']),
      accepted: true,
    });
    await addDocument(ctx, ports, {
      partyId: id,
      kind: 'SIGNED_CONTRACT',
      name: `Producer contract ${name}.txt`,
      mediaType: 'text/plain',
      contents: paper('PRODUCER CONTRACT (SAMPLE)', [`Producer: ${name}`]),
      accepted: true,
    });
  }
  await addDocument(ctx, ports, {
    partyId: idOf('Tom Becker'),
    kind: 'W9',
    name: 'W-9 Tom Becker.txt',
    mediaType: 'text/plain',
    contents: paper('FORM W-9 (SAMPLE)', ['Name: Tom Becker', 'Taxpayer ID: not shown']),
  });
  for (const [name, state, hours, months] of [
    ['Sam Rivera', 'TX', 24, 4],
    ['Sam Rivera', 'OH', 24, 5],
    ['Sam Rivera', 'FL', 20, 3],
    ['John Carter', 'TX', 14, 6],
    ['John Carter', 'OH', 24, 6],
    ['Maya Chen', 'FL', 24, 2],
    ['Maya Chen', 'OH', 24, 2],
    ['Priya Natarajan', 'TX', 12, 3],
    ['Priya Natarajan', 'FL', 24, 3],
  ] as const) {
    for (const [course, kind, part] of [
      ['Ethics for producers', 'ETHICS', Math.min(3, hours)],
      ['State law and products', 'GENERAL', hours - Math.min(3, hours)],
    ] as const) {
      if (part === 0) continue;
      await insert(tx, 'education_credit', {
        party_id: idOf(name),
        state,
        course,
        kind,
        provider: 'Sample Learning',
        hours: part,
        completed_on: addMonths(today, -months),
      });
    }
  }
  // Goals, and a dashboard of saved reports to start from.
  for (const [name, measure, target] of [
    ['Sam Rivera', 'PREMIUM', '90000'],
    ['Blue Ridge Partners', 'PREMIUM', '250000'],
  ] as const)
    await insert(tx, 'goal', {
      party_id: idOf(name),
      year: Number(today.slice(0, 4)),
      measure,
      target,
      set_by: name,
    });
  const tiles = [];
  for (const [name, columns, chart, source] of [
    ['Premium by month', ['month', 'premium', 'policies'], 'MONTHS', 'SALES'],
    ['Premium by producer', ['producer', 'premium', 'policies'], 'BARS', 'SALES'],
    ['Pay by kind', ['kind', 'earned', 'held'], 'NONE', 'COMMISSION'],
    ['Licenses by state', ['state', 'licenses', 'people'], 'BARS', 'LICENSES'],
  ] as const) {
    const layout = { source, columns, chart, sort: null, descending: true };
    const reportId = await insert(tx, 'saved_report', {
      name,
      report: 'built',
      layout,
      period: 'LAST_12_MONTHS',
      created_by: 'Sample data',
    });
    tiles.push({ reportId, wide: chart === 'MONTHS' });
  }
  await insert(tx, 'dashboard', { name: 'Sales overview', tiles: JSON.stringify(tiles) });
  // Two cover certificates end soon, so the expiry list and warnings have work to show.
  for (const [name, days] of [
    ['Tom Becker', 60],
    ['Alder Benefits', 18],
  ] as const) {
    await tx.query(
      "UPDATE credential_check SET expires_on = $2 WHERE party_id = $1 AND kind = 'INSURANCE'",
      [idOf(name), addDays(today, days)],
    );
  }
  await addNote(ctx, 'party', idOf('Sam Rivera'), 'Prefers a call before noon.');
  await invite(ctx, ports, { email: 'taylor.quinn@example.com', name: 'Taylor Quinn' });
};

const seedHarbor = (db: Database, ports: Ports, today: IsoDate): Promise<void> => {
  const start = `${addMonths(today, -5).slice(0, 7)}-01`;
  const dates = { start: addMonths(start, -6), end: addMonths(today, 15) };
  return createTenant(
    db,
    HARBOR,
    async (tx) => {
      await insert(tx, 'commission_plan', {
        code: 'BROKER_PEPM',
        name: 'Broker per employee',
        method: 'PEPM',
        basis: 'LIVES',
      });
      await addRates(tx, 'BROKER_PEPM', dates.start, [
        ['BROKER', 1, 99, 5],
        ['AGENCY', 1, 99, 6],
      ]);
      await insert(tx, 'product', {
        code: 'DENTAL',
        name: 'Dental Plus',
        product_line: 'GROUP',
        line_of_authority: 'HEALTH',
        term_months: 12,
        chargeback_rule: '{"kind":"NONE"}',
      });
      const ids = new Map<string, string>();
      const people: readonly SeedParty[] = [
        {
          name: 'Pier Nine Agency',
          kind: 'BUSINESS',
          npn: '30040010',
          level: 'AGENCY',
          states: ['MA', 'NY'],
          authorities: ['HEALTH'],
        },
        {
          name: 'Felicity Ward',
          npn: '30040021',
          level: 'BROKER',
          upline: 'Pier Nine Agency',
          states: ['MA'],
          authorities: ['HEALTH'],
        },
      ];
      for (const person of people) ids.set(person.name, await addParty(tx, person, dates, ids));
      return ids;
    },
    async (tx, parties, users) => {
      const steps: Step[] = [];
      for (const [index, lives] of [120, 64, 210].entries()) {
        const number = `HB-${5001 + index}`;
        const sold = addDays(start, 4 + index * 6);
        steps.push({
          date: sold,
          run: (ctx) =>
            recordPolicy(ctx, ports, {
              number,
              productCode: 'DENTAL',
              state: 'MA',
              customer: ['Tidewater Foods', 'Copley Print Works', 'Alewife Robotics'][index] ?? '',
              saleDate: sold,
              effectiveOn: sold,
              termEndsOn: addMonths(sold, 12),
              annualPremium: money(lives * 480),
              monthlyPremium: money(lives * 40),
              sellers: [
                {
                  partyId: parties.get('Felicity Ward') ?? '',
                  planCode: 'BROKER_PEPM',
                  premiumPct: '100',
                },
              ],
            }),
        });
        for (let date = sold; date <= today; date = addMonths(date, 1)) {
          steps.push({
            date,
            run: (ctx) =>
              recordEvent(ctx, {
                sourceEventId: `${number}-${date}`,
                policyNumber: number,
                kind: 'ENROLLMENT',
                amount: String(lives),
                date,
              }),
          });
        }
      }
      await play(tx, users, { preparer: 'Ana Lopes', approver: 'Marcus Reed' }, steps, {
        start,
        today,
        quarterly: false,
      });
    },
    today,
  );
};

/** Fills an empty database with two fictional carriers. Does nothing if any carrier exists. */
export const seedDemo = async (db: Database, ports: Ports, today: IsoDate): Promise<boolean> => {
  const [existing] = await db.system((tx) => tx.query('SELECT 1 FROM tenant LIMIT 1'));
  if (existing) return false;
  await seedNorthfield(db, ports, today);
  await db.system((tx) =>
    tx.query(
      `INSERT INTO single_sign_on (tenant_id, label, issuer, client_id, client_secret, is_on, tested_at, tested_by)
       SELECT id, 'Northfield work account', $1, 'northfield-demo', $2, true, now(), 'Grace Kim'
       FROM tenant WHERE slug = 'northfield'`,
      [DEMO_ISSUER, ports.files.seal(randomBytes(24))],
    ),
  );
  await seedHarbor(db, ports, today);
  return true;
};
