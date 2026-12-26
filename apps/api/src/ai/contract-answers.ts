import { type ChargebackRule, dec, formatDate, formatMoney } from '@pmc/domain';
import { LINE_LABELS } from '../modules/clearance.js';
import type { Ctx } from '../modules/context.js';
import { loadParameters } from '../modules/parameters.js';
import { ownContract } from '../modules/own-contract.js';
import { loadTerms } from '../modules/terms.js';
import type { Answer } from './assistant.js';
import type { Question } from './question.js';

/** "Whole life" is enough for Whole Life 10, but one word such as "Term" is only enough alone. */
const mentions = (text: string, name: string): boolean => {
  const lower = text.toLowerCase();
  const short = name.toLowerCase().replace(/\s+\d+$/, '');
  return lower.includes(name.toLowerCase()) || (short.includes(' ') && lower.includes(short));
};

type Contract = Awaited<ReturnType<typeof ownContract>>;
type Plan = Contract['plans'][number];
type Rate = Plan['rates'][number];
type Subject = { readonly id: string; readonly name: string; readonly self: boolean };
type Part = Pick<Answer, 'text' | 'quote'>;

/** Nothing exact to say. The caller then offers a person. */
type Found = Part | null;

const PAID_ON: Record<Plan['basis'], string> = {
  COLLECTED: 'premium as it is collected',
  WRITTEN: 'premium when the policy is issued',
  LIVES: 'covered employees each month',
  ACCOUNT_VALUE: 'the account value',
};
const OFTEN: Record<string, string> = {
  WEEKLY: 'every week',
  BIWEEKLY: 'every two weeks',
  MONTHLY: 'every month',
  QUARTERLY: 'every quarter',
};

const rateText = (method: string, value: string): string => {
  const number = dec(value).toString();
  switch (method) {
    case 'PEPM':
      return `${formatMoney(value)} for each employee a month`;
    case 'FLAT_AMOUNT':
      return formatMoney(value);
    case 'TRAIL':
      return `${number}% of the account value a year`;
    default:
      return `${number}%`;
  }
};
const yearsText = ({ yearFrom, yearTo }: Pick<Rate, 'yearFrom' | 'yearTo'>): string =>
  yearTo >= 99
    ? yearFrom === 1
      ? 'every policy year'
      : `policy year ${yearFrom} and later`
    : yearFrom === yearTo
      ? `policy year ${yearFrom}`
      : `policy years ${yearFrom} to ${yearTo}`;

const quoteRate = (plan: Plan, rate: Rate): string =>
  `${plan.name}, ${yearsText(rate)}${rate.state ? `, ${rate.state}` : ''}${rate.productCode ? `, ${rate.productCode}` : ''}${rate.limits ? `, ${rate.limits}` : ''}: ${rateText(plan.method, rate.value)}`;

const aboutRate = (
  contract: Contract,
  question: Question,
  products: readonly { readonly code: string; readonly name: string; readonly line: string }[],
  you: string,
): Found => {
  const lower = question.text.toLowerCase();
  const product = products.find((item) => mentions(question.text, item.name));
  const line = product?.line ?? (question.productLine ? LINE_LABELS[question.productLine] : null);
  const named = contract.plans.filter((plan) => lower.includes(plan.name.toLowerCase()));
  const plans =
    named.length > 0 ? named : contract.plans.filter((plan) => !line || plan.line === line);
  if (plans.length === 0)
    return line
      ? { text: `${you} no commission plan for ${line} today, so there is no rate.`, quote: null }
      : null;
  const said: string[] = [];
  const quotes: string[] = [];
  for (const plan of plans) {
    if (plan.bands.length > 0) {
      const bands = plan.bands
        .map((band, index) => {
          const from = plan.bands[index - 1]?.upTo ?? '0';
          return `${dec(band.ratePct).toString()}% ${band.upTo ? `on ${formatMoney(from)} to ${formatMoney(band.upTo)}` : `above ${formatMoney(from)}`}`;
        })
        .join(', ');
      said.push(`${plan.line}: ${bands}`);
      quotes.push(`${plan.name}: ${bands}`);
      continue;
    }
    const year = question.policyYear;
    const fits = plan.rates.filter(
      (rate) =>
        (year === null || (rate.yearFrom <= year && year <= rate.yearTo)) &&
        (rate.productCode === null || !product || rate.productCode === product.code),
    );
    // A rate for the state asked about takes the place of the general one.
    const special = fits.filter((rate) => question.state && rate.state === question.state);
    const rates =
      special.length > 0
        ? special
        : fits.filter((rate) => rate.state === null || question.state === null);
    if (rates.length === 0) continue;
    said.push(
      `${plan.line}: ${rates
        .map(
          (rate) =>
            `${rateText(plan.method, rate.value)}${year === null ? ` in ${yearsText(rate)}` : ''}${rate.state ? ` in ${rate.state}` : ''}${rate.limits ? ` (${rate.limits})` : ''}`,
        )
        .join(', ')}`,
    );
    quotes.push(...rates.map((rate) => quoteRate(plan, rate)));
  }
  if (said.length === 0) return null;
  const [only] = plans;
  if (plans.length === 1 && only && question.policyYear !== null && only.bands.length === 0) {
    const rate = (said[0] ?? '').replace(`${only.line}: `, '');
    return {
      text: `In policy year ${question.policyYear} ${you === 'You have' ? 'you are' : 'they are'} paid ${rate} on ${product?.name ?? only.line}, under the ${only.name} plan.`,
      quote: quotes.join('\n'),
    };
  }
  const where =
    question.state && !quotes.some((item) => item.includes(`, ${question.state}`))
      ? ` No separate rate is set for ${question.state}.`
      : '';
  const when = question.policyYear === null ? '' : ` in policy year ${question.policyYear}`;
  return {
    text: `${you} these rates${when}. ${said.join('. ')}.${where}`,
    quote: quotes.join('\n'),
  };
};

const ruleText = (rule: ChargebackRule): string => {
  switch (rule.kind) {
    case 'NONE':
      return 'nothing is taken back, because it is paid only as premium comes in';
    case 'UNEARNED_PREMIUM':
      return 'the part for the unused days of the term is taken back';
    case 'MONTH_BANDS': {
      const bands = [...rule.bands].sort((a, b) => a.throughMonth - b.throughMonth);
      return `${bands
        .map(
          (band, index) =>
            `${dec(band.pct).toString()}% is taken back if it ends in month ${(bands[index - 1]?.throughMonth ?? 0) + 1} to ${band.throughMonth}`,
        )
        .join(', ')}, and nothing after that`;
    }
  }
};

/** What the carrier's product rules take back, by the same rules the calculator uses. */
const aboutPolicyEnding = async (
  ctx: Ctx,
  subject: Subject,
  contract: Contract,
  question: Question,
): Promise<Found> => {
  const { products } = await loadTerms(ctx);
  const lower = question.text.toLowerCase();
  const sold = new Set<string>(contract.plans.map((plan) => plan.line));
  const all = [...products.values()].filter((item) => sold.has(LINE_LABELS[item.productLine]));
  const named = all.filter((item) => mentions(question.text, item.name));
  const chosen =
    named.length > 0
      ? named
      : all.filter((item) => !question.productLine || item.productLine === question.productLine);
  if (chosen.length === 0) return null;
  const after = Number(/\b(\d{1,3}) months?\b/i.exec(question.text)?.[1] ?? 0);
  const [one] = chosen;
  if (after > 0 && one && chosen.length === 1 && one.chargebackRule.kind === 'MONTH_BANDS') {
    // A policy that lasted 8 full months ended in its 9th.
    const band = [...one.chargebackRule.bands]
      .sort((a, b) => a.throughMonth - b.throughMonth)
      .find((item) => after + 1 <= item.throughMonth);
    return {
      text: `${one.name} that lasts ${after} months: ${band ? `${dec(band.pct).toString()}% of the commission paid on it is taken back` : 'nothing is taken back'}. The exact amount shows on ${subject.self ? 'your' : 'the'} Pay page once the policy is recorded as ended.`,
      quote: `${one.name}: ${ruleText(one.chargebackRule)}`,
    };
  }
  const groups = new Map<string, string[]>();
  for (const item of chosen) {
    const text = ruleText(item.chargebackRule);
    groups.set(text, [...(groups.get(text) ?? []), item.name]);
  }
  const returned =
    'If the customer returns the policy in the free-look period, all commission on it is taken back.';
  const death = 'Nothing is taken back after a death.';
  // One particular ending gets its own answer, and not the whole list.
  if (/\b(free.look|returned|returns)\b/i.test(lower)) return { text: returned, quote: null };
  if (/\b(dies|died|death)\b/i.test(lower)) return { text: death, quote: null };
  const owed = contract.words.find((line) => line.startsWith('If a policy ends before'));
  if (owed && /\badvance/i.test(lower)) return { text: owed, quote: owed };
  return {
    text: `Commission already paid can be taken back. ${[...groups].map(([text, names]) => `${names.join(', ')}: ${text}`).join('. ')}. ${returned} ${death}${owed ? ` ${owed}` : ''}`,
    quote:
      [
        ...(contract.signed ? ['Commission on policies that end early may be taken back.'] : []),
        ...(owed ? [owed] : []),
      ].join('\n') || null,
  };
};

const pick = (contract: Contract, start: RegExp): string[] =>
  contract.words.filter((line) => start.test(line));

/** Every answer here comes from the terms on the My contract page, and shows the term it used. */
export const answerFromContract = async (
  ctx: Ctx,
  subject: Subject,
  question: Question,
): Promise<Answer | null> => {
  const contract = await ownContract(ctx, subject.id);
  if (!contract.level) return null;
  const you = subject.self ? 'You have' : `${subject.name} has`;
  const part = await (async (): Promise<Found> => {
    switch (question.intent) {
      case 'RATE': {
        const { products } = await loadTerms(ctx);
        return aboutRate(
          contract,
          question,
          [...products.values()].map((item) => ({
            code: item.code,
            name: item.name,
            line: LINE_LABELS[item.productLine],
          })),
          you,
        );
      }
      case 'LEVEL':
        return {
          text: `${subject.self ? 'Your' : `${subject.name}’s`} commission level is ${contract.level}.`,
          quote: `Commission level: ${contract.level}`,
        };
      case 'UPLINE': {
        const uplines = contract.uplines.map((item) =>
          item.line === 'every line' ? item.name : `${item.name} for ${item.line}`,
        );
        return {
          text:
            uplines.length > 0
              ? `${subject.self ? 'Your upline is' : `${subject.name}’s upline is`} ${uplines.join(', ')}.`
              : `${you} no upline and ${subject.self ? 'deal' : 'deals'} with the carrier directly.`,
          quote: `Upline: ${uplines.join(', ') || 'none'}`,
        };
      }
      case 'ADVANCE_TERMS': {
        const words = pick(
          contract,
          /^(When a policy is issued|Commission is paid as|At most|Your contract sets no|If a policy ends before)/,
        );
        return words.length > 0 ? { text: words.join(' '), quote: words.join('\n') } : null;
      }
      case 'CONTRACT_ENDS': {
        const words = pick(contract, /^(If your contract ends|Your contract has no vesting)/);
        return words[0] ? { text: words[0], quote: words[0] } : null;
      }
      case 'PAY_TERMS': {
        const [row] = await ctx.tx.query<{ frequency: string }>(
          'SELECT pay_frequency AS frequency FROM party WHERE id = $1',
          [subject.id],
        );
        const bases = contract.plans.map((plan) => `${plan.name}: paid on ${PAID_ON[plan.basis]}`);
        const often = `Payments are made ${OFTEN[row?.frequency ?? ''] ?? 'on the schedule we agreed'}.`;
        const least = `Less than ${formatMoney((await loadParameters(ctx)).min_payment)} waits for the next payment.`;
        if (/\b(minimum|smallest)\b/i.test(question.text)) return { text: least, quote: null };
        if (!/\b(written|collected)\b/i.test(question.text))
          return { text: `${often} ${least}`, quote: null };
        return { text: `${bases.join('. ')}.`, quote: bases.join('\n') || null };
      }
      case 'POLICY_ENDS_EARLY':
        return aboutPolicyEnding(ctx, subject, contract, question);
      default:
        return null;
    }
  })();
  if (!part) return null;
  const next = contract.upcoming[0];
  const source = {
    label: subject.self ? 'My contract' : `${subject.name}’s record`,
    path: subject.self ? '/contract' : `/production/producers/${subject.id}/overview`,
  };
  return {
    ...part,
    text: `${part.text}${next && question.intent === 'RATE' ? ` This can change from ${formatDate(next.on)}: ${next.text}` : ''}`,
    steps: [],
    source,
    sources: [source],
    suggestions: [],
    offerPerson: false,
    task: null,
    by: 'RULES',
  };
};
