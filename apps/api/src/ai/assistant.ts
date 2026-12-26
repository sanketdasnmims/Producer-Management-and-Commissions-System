import { type TraceStep, dec, formatDate, formatMoney } from '@pmc/domain';
import { LINE_LABELS, clearanceMap } from '../modules/clearance.js';
import { listAdvances, listLines } from '../modules/commissions.js';
import { type Ctx, isOperations } from '../modules/context.js';
import { estimateChoices, estimateSale } from '../modules/estimate.js';
import { listExpiries } from '../modules/expiries.js';
import { openStandings } from '../modules/incentives.js';
import { loadParameters } from '../modules/parameters.js';
import { educationFor } from '../modules/people.js';
import { listPriorities } from '../modules/priorities.js';
import { listPayments, nextPay } from '../modules/runs.js';
import { listPolicies } from '../modules/sales.js';
import { listWorkItems } from '../modules/work-items.js';
import type { Place } from './lookups.js';
import { answerFromContract } from './contract-answers.js';
import { namesPeriod, periodIn } from './period.js';
import type { Question } from './question.js';

export { partsOf, understand } from './question.js';

export interface Answer {
  readonly text: string;
  readonly steps: readonly TraceStep[];
  /** The term or rate the answer rests on, word for word. */
  readonly quote: string | null;
  /** Where the facts came from, as a place in the app. */
  readonly source: Place | null;
  /** Every place it drew on, when there is more than one. */
  readonly sources: readonly Place[];
  readonly suggestions: readonly string[];
  /** True when this is not an answer, so the question can go to a person instead. */
  readonly offerPerson: boolean;
  /** The piece of work this is about, so it can be started from here. */
  readonly task: string | null;
  readonly by: 'CLAUDE' | 'RULES';
}

const PRODUCER_IDEAS = [
  'What rate am I paid in year 2?',
  'Can I sell annuities in Ohio?',
  'What happens to my commission if a policy ends early?',
];
const STAFF_IDEAS = ['What should I do first?', 'What is the hardest task?'];

const answer = (
  text: string,
  source: Answer['source'] = null,
  steps: readonly TraceStep[] = [],
): Answer => ({
  text,
  source,
  sources: source ? [source] : [],
  steps,
  quote: null,
  suggestions: [],
  offerPerson: false,
  task: null,
  by: 'RULES',
});

/** FIX-51: never an answer to something else. A person gets the question in the words it was asked. */
const unsure = (staff: boolean, why?: string): Answer => ({
  ...answer(
    why ??
      (staff
        ? 'I am not sure what you are asking. Name the producer in full and ask about their pay, rates, contract, bonus or where they can sell.'
        : 'I am not sure about that, so I will not guess. I can send your question to a person.'),
  ),
  suggestions: staff ? STAFF_IDEAS : PRODUCER_IDEAS,
  offerPerson: !staff,
});

interface Subject {
  readonly id: string;
  readonly name: string;
  readonly self: boolean;
}

/** Several questions in one get one answer each, in the same order. */
export const together = (answers: readonly Answer[]): Answer => {
  const [first] = answers;
  if (!first) throw new Error('A question has at least one part.');
  if (answers.length === 1) return first;
  const quotes = answers.flatMap((item) => item.quote ?? []);
  return {
    text: answers.map((item) => item.text).join('\n'),
    steps: answers.flatMap((item) => item.steps),
    quote: quotes.length > 0 ? [...new Set(quotes)].join('\n') : null,
    source: answers.find((item) => item.source)?.source ?? null,
    sources: answers.flatMap((item) => item.sources),
    task: answers.find((item) => item.task)?.task ?? null,
    by: first.by,
    suggestions: [],
    offerPerson: answers.some((item) => item.offerPerson),
  };
};

/** The producer the question is about. A producer can only ever ask about themselves (CHT-4). */
const subjectOf = async (ctx: Ctx, question: Question): Promise<Subject | null> => {
  if (!isOperations(ctx))
    return ctx.actor.partyId ? { id: ctx.actor.partyId, name: ctx.actor.name, self: true } : null;
  if (!question.producerName) return null;
  const [party] = await ctx.tx.query<{ id: string; name: string }>(
    `SELECT id, name FROM party WHERE name ILIKE '%' || $1 || '%' ORDER BY length(name) LIMIT 1`,
    [question.producerName],
  );
  return party ? { ...party, self: false } : null;
};

/** A capitalized name can also be a product, plan, program or place. Those are not another person. */
const namesSomeoneElse = async (ctx: Ctx, question: Question, self: Subject): Promise<boolean> => {
  const name = question.producerName?.toLowerCase();
  if (!name || self.name.toLowerCase().includes(name)) return false;
  const [known] = await ctx.tx.query(
    `SELECT 1 FROM (SELECT name FROM product UNION ALL SELECT name FROM commission_plan UNION ALL SELECT name FROM incentive_program
       UNION ALL SELECT name FROM tenant) n WHERE lower(n.name) LIKE '%' || $1 || '%' LIMIT 1`,
    [name],
  );
  return !known && !/^(new|north|south|west|rhode) /.test(name);
};

const HOW_TO: readonly (readonly [RegExp, string, string, string])[] = [
  [
    /\b(bank|direct deposit|account)\b/i,
    'Open My details and choose your payment accounts.',
    'My details',
    '/details',
  ],
  [/\b(address|phone|email)\b/i, 'Open My details and change it there.', 'My details', '/details'],
  [
    /\bstatements?\b/i,
    'Open Pay. Each payment there has a statement as a PDF or a spreadsheet file.',
    'Pay',
    '/pay',
  ],
  [
    /\bcontract\b/i,
    'Open My contract. Your terms are there, with the contract you signed.',
    'My contract',
    '/contract',
  ],
  [
    /\b(w-?9|certificate|document|upload)\b/i,
    'Open Documents and add the file there. Someone checks it after that.',
    'Documents',
    '/documents',
  ],
  [/\binvite\b/i, 'Open My team. An agency can invite producers there.', 'My team', '/team'],
];

const pastPay = async (ctx: Ctx, subject: Subject, text: string): Promise<Answer> => {
  const source = {
    label: 'Pay',
    path: subject.self ? '/pay' : `/production/producers/${subject.id}/pay`,
  };
  const payments = await listPayments(ctx, { partyId: subject.id });
  const [last] = payments;
  if (!last)
    return answer(
      `No payment has been made to ${subject.self ? 'you' : subject.name} yet.`,
      source,
    );
  if (namesPeriod(text)) {
    const period = periodIn(text, ctx.today);
    if (!period || /\bweek\b/i.test(text))
      return unsure(
        !subject.self,
        'I can add up payments for a month, a quarter or a year, but not for the time you named. The Pay page lists every payment.',
      );
    const rows = payments.filter(
      (row) => row.periodEnd >= period.from && row.periodEnd <= period.to,
    );
    const sum = formatMoney(rows.reduce((all, row) => all.plus(row.paid), dec(0)));
    if (period.label.endsWith('so far'))
      return answer(
        `${sum} has been paid so far in ${period.from.slice(0, 4)}, in ${rows.length} ${rows.length === 1 ? 'payment' : 'payments'}.`,
        source,
      );
    return answer(
      rows.length > 0
        ? `${sum} was paid for ${period.label}, in ${rows.length === 1 ? 'one payment' : `${rows.length} payments`}.`
        : `I found no payment for ${period.label}.`,
      source,
    );
  }
  // "The last three payments" is a list, and one of them is not the answer.
  if (/\b(last|latest|recent|previous) (\d+|two|three|four|five|six|few|several)\b/i.test(text))
    return unsure(!subject.self);
  return answer(
    `The last payment was ${formatMoney(last.paid)}, for the period to ${formatDate(last.periodEnd)}.${last.holdReason ? ` It is held: ${last.holdReason}` : ''}`,
    source,
  );
};

const explainPay = async (ctx: Ctx, subject: Subject, question: Question): Promise<Answer> => {
  const lines = await listLines(ctx, { partyId: subject.id });
  if (!question.policyNumber) {
    // Without a policy there is no telling which amount they mean, so ask instead of picking one.
    const recent = [...new Set(lines.flatMap((line) => line.policyNumber ?? []))].slice(0, 3);
    return {
      ...unsure(
        false,
        'Which policy do you mean? Name it and I show each step of the calculation.',
      ),
      suggestions: recent.map((number) => `How was my pay on ${number} worked out?`),
      offerPerson: subject.self,
    };
  }
  const own = lines.filter((item) => item.policyNumber === question.policyNumber);
  const [line] = own;
  if (!line)
    return {
      ...unsure(
        false,
        `I found no pay for ${question.policyNumber} that ${subject.self ? 'you' : subject.name} can see.`,
      ),
      suggestions: [],
      offerPerson: subject.self,
    };
  return answer(
    `${own.length > 1 ? `There are ${own.length} amounts on ${question.policyNumber}, ${formatMoney(own.reduce((sum, item) => sum.plus(item.amount), dec(0)))} in all. The latest is ` : ''}${formatMoney(line.amount)}${own.length > 1 ? '' : ` on ${question.policyNumber}`}, earned ${formatDate(line.earnedOn)}.${line.holdReason ? ` It is held: ${line.holdReason}` : ''} Here is how it was worked out.`,
    { label: 'Pay', path: subject.self ? '/pay' : `/production/producers/${subject.id}` },
    line.trace,
  );
};

const clearance = async (ctx: Ctx, subject: Subject, question: Question): Promise<Answer> => {
  const who = subject.self ? 'You' : subject.name;
  const are = subject.self ? 'are' : 'is';
  const cells = (await clearanceMap(ctx, subject.id)).filter(
    (cell) =>
      (!question.state || cell.state === question.state) &&
      (!question.productLine || cell.productLine === question.productLine),
  );
  const source = {
    label: 'Where you can sell',
    path: subject.self ? '/credentials' : `/production/producers/${subject.id}/compliance`,
  };
  if (cells.length === 0)
    return answer(
      `${who} ${subject.self ? 'have' : 'has'} no license on file${question.state ? ` in ${question.state}` : ''}. A license comes first.`,
      source,
    );
  type Cell = (typeof cells)[number];
  const describe = (cell: Cell): string => `${LINE_LABELS[cell.productLine]} in ${cell.state}`;
  const missing = (cell: Cell): string =>
    `For ${describe(cell)}: ${cell.requirements
      .filter((rule) => !rule.met)
      .map((rule) => rule.reason)
      .join(' ')}`;
  const [only] = cells;
  if (cells.length === 1 && only)
    return only.cleared
      ? answer(`Yes. ${who} ${are} cleared to sell ${describe(only)} today.`, source)
      : answer(`Not yet. ${missing(only)}`, source);
  const cleared = cells.filter((cell) => cell.cleared).map(describe);
  const asksWhy = /\b(why|need|missing|not|can[’']?t|cannot|stop\w*)\b/i.test(question.text);
  const open = cells.filter((cell) => !cell.cleared);
  return answer(
    [
      cleared.length > 0
        ? `${who} ${are} cleared for ${cleared.join(', ')}.`
        : `${who} ${are} not cleared to sell there yet.`,
      ...(asksWhy || cleared.length === 0 ? open.slice(0, 3).map(missing) : []),
      ...(asksWhy && open.length > 3 ? ['The rest is on the page below.'] : []),
    ].join(' '),
    source,
  );
};

const bonus = async (ctx: Ctx, subject: Subject, terms: boolean, text: string): Promise<Answer> => {
  const standings = await openStandings(ctx, subject);
  const source = subject.self ? { label: 'Home', path: '/' } : null;
  if (standings.length === 0)
    return answer(
      `No bonus program is open to ${subject.self ? 'you' : subject.name} now.`,
      source,
    );
  const goal = ({ measure, atLeast }: { measure: keyof typeof MEASURE_LABELS; atLeast: string }) =>
    measure === 'PREMIUM'
      ? `${formatMoney(atLeast)} of premium`
      : measure === 'POLICY_COUNT'
        ? `${atLeast} policies`
        : `${atLeast}% ${measure === 'GROWTH' ? 'growth' : '13-month persistency'}`;
  const has = ({
    measure,
    actual,
  }: {
    measure: keyof typeof MEASURE_LABELS;
    actual: unknown;
  }): string =>
    actual === null || actual === undefined
      ? 'nothing measured yet'
      : measure === 'PREMIUM'
        ? formatMoney(String(actual))
        : `${dec(String(actual)).toDecimalPlaces(1).toString()}${measure === 'POLICY_COUNT' ? '' : '%'}`;
  if (terms) {
    const words = standings.map(({ program }) => ({
      text: `${program.name} runs from ${formatDate(program.periodStart)} to ${formatDate(program.periodEnd)} and pays ${
        { ONCE: 'once, after it ends', MONTHLY: 'every month', QUARTERLY: 'every quarter' }[
          program.paySchedule
        ]
      }.`,
      levels: program.levels.map(
        (level) =>
          `${level.name}: ${level.flatAmount ? formatMoney(level.flatAmount) : `${dec(level.bonusPct).toString()}%`} at ${level.gates.map(goal).join(' and ')}`,
      ),
    }));
    return {
      ...answer(words.map((item) => `${item.text} ${item.levels.join('. ')}.`).join(' '), source),
      quote: words.flatMap((item) => item.levels).join('\n'),
    };
  }
  return answer(
    standings
      .map((standing) => {
        // Asked about one level by name, that level is the answer, not the next one.
        const named = standing.program.levels.find((level) =>
          new RegExp(`\\b${level.name}\\b`, 'i').test(text),
        );
        if (named && named.name !== standing.next?.name && named.name !== standing.level)
          return `${named.name} in ${standing.program.name} needs ${named.gates.map(goal).join(' and ')}. ${subject.self ? 'You are' : `${subject.name} is`} at ${standing.level ?? 'no level yet'} now.`;
        const missing = standing.next?.missing
          .map(
            (gate) => `${goal(gate)}, and ${subject.self ? 'you have' : 'they have'} ${has(gate)}`,
          )
          .join('. ');
        return `${subject.self ? 'You are' : `${subject.name} is`} at ${standing.level ?? 'no level yet'} in ${standing.program.name}.${standing.next ? ` ${standing.next.name} needs ${missing ?? ''}.` : ' That is the top level.'}`;
      })
      .join(' '),
    source,
  );
};

/** With a product, a premium and a state it gives the amount. Otherwise it says what is missing. */
const earn = async (ctx: Ctx, subject: Subject, question: Question): Promise<Answer> => {
  const source = subject.self ? { label: 'What will I earn?', path: '/earnings' } : null;
  const { products, states } = await estimateChoices(ctx, subject.id);
  const product = products.find((item) =>
    question.text.toLowerCase().includes(item.name.toLowerCase()),
  );
  const state = question.state ?? (states.length === 1 ? states[0] : undefined);
  if (!product || !question.amount || !state)
    return answer(
      `Tell me the product, the yearly premium and the state, such as “What would I earn on ${products[0]?.name ?? 'Term 20'} with $2,400 of premium in ${states[0] ?? 'TX'}?” Or use the calculator.`,
      source,
    );
  const guess = await estimateSale(ctx, subject.id, {
    productCode: product.code,
    state,
    premium: question.amount,
    employees: '0',
  });
  const more = guess.bonuses.filter((item) => !dec(item.more).isZero());
  return answer(
    `An estimate, not a promise: ${formatMoney(guess.firstYear)} of commission in the first year on ${product.name} with ${formatMoney(question.amount)} of premium in ${state}, and ${formatMoney(guess.secondYear)} in the second year.${more.map((item) => ` It would add ${formatMoney(item.more)} to ${item.program}.`).join('')}${guess.notes.map((note) => ` ${note}`).join('')}`,
    source,
  );
};

/** These answers cover every product at once, so they are no answer about one of them. */
const WHOLE_PAY: ReadonlySet<Question['intent']> = new Set([
  'NEXT_PAY',
  'PAST_PAY',
  'PAY_TERMS',
  'HELD',
  'ADVANCES',
  'BONUS',
  'POLICIES',
]);
const namesProduct = async (ctx: Ctx, text: string): Promise<boolean> =>
  (
    await ctx.tx.query(
      'SELECT 1 FROM product WHERE position(lower(name) IN lower($1)) > 0 LIMIT 1',
      [text],
    )
  ).length > 0;

/** The state and line a question names, so the answer says what it counted. */
const place = ({ state, productLine }: Question): { state: string; line: string } => ({
  state: state ? ` in ${state}` : '',
  line: productLine
    ? ` ${{ PC: 'P&C', LIFE: 'life', ANNUITY: 'annuity', GROUP: 'group' }[productLine]}`
    : '',
});

const HARDEST = /\b(hard(est)?|complex|complicated|difficult|toughest|tricky|trickiest)\b/i;

export const respond = async (ctx: Ctx, question: Question): Promise<Answer> => {
  const staff = isOperations(ctx);
  if (question.intent === 'MY_WORK' && staff && HARDEST.test(question.text)) {
    const [first, ...others] = await listPriorities(ctx, 'DIFFICULTY');
    const page = { label: 'Priorities', path: '/production/priorities' };
    if (!first) return answer('Nothing is waiting.', page);
    return {
      ...answer(
        `The hardest is "${first.title}". ${first.reasons.join('. ')}.${
          others.length > 0
            ? ` After that: ${others
                .slice(0, 2)
                .map((item) => item.title)
                .join(', then ')}.`
            : ''
        }`,
        page,
      ),
      task: first.key,
    };
  }
  if (question.intent === 'MY_WORK' && staff) {
    const [first, ...others] = await listWorkItems(ctx);
    const tasks = { label: 'Tasks', path: '/production/tasks' };
    return first
      ? answer(
          `There ${others.length === 0 ? 'is 1 open task' : `are ${others.length + 1} open tasks`}. Start with "${first.title}". ${first.why}.`,
          tasks,
        )
      : answer('Nothing is waiting for you.', tasks);
  }
  const subject = await subjectOf(ctx, question);
  if (!subject) return unsure(staff);
  if (
    subject.self &&
    (question.intent === 'SOMEONE_ELSE' || (await namesSomeoneElse(ctx, question, subject)))
  )
    return {
      ...unsure(false, 'I can only look up your own records, not anyone else’s.'),
      suggestions: [],
    };
  if (question.intent === 'UNKNOWN' || question.intent === 'MY_WORK') return unsure(staff);
  if (WHOLE_PAY.has(question.intent) && (await namesProduct(ctx, question.text)))
    return unsure(staff);
  const who = subject.self ? 'You' : subject.name;
  const have = subject.self ? 'have' : 'has';
  const pay = {
    label: 'Pay',
    path: subject.self ? '/pay' : `/production/producers/${subject.id}/pay`,
  };
  switch (question.intent) {
    case 'NEXT_PAY': {
      const next = await nextPay(ctx, subject.id);
      const held = dec(next.held).isZero() ? '' : ` Another ${formatMoney(next.held)} is held.`;
      return answer(
        `So far ${formatMoney(next.amount)} is ready for the payment around ${formatDate(next.date)}.${held} It can still change before the run.`,
        pay,
      );
    }
    case 'PAST_PAY':
      return pastPay(ctx, subject, question.text);
    case 'EXPLAIN_PAY':
      return explainPay(ctx, subject, question);
    case 'POLICY': {
      const [policy] = (
        await listPolicies(ctx, { partyIds: [subject.id], search: question.policyNumber ?? '' })
      ).filter((item) => item.number === question.policyNumber);
      if (!policy)
        return {
          ...unsure(staff, `I found no policy ${question.policyNumber ?? ''} of yours.`),
          suggestions: [],
        };
      const share = policy.sellers.find((item) => item.name === subject.name);
      const status = policy.status.toLowerCase().replaceAll('_', ' ');
      return answer(
        `${policy.number} is ${status}${policy.endReason ? `, ${policy.endReason.toLowerCase().replaceAll('_', ' ')}` : ''}. ${policy.product} in ${policy.state}, sold ${formatDate(policy.saleDate)}, ${formatMoney(policy.annualPremium)} a year.${share ? ` ${subject.self ? 'Your' : `${subject.name}’s`} share is ${share.pct}%.` : ''}`,
        {
          label: 'Business',
          path: subject.self ? '/business' : `/production/policies/${policy.id}`,
        },
      );
    }
    case 'POLICIES': {
      const business = {
        label: 'Business',
        path: subject.self ? '/business' : `/production/producers/${subject.id}`,
      };
      const all = (await listPolicies(ctx, { partyIds: [subject.id], limit: 5000 })).filter(
        (item) =>
          (!question.state || item.state === question.state) &&
          (!question.productLine || item.productLine === question.productLine),
      );
      const which = place(question);
      if (/\b(laps\w*|cancel\w*|ended|lost|surrender\w*)\b/i.test(question.text)) {
        const period = periodIn(
          namesPeriod(question.text) ? question.text : 'this year',
          ctx.today,
        );
        if (!period) return unsure(staff);
        const rows = all.filter(
          (item) =>
            item.endedOn !== null &&
            item.endedOn >= period.from &&
            item.endedOn <= period.to &&
            (!/\blaps/i.test(question.text) || item.endReason === 'LAPSED'),
        );
        const time = period.label.replace(/ so far$/, '');
        return answer(
          rows.length > 0
            ? `${rows.length} in ${time}: ${rows
                .slice(0, 8)
                .map((row) => `${row.number} (${formatDate(row.endedOn ?? ctx.today)})`)
                .join(', ')}${rows.length > 8 ? ' and more' : ''}.`
            : `None in ${time}.`,
          business,
        );
      }
      // How many there are now is no answer about another time.
      if (namesPeriod(question.text)) return unsure(staff);
      const active = all.filter((item) => item.status === 'IN_FORCE').length;
      return answer(
        `${who} ${have} ${active}${which.line} policies${which.state} in force, of ${all.length} sold.`,
        business,
      );
    }
    case 'PRODUCTION': {
      const period = periodIn(namesPeriod(question.text) ? question.text : 'this year', ctx.today);
      if (!period)
        return unsure(
          staff,
          'I can add up sales for a month, a quarter or a year, but not for the time you named. The Business page shows every policy with its date.',
        );
      const lower = question.text.toLowerCase();
      const [product] = (
        await ctx.tx.query<{ id: string; name: string }>('SELECT id, name FROM product')
      ).filter((item) => lower.includes(item.name.toLowerCase()));
      const [row] = await ctx.tx.query<{ premium: string; policies: number }>(
        `SELECT coalesce(sum(y.annual_premium * s.credit_pct / 100), 0)::numeric(14,2)::text AS premium, count(DISTINCT y.id)::int AS policies
         FROM policy_seller s JOIN policy y ON y.id = s.policy_id JOIN product d ON d.id = y.product_id
         WHERE s.party_id = $1 AND y.sale_date BETWEEN $2 AND $3
           AND ($4::text IS NULL OR y.state = $4) AND ($5::text IS NULL OR d.product_line = $5) AND ($6::uuid IS NULL OR d.id = $6)`,
        [
          subject.id,
          period.from,
          period.to,
          question.state,
          product ? null : question.productLine,
          product?.id ?? null,
        ],
      );
      const count = row?.policies ?? 0;
      const which = place(question);
      return answer(
        `${who} sold ${formatMoney(row?.premium ?? 0)} of yearly premium${which.state} ${period.label.includes(' to ') ? 'from' : 'in'} ${period.label}, on ${count}${product ? ` ${product.name}` : which.line} ${count === 1 ? 'policy' : 'policies'}.`,
        {
          label: 'Business',
          path: subject.self ? '/business' : `/production/producers/${subject.id}`,
        },
      );
    }
    case 'CLEARANCE':
      return clearance(ctx, subject, question);
    case 'ADVANCES': {
      const accounts = (await listAdvances(ctx, subject.id)).filter(
        (item) => !dec(item.balance).isZero(),
      );
      if (accounts.length === 0) return answer(`${who} ${have} no advance to repay.`, pay);
      const total = accounts.reduce((sum, item) => sum.plus(item.balance), dec(0));
      return answer(
        `${who} still owe${subject.self ? '' : 's'} ${formatMoney(total)} on ${accounts.length} advance${accounts.length === 1 ? '' : 's'}. It is repaid as premium comes in.`,
        pay,
        accounts.slice(0, 5).map((item) => ({
          label: item.policyNumber,
          detail: `${formatMoney(item.advanced)} advanced ${formatDate(item.openedOn)}`,
          value: formatMoney(item.balance),
        })),
      );
    }
    case 'BONUS':
    case 'BONUS_TERMS':
      return bonus(ctx, subject, question.intent === 'BONUS_TERMS', question.text);
    case 'EARN':
      return earn(ctx, subject, question);
    case 'APPOINTMENT': {
      const rows = await ctx.tx.query<{ state: string; status: string; from: string | null }>(
        `SELECT state, status, effective_from AS "from" FROM appointment
         WHERE party_id = $1 AND ($2::text IS NULL OR state = $2) ORDER BY state, line_of_authority`,
        [subject.id, question.state],
      );
      const said = [
        ...new Set(
          rows.map(
            (row) =>
              `${row.state}: ${row.status.toLowerCase().replaceAll('_', ' ')}${row.from ? ` since ${formatDate(row.from)}` : ''}`,
          ),
        ),
      ];
      return answer(
        said.length > 0
          ? `${subject.self ? 'Your' : `${subject.name}’s`} appointments. ${said.join('. ')}.`
          : `${who} ${have} no appointment${question.state ? ` in ${question.state}` : ''} yet. Some states ask for one only with the first sale, and we file it then.`,
        {
          label: 'Where you can sell',
          path: subject.self ? '/credentials' : `/production/producers/${subject.id}/compliance`,
        },
      );
    }
    case 'EXPIRY': {
      const kind = /\b(e&o|errors and omissions)\b/i.test(question.text)
        ? 'INSURANCE'
        : /\bappointments?\b/i.test(question.text)
          ? 'APPOINTMENT'
          : /\blicen[sc]e/i.test(question.text)
            ? 'LICENSE'
            : null;
      const rows = (await listExpiries(ctx, { partyId: subject.id, days: 3650 })).filter(
        (row) => (!kind || row.kind === kind) && (!question.state || row.state === question.state),
      );
      const names = {
        LICENSE: 'license',
        APPOINTMENT: 'appointment',
        INSURANCE: 'E&O cover',
        DOCUMENT: 'document',
      };
      const said = [
        ...new Set(
          rows.map(
            (row) =>
              `${row.state ? `${row.state} ` : ''}${names[row.kind]}: ${formatDate(row.expiresOn)}`,
          ),
        ),
      ];
      return answer(
        said.length > 0
          ? `These end on: ${said.slice(0, 6).join('. ')}.`
          : 'I found nothing with an end date for that.',
        {
          label: 'Where you can sell',
          path: subject.self ? '/credentials' : `/production/producers/${subject.id}/compliance`,
        },
      );
    }
    case 'EDUCATION': {
      const rows = (await educationFor(ctx, subject.id)).filter(
        (row) => !question.state || row.state === question.state,
      );
      return answer(
        rows.length > 0
          ? rows
              .map((row) =>
                row.short > 0
                  ? `${row.state}: ${row.short} more hours by ${formatDate(row.dueOn)} (${row.done} of ${row.needed} done${row.kinds.map((item) => (item.short > 0 ? `, ${item.short} of them ${item.kind.toLowerCase()}` : '')).join('')}).`
                  : `${row.state}: all ${row.needed} hours are done for the renewal on ${formatDate(row.dueOn)}.`,
              )
              .join(' ')
          : `No hours are asked of ${subject.self ? 'you' : subject.name}${question.state ? ` in ${question.state}` : ''} that we know of.`,
        {
          label: 'Where you can sell',
          path: subject.self ? '/credentials' : `/production/producers/${subject.id}/compliance`,
        },
      );
    }
    case 'HELD': {
      const held = (await listLines(ctx, { partyId: subject.id })).filter(
        (line) => line.holdReason,
      );
      const [first] = held;
      if (!first && !/\b(held|hold)/i.test(question.text))
        return {
          ...unsure(
            staff,
            `Nothing is held for ${subject.self ? 'you' : subject.name}, so I cannot tell why that is missing.${subject.self ? ' I can send your question to a person.' : ''}`,
          ),
          suggestions: [],
        };
      return first
        ? answer(
            `${held.length} line${held.length === 1 ? ' is' : 's are'} held. The latest is ${first.policyNumber ?? 'an adjustment'}: ${first.holdReason ?? ''}`,
            pay,
          )
        : answer(`Nothing is held for ${subject.self ? 'you' : subject.name}.`, pay);
    }
    case 'HOW_TO': {
      const found = subject.self ? HOW_TO.find(([about]) => about.test(question.text)) : undefined;
      if (!found) return unsure(staff);
      const [, text, label, path] = found;
      const { bank_change_hold_days: days } = await loadParameters(ctx);
      return answer(
        path === '/details' && /\b(bank|deposit|account)\b/i.test(question.text)
          ? `${text} After a change, payments wait ${days} days to keep your money safe.`
          : text,
        { label, path },
      );
    }
    default:
      return (await answerFromContract(ctx, subject, question)) ?? unsure(staff);
  }
};

export const MEASURE_LABELS = {
  PERSISTENCY_13: '13-month persistency (%)',
  GROWTH: 'growth (%)',
  PREMIUM: 'premium ($)',
  POLICY_COUNT: 'policies',
} as const;
