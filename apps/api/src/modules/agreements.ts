import {
  type AgreementFact,
  type IsoDate,
  ZERO,
  agreementLines,
  dec,
  formatDate,
  formatMoney,
  money,
  vestedPct,
} from '@pmc/domain';
import { conflict, forbidden, invalid, notFound } from '../http/errors.js';
import { insertLine } from './commissions.js';
import { type Ctx, audit } from './context.js';
import { closeWorkItem, openWorkItem } from './work-items.js';

export interface Agreement {
  readonly id: string;
  readonly partyId: string;
  readonly kind: 'LOAN' | 'DRAW';
  readonly amount: string | null;
  readonly perRun: string;
  readonly recoverable: boolean;
  readonly mostOwed: string | null;
  readonly startsOn: IsoDate;
  readonly endsOn: IsoDate | null;
  readonly reason: string;
  readonly status: 'WAITING' | 'ACTIVE' | 'DECLINED';
  readonly askedBy: string;
  /** The sum of its lines: what was paid out less what came back. */
  readonly balance: string;
}

const AGREEMENT = `SELECT g.id, g.party_id AS "partyId", g.kind, g.amount::text, g.per_run::text AS "perRun", g.recoverable,
    g.most_owed::text AS "mostOwed", g.starts_on AS "startsOn", g.ends_on AS "endsOn", g.reason, g.status, u.name AS "askedBy",
    (SELECT coalesce(sum(l.amount), 0) FROM commission_line l WHERE l.agreement_id = g.id AND l.kind <> 'TOP_UP')::numeric(14, 2)::text AS balance
  FROM pay_agreement g JOIN app_user u ON u.id = g.asked_by`;

export const listAgreements = (ctx: Ctx, partyId: string): Promise<Agreement[]> =>
  ctx.tx.query<Agreement>(`${AGREEMENT} WHERE g.party_id = $1 ORDER BY g.asked_at DESC`, [partyId]);

export interface NewAgreement {
  readonly kind: 'LOAN' | 'DRAW';
  readonly amount: string | null;
  readonly perRun: string;
  readonly recoverable: boolean;
  readonly mostOwed: string | null;
  readonly startsOn: IsoDate;
  readonly endsOn: IsoDate | null;
  readonly reason: string;
}

/** FIX-28: money lent or guaranteed. It counts only once a second person agrees. */
export const askAgreement = async (
  ctx: Ctx,
  partyId: string,
  input: NewAgreement,
): Promise<string> => {
  if (ctx.via === 'AGENT') throw forbidden('The agent never lends or guarantees money.');
  const [party] = await ctx.tx.query<{ name: string; status: string }>(
    'SELECT name, status FROM party WHERE id = $1 FOR UPDATE',
    [partyId],
  );
  if (!party) throw notFound('That producer');
  if (party.status !== 'ACTIVE') throw conflict('Only someone who sells for you can have this.');
  if (input.kind === 'LOAN' && !input.amount) throw invalid('Enter the amount of the loan.');
  if (input.endsOn && input.endsOn < input.startsOn)
    throw invalid('The last day is before the first day.');
  const open = (await listAgreements(ctx, partyId)).find(
    (item) =>
      item.kind === 'DRAW' &&
      input.kind === 'DRAW' &&
      item.status !== 'DECLINED' &&
      (item.endsOn === null || item.endsOn >= input.startsOn),
  );
  if (open) throw conflict('They already have a guaranteed amount for those dates.');
  const [row] = await ctx.tx.query<{ id: string }>(
    `INSERT INTO pay_agreement (party_id, kind, amount, per_run, recoverable, most_owed, starts_on, ends_on, reason, asked_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
    [
      partyId,
      input.kind,
      input.kind === 'LOAN' ? input.amount : null,
      input.perRun,
      input.kind === 'LOAN' || input.recoverable,
      input.kind === 'DRAW' ? input.mostOwed : null,
      input.startsOn,
      input.kind === 'DRAW' ? input.endsOn : null,
      input.reason,
      ctx.actor.id,
    ],
  );
  const words = inWords(input);
  await openWorkItem(ctx, {
    type: 'AGREEMENT_APPROVAL',
    title: `Approve for ${party.name}: ${words}`,
    detail: input.reason,
    subject: ['pay_agreement', row?.id ?? ''],
    amount: input.amount ?? input.perRun,
    notFor: ctx.actor.id,
  });
  await audit(ctx, {
    action: 'AGREEMENT_ASKED',
    subject: ['party', partyId],
    summary: `Asked for ${words}. ${input.reason}`,
    after: input,
  });
  return row?.id ?? '';
};

const inWords = (item: Pick<NewAgreement, 'kind' | 'amount' | 'perRun' | 'recoverable'>): string =>
  item.kind === 'LOAN'
    ? `a loan of ${formatMoney(item.amount ?? 0)}, repaid ${formatMoney(item.perRun)} from each payment`
    : `${formatMoney(item.perRun)} guaranteed in each payment${item.recoverable ? ', earned back later' : ', never paid back'}`;

export const decideAgreement = async (ctx: Ctx, id: string, approve: boolean): Promise<void> => {
  if (ctx.via === 'AGENT') throw forbidden('A person decides this.');
  const [row] = await ctx.tx.query<Agreement & { askedById: string }>(
    `${AGREEMENT.replace('SELECT g.id', 'SELECT g.asked_by AS "askedById", g.id')} WHERE g.id = $1 FOR UPDATE OF g`,
    [id],
  );
  if (!row) throw notFound('That request');
  if (row.status !== 'WAITING') throw conflict('This has already been decided.');
  if (approve && row.askedById === ctx.actor.id)
    throw forbidden('You asked for this, so someone else must approve it.');
  await ctx.tx.query('UPDATE pay_agreement SET status = $2, decided_by = $3 WHERE id = $1', [
    id,
    approve ? 'ACTIVE' : 'DECLINED',
    approve ? ctx.actor.id : null,
  ]);
  if (approve && row.kind === 'LOAN')
    await insertLine(ctx, {
      partyId: row.partyId,
      policyId: null,
      agreementId: id,
      kind: 'LOAN',
      amount: row.amount ?? '0',
      trace: [
        { label: 'Loan', detail: 'Money lent, not earned', value: formatMoney(row.amount ?? 0) },
        {
          label: 'Paid back',
          detail: 'From each later payment, at most',
          value: formatMoney(row.perRun),
        },
      ],
      earnedOn: row.startsOn > ctx.today ? row.startsOn : ctx.today,
    });
  await closeWorkItem(ctx, 'AGREEMENT_APPROVAL', id, approve ? 'Approved' : 'Declined');
  await audit(ctx, {
    action: approve ? 'AGREEMENT_APPROVED' : 'AGREEMENT_DECLINED',
    subject: ['party', row.partyId],
    summary: inWords(row),
  });
};

/** Ends a guarantee. What is still owed on it is collected as before. */
export const endAgreement = async (ctx: Ctx, id: string, endsOn: IsoDate): Promise<void> => {
  if (ctx.via === 'AGENT') throw forbidden('A person decides this.');
  const [row] = await ctx.tx.query<{ party_id: string }>(
    `UPDATE pay_agreement SET ends_on = $2 WHERE id = $1 AND kind = 'DRAW' AND status = 'ACTIVE'
       AND starts_on <= $2 AND (ends_on IS NULL OR ends_on > $2) RETURNING party_id`,
    [id, endsOn],
  );
  if (!row) throw conflict('Only a guarantee that is running can be ended.');
  await audit(ctx, {
    action: 'AGREEMENT_ENDED',
    subject: ['party', row.party_id],
    summary: `The guaranteed amount ends on ${formatDate(endsOn)}`,
  });
};

export interface PlannedAgreement {
  readonly agreementId: string;
  readonly kind: 'LOAN_REPAID' | 'DRAW' | 'TOP_UP' | 'DRAW_REPAID';
  readonly amount: string;
  readonly balance: string;
  readonly perRun: string;
}

/** What the next run adds or takes. A loan is not repaid from the payment that pays it out. */
export const planAgreements = async (
  ctx: Ctx,
  partyId: string,
  activity: string,
  on: IsoDate,
): Promise<PlannedAgreement[]> => {
  const rows = await ctx.tx.query<AgreementFact>(
    `SELECT * FROM (
       SELECT g.id, g.kind, g.per_run::text AS "perRun", g.recoverable, g.most_owed::text AS "limit",
         g.ends_on IS NOT NULL AND g.ends_on < $2 AS ended,
         (SELECT coalesce(sum(l.amount), 0) FROM commission_line l LEFT JOIN commission_run r ON r.id = l.run_id
          WHERE l.agreement_id = g.id AND l.kind <> 'TOP_UP' AND (l.kind <> 'LOAN' OR r.status = 'PAID'))::numeric(14, 2)::text AS balance
       FROM pay_agreement g JOIN party p ON p.id = g.party_id
       WHERE g.party_id = $1 AND g.status = 'ACTIVE' AND g.starts_on <= $2) x
     ORDER BY x.id`,
    [partyId, on],
  );
  return agreementLines(rows, activity).map((line) => {
    const row = rows.find((item) => item.id === line.agreementId);
    return {
      agreementId: line.agreementId,
      kind: line.kind,
      amount: money(line.amount),
      balance: row?.balance ?? '0',
      perRun: row?.perRun ?? '0',
    };
  });
};

const SAID = {
  LOAN_REPAID: ['Loan repaid', 'From this payment'],
  DRAW: ['Topped up', 'To your guaranteed amount. You earn it back later'],
  TOP_UP: ['Topped up', 'To your guaranteed amount. It is yours to keep'],
  DRAW_REPAID: ['Earned back', 'From pay above your guaranteed amount'],
} as const;

/** Posts the plan as lines of a run. Returns the activity with them in it. */
export const settleAgreements = async (
  ctx: Ctx,
  partyId: string,
  runId: string,
  activity: string,
  on: IsoDate,
): Promise<string> => {
  let total = dec(activity);
  for (const line of await planAgreements(ctx, partyId, activity, on)) {
    total = total.plus(line.amount);
    const [label, detail] = SAID[line.kind];
    const after = line.kind === 'TOP_UP' ? ZERO : dec(line.balance).plus(line.amount);
    await insertLine(ctx, {
      partyId,
      policyId: null,
      agreementId: line.agreementId,
      kind: line.kind,
      amount: line.amount,
      runId,
      trace: [
        {
          label: line.kind === 'LOAN_REPAID' ? 'Most from each payment' : 'Guaranteed amount',
          detail: 'As agreed',
          value: formatMoney(line.perRun),
        },
        { label, detail, value: formatMoney(dec(line.amount).abs()) },
        { label: 'Still owed', detail: 'After this payment', value: formatMoney(after) },
      ],
      earnedOn: on,
    });
  }
  return money(total);
};

/** The share of renewals someone keeps if their contract ends on a day. */
export const vestingOn = async (
  ctx: Ctx,
  partyId: string,
  day: IsoDate,
  forCause: boolean,
): Promise<{ readonly pct: number; readonly years: number; readonly hasScale: boolean }> => {
  const [row] = await ctx.tx.query<{
    vesting: { years: number; pct: number }[] | null;
    lost: boolean;
    years: number;
  }>(
    `SELECT c.vesting, c.vesting_lost_for_cause AS lost,
       (SELECT greatest(0, extract(year FROM age($2::date, min(f.effective_from))))::int FROM contract f WHERE f.party_id = $1) AS years
     FROM contract c WHERE c.party_id = $1 ORDER BY c.effective_from DESC LIMIT 1`,
    [partyId, day],
  );
  if (!row?.vesting) return { pct: 100, years: row?.years ?? 0, hasScale: false };
  return {
    pct: forCause && row.lost ? 0 : vestedPct(row.vesting, row.years),
    years: row.years,
    hasScale: true,
  };
};
