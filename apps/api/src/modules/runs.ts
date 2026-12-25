import {
  type IsoDate,
  ZERO,
  addDays,
  dec,
  formatDate,
  formatMoney,
  money,
  settle,
  sum,
} from '@pmc/domain';
import { conflict, forbidden, notFound } from '../http/errors.js';
import type { ExportFile, Ports } from '../ports/registry.js';
import { insertLine, type PlannedRecovery, listAdvances, planRecovery } from './commissions.js';
import { type Ctx, audit } from './context.js';
import { planAgreements, settleAgreements } from './agreements.js';
import { openWorkflows } from './workflows.js';
import { loadParameters } from './parameters.js';
import { recordParts, splitHolds } from './payees.js';

export type Frequency = 'WEEKLY' | 'BIWEEKLY' | 'MONTHLY' | 'QUARTERLY';

export interface RunSummary {
  readonly id: string;
  readonly frequency: Frequency;
  readonly periodEnd: IsoDate;
  readonly status: 'PREPARED' | 'APPROVED' | 'PAID';
  readonly preparedBy: string;
  readonly preparedById: string;
  readonly approvedBy: string | null;
  readonly people: number;
  readonly paid: string;
  readonly held: number;
  readonly unusual: number;
}

const RUN = `SELECT r.id, r.frequency, r.period_end AS "periodEnd", r.status,
    a.name AS "preparedBy", r.prepared_by AS "preparedById", b.name AS "approvedBy",
    (SELECT count(*)::int FROM payment p WHERE p.run_id = r.id) AS people,
    (SELECT coalesce(sum(p.paid), 0)::numeric(14,2)::text FROM payment p WHERE p.run_id = r.id) AS paid,
    (SELECT count(*)::int FROM payment p WHERE p.run_id = r.id AND p.hold_reason IS NOT NULL) AS held,
    (SELECT count(*)::int FROM payment p WHERE p.run_id = r.id AND p.unusual IS NOT NULL) AS unusual
  FROM commission_run r JOIN app_user a ON a.id = r.prepared_by
  LEFT JOIN app_user b ON b.id = r.approved_by`;

export const listRuns = (ctx: Ctx): Promise<RunSummary[]> =>
  ctx.tx.query<RunSummary>(`${RUN} ORDER BY r.period_end DESC, r.created_at DESC LIMIT 60`);

const getSummary = async (ctx: Ctx, id: string): Promise<RunSummary> => {
  const [run] = await ctx.tx.query<RunSummary>(`${RUN} WHERE r.id = $1`, [id]);
  if (!run) throw notFound('That run');
  return run;
};

export interface PaymentRow {
  readonly id: string;
  readonly runId: string;
  readonly partyId: string;
  readonly partyName: string;
  readonly periodEnd: IsoDate;
  readonly status: string;
  readonly openingBalance: string;
  readonly activity: string;
  readonly paid: string;
  /** The part of the pay that goes to the tax authority and not to the bank account. */
  readonly withheld: string;
  readonly closingBalance: string;
  readonly holdReason: string | null;
  readonly unusual: string | null;
  readonly breakdown: Record<string, number>;
  /** Where the money went, when it was divided. */
  readonly parts: { readonly holder: string; readonly ending: string; readonly amount: string }[];
}

/** Statements and run detail share this shape. The breakdown always adds up to the activity. */
export const listPayments = (
  ctx: Ctx,
  filter: { readonly runId?: string; readonly partyId?: string },
): Promise<PaymentRow[]> =>
  ctx.tx.query<PaymentRow>(
    `SELECT p.id, p.run_id AS "runId", p.party_id AS "partyId", y.name AS "partyName",
            r.period_end AS "periodEnd", r.status, p.opening_balance::text AS "openingBalance",
            p.activity::text, p.paid::text, p.withheld::text, p.closing_balance::text AS "closingBalance",
            p.hold_reason AS "holdReason", p.unusual,
            coalesce((SELECT jsonb_object_agg(kind, total) FROM
              (SELECT kind, sum(amount) AS total FROM commission_line l
               WHERE l.run_id = p.run_id AND l.party_id = p.party_id GROUP BY kind) k), '{}') AS breakdown,
            coalesce((SELECT jsonb_agg(jsonb_build_object('holder', m.holder, 'ending', m.account_last4, 'amount', t.amount::text)
              ORDER BY t.amount DESC) FROM payment_part t JOIN payment_method m ON m.id = t.method_id
              WHERE t.payment_id = p.id), '[]') AS parts
     FROM payment p JOIN party y ON y.id = p.party_id JOIN commission_run r ON r.id = p.run_id
     WHERE ($1::uuid IS NULL OR p.run_id = $1) AND ($2::uuid IS NULL OR p.party_id = $2)
       AND ($1::uuid IS NOT NULL OR r.status = 'PAID')
     ORDER BY r.period_end DESC, p.paid DESC, y.name`,
    [filter.runId ?? null, filter.partyId ?? null],
  );

/** Locks the run first, so two people pressing the same button cannot both succeed. */
const lockRun = async (ctx: Ctx, id: string): Promise<RunSummary> => {
  await ctx.tx.query('SELECT 1 FROM commission_run WHERE id = $1 FOR UPDATE', [id]);
  return getSummary(ctx, id);
};

export const getRun = async (
  ctx: Ctx,
  id: string,
): Promise<{
  readonly run: RunSummary;
  readonly payments: PaymentRow[];
  readonly journal: object[];
}> => ({
  run: await getSummary(ctx, id),
  payments: await listPayments(ctx, { runId: id }),
  journal: await ctx.tx.query(
    `SELECT account, debit::text, credit::text FROM journal_entry WHERE run_id = $1
     ORDER BY credit, account`,
    [id],
  ),
});

interface PayParty {
  id: string;
  name: string;
  bank_changed_on: IsoDate | null;
  pay_hold_reason: string | null;
  sanctions: string | null;
  bank_last4: string | null;
  opening: string;
  typical: string | null;
  withhold: boolean;
}

/** ADV-4: takes what is owed on ended policies from other pay, oldest advance first. */
const recoverAdvances = async (
  ctx: Ctx,
  party: PayParty,
  runId: string,
  activity: string,
): Promise<string> => {
  let available = dec(activity);
  for (const { account, taken, limit } of await planRecovery(ctx, party.id, activity)) {
    available = available.minus(taken);
    await ctx.tx.query('UPDATE advance_account SET recovered = recovered + $2 WHERE id = $1', [
      account.id,
      taken,
    ]);
    const [policy] = await ctx.tx.query<{ id: string }>('SELECT id FROM policy WHERE number = $1', [
      account.policyNumber,
    ]);
    await insertLine(ctx, {
      partyId: party.id,
      policyId: policy?.id ?? null,
      kind: 'RECOVERY',
      amount: money(dec(taken).negated()),
      runId,
      trace: [
        {
          label: 'Advance still owed',
          detail: `${account.policyNumber} can no longer repay it`,
          value: formatMoney(account.balance),
        },
        {
          label: 'Limit',
          detail: limit,
          value: `${dec(account.recoveryPct).toString()}%`,
        },
        { label: 'Recovered', detail: 'From other business', value: formatMoney(taken) },
        {
          label: 'Left to recover',
          detail: 'Carries to the next run',
          value: formatMoney(dec(account.balance).minus(taken)),
        },
      ],
      earnedOn: ctx.today,
    });
  }
  return money(available);
};

/** FIX-14: the carrier's own reasons to hold this payment. */
const ownHolds = async (ctx: Ctx, partyId: string, wouldPay: string): Promise<string[]> =>
  (
    await ctx.tx.query<{ reason: string }>(
      `SELECT h.reason FROM hold_rule h JOIN party p ON p.id = $1
       WHERE h.is_on AND (cardinality(h.levels) = 0 OR EXISTS
           (SELECT 1 FROM contract c WHERE c.party_id = p.id AND c.effective_to IS NULL AND c.level = ANY(h.levels)))
         AND CASE h.kind
           WHEN 'AMOUNT_OVER' THEN $2::numeric > h.value
           WHEN 'NEW_PRODUCER' THEN EXISTS (SELECT 1 FROM onboarding_case c WHERE c.party_id = p.id
             AND c.status = 'APPROVED' AND c.decided_at::date + h.value::int > $3::date)
           WHEN 'NO_W9' THEN NOT EXISTS (SELECT 1 FROM document d WHERE d.party_id = p.id AND d.kind = 'W9' AND d.status = 'ACCEPTED')
           WHEN 'OWES_OVER' THEN (SELECT coalesce(sum(advanced - repaid - recovered - written_off), 0) FROM advance_account a WHERE a.party_id = p.id) > h.value
           WHEN 'HOME_STATE' THEN p.home_state = ANY(h.states)
         END ORDER BY h.code`,
      [partyId, wouldPay, ctx.today],
    )
  ).map((row) => row.reason);

/** PAY-2: collects, nets and checks everything for a period. Nothing is paid here. */
export const prepareRun = async (
  ctx: Ctx,
  input: { readonly frequency: Frequency; readonly periodEnd: IsoDate },
): Promise<string> => {
  const { tx } = ctx;
  const [open] = await tx.query(
    "SELECT 1 FROM commission_run WHERE frequency = $1 AND status <> 'PAID'",
    [input.frequency],
  );
  if (open) throw conflict('Finish or discard the open run for this frequency first.');
  const [later] = await tx.query<{ period_end: IsoDate }>(
    'SELECT period_end FROM commission_run WHERE frequency = $1 AND period_end >= $2 LIMIT 1',
    [input.frequency, input.periodEnd],
  );
  if (later) throw conflict(`That period is closed. The last run ended on ${later.period_end}.`);
  const parameters = await loadParameters(ctx);
  const [run] = await tx.query<{ id: string }>(
    `INSERT INTO commission_run (frequency, period_end, status, prepared_by)
     VALUES ($1, $2, 'PREPARED', $3) RETURNING id`,
    [input.frequency, input.periodEnd, ctx.actor.id],
  );
  if (!run) throw new Error('The run was not created');
  await tx.query(
    `UPDATE commission_line l SET run_id = $1 FROM party p
     WHERE p.id = l.party_id AND p.pay_frequency = $2 AND l.run_id IS NULL AND l.status = 'READY'
       AND l.earned_on <= $3`,
    [run.id, input.frequency, input.periodEnd],
  );
  const parties = await tx.query<PayParty>(
    `SELECT p.id, p.name, p.bank_last4, p.bank_changed_on, p.pay_hold_reason,
            (SELECT result FROM credential_check c WHERE c.party_id = p.id AND kind = 'SANCTIONS') AS sanctions,
            coalesce(last.closing_balance, 0)::text AS opening,
            (SELECT avg(paid)::numeric(14,2)::text FROM payment h WHERE h.party_id = p.id AND h.paid > 0) AS typical,
            p.tax_treatment = 'WITHHELD' OR (p.tax_treatment = 'REPORTED' AND NOT EXISTS
              (SELECT 1 FROM document d WHERE d.party_id = p.id AND d.kind = 'W9' AND d.status = 'ACCEPTED')) AS withhold
     FROM party p LEFT JOIN LATERAL
       (SELECT closing_balance FROM payment h JOIN commission_run r ON r.id = h.run_id
        WHERE h.party_id = p.id ORDER BY r.period_end DESC LIMIT 1) last ON true
     WHERE p.pay_frequency = $2 AND (coalesce(last.closing_balance, 0) <> 0 OR EXISTS
       (SELECT 1 FROM commission_line l WHERE l.party_id = p.id AND l.run_id = $1) OR EXISTS
       (SELECT 1 FROM pay_agreement g WHERE g.party_id = p.id AND g.kind = 'DRAW' AND g.status = 'ACTIVE'
          AND g.starts_on <= $3 AND (g.ends_on IS NULL OR g.ends_on >= $3)))
     ORDER BY p.name`,
    [run.id, input.frequency, input.periodEnd],
  );
  for (const party of parties) {
    const amounts = await tx.query<{ amount: string; kind: string }>(
      'SELECT amount::text, kind FROM commission_line WHERE party_id = $1 AND run_id = $2',
      [party.id, run.id],
    );
    // Money lent is not pay, so nothing is taken from it.
    const lent = sum(amounts.filter((line) => line.kind === 'LOAN').map((line) => line.amount));
    const earned = money(sum(amounts.map((line) => line.amount)).minus(lent));
    const afterAdvances = await recoverAdvances(ctx, party, run.id, earned);
    const settled = await settleAgreements(ctx, party.id, run.id, afterAdvances, input.periodEnd);
    const activity = money(lent.plus(settled));
    const holds: string[] = [];
    if (party.pay_hold_reason) holds.push(party.pay_hold_reason);
    if (!party.bank_last4) holds.push('No bank account is on file.');
    if (party.sanctions !== 'CLEAR') holds.push('Sanctions screening is not clear.');
    if (
      party.bank_changed_on &&
      addDays(party.bank_changed_on, parameters.bank_change_hold_days) > ctx.today
    ) {
      holds.push(`Bank details changed on ${formatDate(party.bank_changed_on)}.`);
    }
    holds.push(...(await splitHolds(ctx, party.id)));
    const wouldPay = dec(party.opening).plus(activity);
    holds.push(...(await ownHolds(ctx, party.id, money(wouldPay))));
    for (const name of await openWorkflows(ctx, party.id, 'PAY'))
      holds.push(`${name} is not finished.`);
    const outcome = settle({
      openingBalance: party.opening,
      activity: [activity],
      minimumPayment: parameters.min_payment,
      holdReasons: holds,
    });
    const typical = party.typical === null ? null : dec(party.typical);
    const unusual =
      outcome.paid.lessThanOrEqualTo(0) || (typical && typical.isZero())
        ? null
        : typical === null
          ? 'First payment'
          : outcome.paid.greaterThan(typical.times(parameters.unusual_payment_factor))
            ? `${outcome.paid.dividedBy(typical).toDecimalPlaces(1).toString()} times the usual ${formatMoney(typical)}`
            : null;
    const withheld =
      party.withhold && outcome.paid.greaterThan(0)
        ? money(outcome.paid.times(parameters.withholding_pct).dividedBy(100))
        : '0.00';
    const [payment] = await tx.query<{ id: string }>(
      `INSERT INTO payment (run_id, party_id, opening_balance, activity, paid, closing_balance,
                            hold_reason, unusual, withheld) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
      [
        run.id,
        party.id,
        party.opening,
        activity,
        money(outcome.paid),
        money(outcome.closingBalance),
        outcome.holdReason,
        unusual,
        withheld,
      ],
    );
    if (payment)
      await recordParts(
        ctx,
        { id: payment.id, partyId: party.id, paid: money(outcome.paid.minus(withheld)) },
        run.id,
      );
  }
  await audit(ctx, {
    action: 'RUN_PREPARED',
    subject: ['commission_run', run.id],
    summary: `${input.frequency.toLowerCase()} run to ${formatDate(input.periodEnd)}, ${parties.length} ${parties.length === 1 ? 'person' : 'people'}`,
  });
  return run.id;
};

/** Puts everything back as it was, so the run can be prepared again after a fix. */
export const discardRun = async (ctx: Ctx, id: string): Promise<void> => {
  const run = await lockRun(ctx, id);
  if (run.status !== 'PREPARED')
    throw conflict('Only a run that is not yet approved can be discarded.');
  // Recovery from other business is the only thing a run posts itself.
  await ctx.tx.query(
    `UPDATE advance_account a SET recovered = a.recovered + l.total FROM
       (SELECT policy_id, party_id, sum(amount) AS total FROM commission_line
        WHERE run_id = $1 AND kind = 'RECOVERY' AND event_id IS NULL GROUP BY 1, 2) l
     WHERE a.policy_id = l.policy_id AND a.party_id = l.party_id`,
    [id],
  );
  await ctx.tx.query(
    `DELETE FROM commission_line WHERE run_id = $1 AND ((kind = 'RECOVERY' AND event_id IS NULL)
       OR kind IN ('LOAN_REPAID', 'DRAW', 'DRAW_REPAID', 'TOP_UP'))`,
    [id],
  );
  await ctx.tx.query('UPDATE commission_line SET run_id = NULL WHERE run_id = $1', [id]);
  await ctx.tx.query('DELETE FROM commission_run WHERE id = $1', [id]);
  await audit(ctx, {
    action: 'RUN_DISCARDED',
    subject: ['commission_run', id],
    summary: `${run.frequency.toLowerCase()} run to ${run.periodEnd}`,
  });
};

/** PAY-4: the person who prepared a run cannot approve it. The database enforces it too. */
export const approveRun = async (ctx: Ctx, id: string): Promise<void> => {
  const run = await lockRun(ctx, id);
  if (run.status !== 'PREPARED') throw conflict('This run is already approved.');
  if (run.preparedById === ctx.actor.id) {
    throw forbidden('You prepared this run, so someone else must approve it.');
  }
  await ctx.tx.query(
    "UPDATE commission_run SET status = 'APPROVED', approved_by = $2 WHERE id = $1",
    [id, ctx.actor.id],
  );
  await audit(ctx, {
    action: 'RUN_APPROVED',
    subject: ['commission_run', id],
    summary: `${formatMoney(run.paid)} to ${run.people - run.held} ${run.people - run.held === 1 ? 'person' : 'people'}`,
  });
};

/** PAY-7, PAY-11: releases the payment file and posts entries that must balance. */
export const payRun = async (ctx: Ctx, id: string): Promise<void> => {
  const run = await lockRun(ctx, id);
  if (run.status !== 'APPROVED') throw conflict('A run must be approved before it is paid.');
  if (ctx.via === 'AGENT') throw forbidden('The agent never releases payments.');
  const [totals] = await ctx.tx.query<{
    expense: string;
    advanced: string;
    recovered: string;
    agreements: string;
    paid: string;
    withheld: string;
    payable: string;
  }>(
    `SELECT coalesce(sum(amount) FILTER (WHERE kind NOT IN ('ADVANCE', 'RECOVERY', 'LOAN', 'LOAN_REPAID', 'DRAW', 'DRAW_REPAID')), 0)::text AS expense,
            coalesce(sum(amount) FILTER (WHERE kind = 'ADVANCE'), 0)::text AS advanced,
            coalesce(-sum(amount) FILTER (WHERE kind = 'RECOVERY'), 0)::text AS recovered,
            coalesce(sum(amount) FILTER (WHERE kind IN ('LOAN', 'LOAN_REPAID', 'DRAW', 'DRAW_REPAID')), 0)::text AS agreements,
            (SELECT coalesce(sum(paid), 0)::text FROM payment WHERE run_id = $1) AS paid,
            (SELECT coalesce(sum(withheld), 0)::text FROM payment WHERE run_id = $1) AS withheld,
            (SELECT coalesce(sum(closing_balance - opening_balance), 0)::text FROM payment WHERE run_id = $1) AS payable
     FROM commission_line WHERE run_id = $1`,
    [id],
  );
  if (!totals) throw notFound('That run');
  const entries: [account: string, amount: string][] = [
    ['Commission expense', totals.expense],
    ['Agent advances receivable', money(dec(totals.advanced).minus(totals.recovered))],
    ['Loans and draws receivable', totals.agreements],
    ['Commissions payable', money(dec(totals.payable).negated())],
    ['Tax withheld payable', money(dec(totals.withheld).negated())],
    ['Cash clearing', money(dec(totals.paid).minus(totals.withheld).negated())],
  ];
  if (!sum(entries.map(([, amount]) => amount)).isZero()) {
    throw conflict('The entries for this run do not balance, so nothing was paid.');
  }
  for (const [account, amount] of entries) {
    if (dec(amount).isZero()) continue;
    const debit = dec(amount).greaterThan(0);
    await ctx.tx.query(
      `INSERT INTO journal_entry (run_id, account, debit, credit, posted_on, memo)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        id,
        account,
        debit ? amount : '0',
        debit ? '0' : money(dec(amount).abs()),
        ctx.today,
        `${run.frequency.toLowerCase()} run to ${run.periodEnd}`,
      ],
    );
  }
  await ctx.tx.query("UPDATE commission_run SET status = 'PAID', paid_on = $2 WHERE id = $1", [
    id,
    ctx.today,
  ]);
  await audit(ctx, {
    action: 'RUN_PAID',
    subject: ['commission_run', id],
    summary: `${formatMoney(totals.paid)} released`,
  });
};

/** Pay that has arrived since the last run, for "what will I be paid?" (POR-1). */
export const nextPay = async (
  ctx: Ctx,
  partyId: string,
): Promise<{
  readonly amount: string;
  readonly held: string;
  readonly date: IsoDate;
  readonly owed: string;
  /** What will be taken for advances that policies can no longer repay, and why. */
  readonly recovery: PlannedRecovery[];
  /** What the amount is made of, by kind of line, plus any balance carried in. */
  readonly parts: { readonly kind: string; readonly lines: number; readonly amount: string }[];
}> => {
  const [row] = await ctx.tx.query<{
    ready: string;
    held: string;
    opening: string;
    frequency: Frequency;
    last_end: IsoDate | null;
  }>(
    `SELECT
       (SELECT coalesce(sum(amount), 0)::text FROM commission_line l LEFT JOIN commission_run r ON r.id = l.run_id
        WHERE l.party_id = p.id AND l.status = 'READY' AND (l.run_id IS NULL OR r.status <> 'PAID')) AS ready,
       (SELECT coalesce(sum(amount), 0)::text FROM commission_line l
        WHERE l.party_id = p.id AND l.status = 'HELD') AS held,
       (SELECT coalesce((SELECT closing_balance FROM payment h JOIN commission_run r ON r.id = h.run_id
          WHERE h.party_id = p.id AND r.status = 'PAID' ORDER BY r.period_end DESC LIMIT 1), 0)::text) AS opening,
       p.pay_frequency AS frequency,
       (SELECT max(period_end) FROM commission_run r WHERE r.frequency = p.pay_frequency AND r.status = 'PAID') AS last_end
     FROM party p WHERE p.id = $1`,
    [partyId],
  );
  if (!row) throw notFound('That producer');
  const parts = await ctx.tx.query<{ kind: string; lines: number; amount: string }>(
    `SELECT l.kind, count(*)::int AS lines, sum(l.amount)::text AS amount
     FROM commission_line l LEFT JOIN commission_run r ON r.id = l.run_id
     WHERE l.party_id = $1 AND l.status = 'READY' AND (l.run_id IS NULL OR r.status <> 'PAID')
     GROUP BY l.kind ORDER BY sum(l.amount) DESC`,
    [partyId],
  );
  if (!dec(row.opening).isZero()) {
    parts.unshift({ kind: 'CARRIED', lines: 0, amount: row.opening });
  }
  const [prepared] = await ctx.tx.query(
    `SELECT 1 FROM commission_line l JOIN commission_run r ON r.id = l.run_id
     WHERE l.party_id = $1 AND r.status <> 'PAID'
       AND ((l.kind = 'RECOVERY' AND l.event_id IS NULL) OR l.kind IN ('LOAN_REPAID', 'DRAW', 'DRAW_REPAID', 'TOP_UP'))`,
    [partyId],
  );
  // A run being prepared has already taken its share, so it is not counted twice.
  const recovery = prepared ? [] : await planRecovery(ctx, partyId, row.ready);
  const taken = recovery.reduce((total, item) => total.plus(item.taken), ZERO);
  if (!taken.isZero())
    parts.push({ kind: 'RECOVERY', lines: recovery.length, amount: money(taken.negated()) });
  // The same rules a run follows, so the figure here is what the run will show.
  const [lent] = await ctx.tx.query<{ amount: string }>(
    `SELECT coalesce(sum(amount), 0)::text AS amount FROM commission_line l LEFT JOIN commission_run r ON r.id = l.run_id
     WHERE l.party_id = $1 AND l.kind = 'LOAN' AND l.status = 'READY' AND (l.run_id IS NULL OR r.status <> 'PAID')`,
    [partyId],
  );
  const own = prepared
    ? []
    : await planAgreements(
        ctx,
        partyId,
        money(
          dec(row.ready)
            .minus(lent?.amount ?? 0)
            .minus(taken),
        ),
        ctx.today,
      );
  for (const line of own) parts.push({ kind: line.kind, lines: 1, amount: line.amount });
  const agreed = own.reduce((total, line) => total.plus(line.amount), ZERO);
  const owed = (await listAdvances(ctx, partyId)).reduce(
    (total, account) => total.plus(account.balance),
    ZERO,
  );
  const days: Record<Frequency, number> = { WEEKLY: 7, BIWEEKLY: 14, MONTHLY: 31, QUARTERLY: 92 };
  const due = row.last_end ? addDays(row.last_end, days[row.frequency]) : ctx.today;
  return {
    amount: money(dec(row.ready).plus(row.opening).minus(taken).plus(agreed)),
    held: row.held,
    date: due < ctx.today ? ctx.today : due,
    owed: money(owed),
    recovery: recovery.map(({ account: _account, ...item }) => item),
    parts,
  };
};

/** PAY-15: the files a bank and a general ledger take in. The formats sit behind an interface. */
export const paymentFile = async (ctx: Ctx, ports: Ports, id: string): Promise<ExportFile> => {
  const run = await getSummary(ctx, id);
  if (run.status !== 'PAID') throw conflict('Release the run first.');
  const rows = await ctx.tx.query<{ payee: string; last4: string; amount: string }>(
    `SELECT coalesce(m.holder, p.name) AS payee, coalesce(m.account_last4, p.bank_last4, '') AS last4,
            coalesce(t.amount, y.paid - y.withheld)::text AS amount FROM payment y
     JOIN party p ON p.id = y.party_id LEFT JOIN payment_part t ON t.payment_id = y.id
     LEFT JOIN payment_method m ON m.id = t.method_id
     WHERE y.run_id = $1 AND y.paid > 0 ORDER BY p.name, amount DESC`,
    [id],
  );
  return ports.payouts.payments(run.periodEnd, rows);
};

export interface LedgerEntry {
  readonly date: IsoDate;
  readonly account: string;
  readonly debit: string;
  readonly credit: string;
  readonly memo: string;
}

export const listLedger = (
  ctx: Ctx,
  filter: { readonly runId?: string; readonly from?: IsoDate; readonly to?: IsoDate },
): Promise<LedgerEntry[]> =>
  ctx.tx.query<LedgerEntry>(
    `SELECT posted_on AS date, account, debit::text, credit::text, memo FROM journal_entry
     WHERE ($1::uuid IS NULL OR run_id = $1) AND ($2::date IS NULL OR posted_on >= $2)
       AND ($3::date IS NULL OR posted_on <= $3)
     ORDER BY posted_on, memo, credit, account`,
    [filter.runId ?? null, filter.from ?? null, filter.to ?? null],
  );

export const ledgerFile = async (ctx: Ctx, ports: Ports, id: string): Promise<ExportFile> => {
  const run = await getSummary(ctx, id);
  if (run.status !== 'PAID') throw conflict('Release the run first.');
  return ports.payouts.ledger(run.periodEnd, await listLedger(ctx, { runId: id }));
};

/** UX-08: what a new bank account does to the next payment, before it is saved. */
export const bankEffect = async (
  ctx: Ctx,
  partyId: string,
): Promise<{ readonly amount: string; readonly date: IsoDate; readonly heldUntil: IsoDate }> => {
  const { bank_change_hold_days: days } = await loadParameters(ctx);
  const { amount, date } = await nextPay(ctx, partyId);
  return { amount, date, heldUntil: addDays(ctx.today, days) };
};
