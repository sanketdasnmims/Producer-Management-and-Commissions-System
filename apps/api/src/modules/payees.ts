import {
  type IsoDate,
  type PayRule,
  type ProductLine,
  addDays,
  dec,
  formatDate,
  money,
  payRuleProblems,
  splitPayment,
} from '@pmc/domain';
import { conflict, forbidden, invalid, notFound } from '../http/errors.js';
import type { Ports } from '../ports/registry.js';
import { type Ctx, audit, isOperations } from './context.js';
import { sendMessage } from './messages.js';
import { loadParameters } from './parameters.js';
import type { Bank } from './people.js';
import { closeWorkItem, openWorkItem } from './work-items.js';

const MAIN = 'MAIN';

export interface PayAccount {
  readonly id: string;
  readonly holder: string;
  readonly bankName: string;
  readonly ending: string;
  readonly isMain: boolean;
  readonly addedOn: IsoDate;
  /** False for an account in another name that nobody has checked yet. */
  readonly confirmed: boolean;
}

const sameName = (a: string, b: string): boolean =>
  a.toLowerCase().replace(/[^a-z0-9]/g, '') === b.toLowerCase().replace(/[^a-z0-9]/g, '');

export const listAccounts = async (ctx: Ctx, partyId: string): Promise<PayAccount[]> => {
  const [party] = await ctx.tx.query<{ name: string }>('SELECT name FROM party WHERE id = $1', [
    partyId,
  ]);
  if (!party) throw notFound('That producer');
  const rows = await ctx.tx.query<Omit<PayAccount, 'confirmed'> & { confirmedBy: string | null }>(
    `SELECT id, holder, bank_name AS "bankName", account_last4 AS ending, is_main AS "isMain",
            added_at::date::text AS "addedOn", confirmed_by AS "confirmedBy"
     FROM payment_method WHERE party_id = $1 AND ended_at IS NULL ORDER BY is_main DESC, added_at`,
    [partyId],
  );
  return rows.map(({ confirmedBy, ...row }) => ({
    ...row,
    confirmed: row.isMain || confirmedBy !== null || sameName(row.holder, party.name),
  }));
};

/** FIX-10: another account pay can go to. The main one is changed on its own, in one step. */
export const addAccount = async (
  ctx: Ctx,
  ports: Ports,
  partyId: string,
  bank: Bank,
): Promise<{ readonly id: string }> => {
  if (ctx.via === 'AGENT') throw forbidden('The agent never changes where pay goes.');
  const [party] = await ctx.tx.query<{ name: string; main: string | null }>(
    `SELECT name, (SELECT account_last4 FROM payment_method WHERE party_id = p.id AND ended_at IS NULL AND is_main) AS main
     FROM party p WHERE id = $1`,
    [partyId],
  );
  if (!party) throw notFound('That producer');
  if (!party.main) throw conflict('Add the main account first.');
  const { token } = await ports.vault.keep({ routing: bank.routing, account: bank.account });
  const ending = bank.account.slice(-4);
  const [added] = await ctx.tx.query<{ id: string }>(
    `INSERT INTO payment_method (party_id, bank_name, holder, account_type, account_last4, token, added_by, is_main, added_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, false, $8) RETURNING id`,
    [
      partyId,
      bank.bankName,
      bank.holder,
      bank.accountType,
      ending,
      token,
      ctx.actor.name,
      ctx.today,
    ],
  );
  if (!added) throw new Error('The account was not saved');
  await audit(ctx, {
    action: 'ACCOUNT_ADDED',
    subject: ['party', partyId],
    summary: `Another account, ending ${ending}, in the name of ${bank.holder}`,
  });
  if (!sameName(bank.holder, party.name)) {
    await openWorkItem(ctx, {
      type: 'PAYEE_REVIEW',
      title: `Check a payee of ${party.name}`,
      detail: `${party.name} wants to send part of their pay to ${bank.holder}, account ending ${ending}. Check who that is, and that they may share in commission.`,
      subject: ['payment_method', added.id],
    });
  }
  await sendMessage(ctx, ports, {
    partyId,
    subject: 'Another bank account was added',
    body: `An account ending ${ending} can now receive part of your pay. If this was not you, call us now.`,
  });
  return { id: added.id };
};

export const confirmPayee = async (ctx: Ctx, id: string): Promise<void> => {
  if (!isOperations(ctx) || ctx.via === 'AGENT') throw forbidden('A person checks each payee.');
  const [row] = await ctx.tx.query<{ party_id: string; holder: string; added_by: string }>(
    'SELECT party_id, holder, added_by FROM payment_method WHERE id = $1 AND ended_at IS NULL FOR UPDATE',
    [id],
  );
  if (!row) throw notFound('That account');
  if (row.added_by === ctx.actor.name)
    throw forbidden('You added this account, so someone else must check it.');
  await ctx.tx.query('UPDATE payment_method SET confirmed_by = $2 WHERE id = $1', [
    id,
    ctx.actor.name,
  ]);
  await closeWorkItem(ctx, 'PAYEE_REVIEW', id, 'Confirmed');
  await audit(ctx, {
    action: 'PAYEE_CONFIRMED',
    subject: ['party', row.party_id],
    summary: `${row.holder} may receive part of this pay`,
  });
};

interface Split {
  readonly id: string;
  readonly effectiveFrom: IsoDate;
  readonly rules: PayRule[];
  readonly madeBy: string;
  readonly madeOn: IsoDate;
}

const listSplits = (ctx: Ctx, partyId: string): Promise<Split[]> =>
  ctx.tx.query<Split>(
    `SELECT id, effective_from AS "effectiveFrom", rules, made_by AS "madeBy", made_on AS "madeOn"
     FROM pay_split WHERE party_id = $1 ORDER BY effective_from DESC`,
    [partyId],
  );

const splitOn = async (ctx: Ctx, partyId: string, date: IsoDate): Promise<Split | null> => {
  const found = (await listSplits(ctx, partyId)).find((split) => split.effectiveFrom <= date);
  return found && found.rules.length > 0 ? found : null;
};

export const removeAccount = async (ctx: Ctx, partyId: string, id: string): Promise<void> => {
  const account = (await listAccounts(ctx, partyId)).find((item) => item.id === id);
  if (!account) throw notFound('That account');
  if (account.isMain) throw conflict('Change the main account instead of removing it.');
  const splits = await listSplits(ctx, partyId);
  const now = splits.find((split) => split.effectiveFrom <= ctx.today);
  const used = splits.some(
    (split) =>
      (split === now || split.effectiveFrom > ctx.today) &&
      split.rules.some((rule) => rule.shares.some((share) => share.accountId === id)),
  );
  if (used) throw conflict('Pay still goes to this account. Change how pay is divided first.');
  await ctx.tx.query('UPDATE payment_method SET ended_at = now() WHERE id = $1', [id]);
  await closeWorkItem(ctx, 'PAYEE_REVIEW', id, 'The account was removed');
  await audit(ctx, {
    action: 'ACCOUNT_REMOVED',
    subject: ['party', partyId],
    summary: `Account ending ${account.ending}, ${account.holder}`,
  });
};

/** What one payment is made of, by product line. Repayments and carried balances have none. */
const earnedByLine = (ctx: Ctx, partyId: string, runId: string | null) =>
  ctx.tx.query<{ line: ProductLine | null; amount: string }>(
    `SELECT d.product_line AS line, sum(l.amount)::text AS amount
     FROM commission_line l LEFT JOIN policy y ON y.id = l.policy_id LEFT JOIN product d ON d.id = y.product_id
     WHERE l.party_id = $1 AND l.status = 'READY'
       AND CASE WHEN $2::uuid IS NULL THEN l.run_id IS NULL ELSE l.run_id = $2 END
     GROUP BY 1 ORDER BY 1 NULLS LAST`,
    [partyId, runId],
  );

export interface PayPart {
  readonly accountId: string;
  readonly holder: string;
  readonly ending: string;
  readonly amount: string;
}

const divide = async (
  ctx: Ctx,
  partyId: string,
  rules: readonly PayRule[],
  amount: string,
  runId: string | null,
): Promise<PayPart[]> => {
  const accounts = await listAccounts(ctx, partyId);
  const find = (id: string): PayAccount => {
    const account = accounts.find((item) => (id === MAIN ? item.isMain : item.id === id));
    if (!account) throw conflict('One of these accounts has been removed.');
    return account;
  };
  return splitPayment(amount, await earnedByLine(ctx, partyId, runId), rules).map((part) => {
    const { id, holder, ending } = find(part.accountId);
    return { accountId: id, holder, ending, amount: money(part.amount) };
  });
};

const EVERYTHING: PayRule[] = [
  { line: null, upTo: null, shares: [{ accountId: MAIN, pct: '100' }] },
];

/** What a split would do to the next payment. Changes nothing. */
export const previewSplit = async (
  ctx: Ctx,
  partyId: string,
  rules: readonly PayRule[],
  amount: string,
): Promise<{ readonly amount: string; readonly parts: PayPart[] }> => {
  const problems = payRuleProblems(rules);
  if (problems.length > 0) throw invalid(problems.join(' '));
  return {
    amount,
    parts: dec(amount).greaterThan(0) ? await divide(ctx, partyId, rules, amount, null) : [],
  };
};

export const readSplit = async (ctx: Ctx, partyId: string) => {
  const splits = await listSplits(ctx, partyId);
  return {
    accounts: await listAccounts(ctx, partyId),
    current: await splitOn(ctx, partyId, ctx.today),
    coming: splits.filter((split) => split.effectiveFrom > ctx.today).reverse(),
  };
};

/** FIX-10: takes effect on its date. An empty list sends everything to the main account again. */
export const saveSplit = async (
  ctx: Ctx,
  ports: Ports,
  partyId: string,
  input: { readonly effectiveFrom: IsoDate; readonly rules: readonly PayRule[] },
): Promise<void> => {
  if (ctx.via === 'AGENT') throw forbidden('The agent never changes where pay goes.');
  if (input.effectiveFrom < ctx.today) throw invalid('Choose today or a later day.');
  if (input.rules.length > 0) {
    const problems = payRuleProblems(input.rules);
    if (problems.length > 0) throw invalid(problems.join(' '));
    const own = new Set([MAIN, ...(await listAccounts(ctx, partyId)).map((item) => item.id)]);
    if (input.rules.some((rule) => rule.shares.some((share) => !own.has(share.accountId))))
      throw notFound('One of those accounts');
  }
  await ctx.tx.query(
    `INSERT INTO pay_split (party_id, effective_from, rules, made_by, made_on) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (tenant_id, party_id, effective_from)
     DO UPDATE SET rules = EXCLUDED.rules, made_by = EXCLUDED.made_by, made_on = EXCLUDED.made_on`,
    [partyId, input.effectiveFrom, JSON.stringify(input.rules), ctx.actor.name, ctx.today],
  );
  await audit(ctx, {
    action: 'PAY_SPLIT_CHANGED',
    subject: ['party', partyId],
    summary:
      input.rules.length > 0
        ? `Pay is divided between accounts from ${formatDate(input.effectiveFrom)}`
        : `All pay goes to the main account from ${formatDate(input.effectiveFrom)}`,
    after: input,
  });
  await sendMessage(ctx, ports, {
    partyId,
    subject: 'How your pay is divided was changed',
    body: `The change starts on ${formatDate(input.effectiveFrom)}, after a short safety hold. If this was not you, call us now.`,
  });
};

/** Why this payment must wait: a new account, a new split, or a payee nobody has checked (PAY-8). */
export const splitHolds = async (ctx: Ctx, partyId: string): Promise<string[]> => {
  const split = await splitOn(ctx, partyId, ctx.today);
  if (!split) return [];
  const { bank_change_hold_days: days } = await loadParameters(ctx);
  const fresh = (on: IsoDate): boolean => addDays(on, days) > ctx.today;
  const used = new Set(split.rules.flatMap((rule) => rule.shares.map((share) => share.accountId)));
  const accounts = (await listAccounts(ctx, partyId)).filter((item) => used.has(item.id));
  return [
    ...(fresh(split.madeOn) ? [`How pay is divided changed on ${formatDate(split.madeOn)}.`] : []),
    ...accounts
      .filter((item) => !item.isMain && fresh(item.addedOn))
      .map((item) => `The account ending ${item.ending} was added on ${formatDate(item.addedOn)}.`),
    ...accounts
      .filter((item) => !item.confirmed)
      .map((item) => `Nobody has checked ${item.holder} as a payee yet.`),
  ];
};

/** Records where each cent of a payment goes. */
export const recordParts = async (
  ctx: Ctx,
  payment: { readonly id: string; readonly partyId: string; readonly paid: string },
  runId: string,
): Promise<void> => {
  if (!dec(payment.paid).greaterThan(0)) return;
  const split = await splitOn(ctx, payment.partyId, ctx.today);
  // Opening records can have four digits and no account behind them. The payment row still says who.
  if (!split && (await listAccounts(ctx, payment.partyId)).length === 0) return;
  const parts = await divide(ctx, payment.partyId, split?.rules ?? EVERYTHING, payment.paid, runId);
  for (const part of parts)
    await ctx.tx.query(
      'INSERT INTO payment_part (payment_id, method_id, amount) VALUES ($1, $2, $3)',
      [payment.id, part.accountId, part.amount],
    );
};
