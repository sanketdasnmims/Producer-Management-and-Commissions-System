import { type IsoDate, type TraceStep, dec, formatMoney, money } from '@pmc/domain';
import { conflict, notFound } from '../http/errors.js';
import { postAdjustment, replayLine } from './commissions.js';
import { type Ctx, audit } from './context.js';
import { loadParameters } from './parameters.js';
import { closeWorkItem, openWorkItem } from './work-items.js';

export interface DisputeMessage {
  readonly author: 'PRODUCER' | 'AI' | 'PERSON';
  readonly authorName: string;
  readonly body: string;
  readonly steps: TraceStep[];
  readonly at: string;
}

export interface Dispute {
  readonly id: string;
  readonly number: number;
  readonly partyId: string;
  readonly partyName: string;
  readonly lineId: string | null;
  readonly policyNumber: string | null;
  readonly status: 'ANSWERED' | 'WITH_PERSON' | 'CLOSED';
  readonly finding: 'PAY_RIGHT' | 'PAY_WRONG' | 'NEEDS_PERSON';
  readonly proposedAmount: string | null;
  readonly createdAt: string;
  readonly messages: DisputeMessage[];
}

const DISPUTE = `SELECT d.id, d.number::int, d.party_id AS "partyId", p.name AS "partyName",
    d.line_id AS "lineId", y.number AS "policyNumber", d.status, d.finding,
    d.proposed_amount::text AS "proposedAmount", d.created_at::text AS "createdAt",
    (SELECT jsonb_agg(jsonb_build_object('author', m.author, 'authorName', m.author_name, 'body', m.body,
       'steps', m.steps, 'at', m.created_at) ORDER BY m.seq)
     FROM dispute_message m WHERE m.dispute_id = d.id) AS messages
  FROM dispute d JOIN party p ON p.id = d.party_id
  LEFT JOIN commission_line l ON l.id = d.line_id LEFT JOIN policy y ON y.id = l.policy_id`;

export const listDisputes = (ctx: Ctx, partyId: string | null): Promise<Dispute[]> =>
  ctx.tx.query<Dispute>(
    `${DISPUTE} WHERE ($1::uuid IS NULL OR d.party_id = $1) ORDER BY d.number DESC LIMIT 200`,
    [partyId],
  );

export const getDispute = async (ctx: Ctx, id: string): Promise<Dispute> => {
  const [dispute] = await ctx.tx.query<Dispute>(`${DISPUTE} WHERE d.id = $1`, [id]);
  if (!dispute) throw notFound('That dispute');
  return dispute;
};

const say = async (
  ctx: Ctx,
  disputeId: string,
  author: DisputeMessage['author'],
  body: string,
  steps: readonly TraceStep[] = [],
): Promise<void> => {
  await ctx.tx.query(
    `INSERT INTO dispute_message (dispute_id, author, author_name, body, steps)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      disputeId,
      author,
      author === 'AI' ? 'Assistant' : ctx.actor.name,
      body,
      JSON.stringify(steps),
    ],
  );
};

const handToPerson = async (
  ctx: Ctx,
  dispute: { id: string; partyName: string },
  detail: string,
  amount: string,
): Promise<void> => {
  const { dispute_due_days: days } = await loadParameters(ctx);
  await ctx.tx.query("UPDATE dispute SET status = 'WITH_PERSON' WHERE id = $1", [dispute.id]);
  await openWorkItem(ctx, {
    type: 'DISPUTE',
    title: `Question from ${dispute.partyName}`,
    detail,
    subject: ['dispute', dispute.id],
    amount,
    dueInDays: days,
  });
};

// DSP-5: these always go to a person, whatever the numbers say.
const WANTS_PERSON =
  /\b(person|human|someone|somebody|manager|representative|call me|speak|talk to)\b/i;
export const RESTRICTED =
  /\b(lawyer|attorney|legal|lawsuit|sue|fraud|terminat\w*|discriminat\w*)\b/i;

/** DSP-1 to DSP-6: replays the line by fixed rules, then explains, corrects or hands over. */
export const raiseDispute = async (
  ctx: Ctx,
  input: { readonly partyId: string; readonly lineId: string; readonly question: string },
): Promise<string> => {
  const replay = await replayLine(ctx, input.lineId);
  if (replay.line.partyId !== input.partyId) throw notFound('That commission line');
  const difference = dec(replay.expected).minus(replay.posted);
  const needsPerson = WANTS_PERSON.test(input.question) || RESTRICTED.test(input.question);
  const finding = needsPerson
    ? 'NEEDS_PERSON'
    : replay.holdReason === null && difference.isZero()
      ? 'PAY_RIGHT'
      : 'PAY_WRONG';
  const proposed = difference.isZero() ? null : money(difference);
  const [created] = await ctx.tx.query<{ id: string }>(
    `INSERT INTO dispute (party_id, line_id, status, finding, proposed_amount)
     VALUES ($1, $2, 'ANSWERED', $3, $4) RETURNING id`,
    [input.partyId, input.lineId, finding, proposed],
  );
  if (!created) throw new Error('The dispute was not saved');
  const dispute = { id: created.id, partyName: replay.line.partyName };
  const about = replay.line.policyNumber ? ` on ${replay.line.policyNumber}` : '';
  await say(ctx, created.id, 'PRODUCER', input.question);

  if (finding === 'NEEDS_PERSON') {
    await say(
      ctx,
      created.id,
      'AI',
      'I have passed this to the commissions team with the full calculation, so you will not need to repeat anything.',
      replay.line.trace,
    );
    await handToPerson(ctx, dispute, input.question, proposed ?? replay.line.amount);
  } else if (finding === 'PAY_RIGHT') {
    await say(
      ctx,
      created.id,
      'AI',
      `I recalculated this line${about} and it is right: ${formatMoney(replay.line.amount)}. Here is each step. If something still looks wrong, reply and a person will look at it.`,
      replay.line.trace,
    );
  } else {
    const { auto_adjust_limit: limit } = await loadParameters(ctx);
    if (replay.holdReason === null && difference.abs().lessThanOrEqualTo(limit)) {
      // DSP-4: the carrier chose to let small corrections through.
      await postAdjustment(ctx, {
        partyId: input.partyId,
        amount: money(difference),
        reason: 'Correction after a pay question',
        correctsId: input.lineId,
      });
      await ctx.tx.query("UPDATE dispute SET status = 'CLOSED' WHERE id = $1", [created.id]);
      await say(
        ctx,
        created.id,
        'AI',
        `You were right. ${formatMoney(difference)} is added to your next payment.`,
        replay.line.trace,
      );
    } else {
      const reason = replay.holdReason
        ? `The line is held: ${replay.holdReason}`
        : `I calculate ${formatMoney(replay.expected)}, but ${formatMoney(replay.posted)} was posted.`;
      await say(
        ctx,
        created.id,
        'AI',
        `${reason} The commissions team has this with the full calculation.`,
        replay.line.trace,
      );
      await handToPerson(ctx, dispute, reason, proposed ?? replay.line.amount);
    }
  }
  await audit(ctx, {
    action: 'DISPUTE_RAISED',
    subject: ['party', input.partyId],
    summary: `${formatMoney(replay.line.amount)}${about}: ${finding.toLowerCase().replace('_', ' ')}`,
  });
  return created.id;
};

/** FIX-51: a question the assistant could not answer goes to a person in the producer's own words. */
export const askPerson = async (
  ctx: Ctx,
  input: { readonly partyId: string; readonly question: string },
): Promise<string> => {
  const [party] = await ctx.tx.query<{ name: string }>('SELECT name FROM party WHERE id = $1', [
    input.partyId,
  ]);
  if (!party) throw notFound('That producer');
  const [created] = await ctx.tx.query<{ id: string }>(
    "INSERT INTO dispute (party_id, status, finding) VALUES ($1, 'ANSWERED', 'NEEDS_PERSON') RETURNING id",
    [input.partyId],
  );
  if (!created) throw new Error('The question was not saved');
  await say(ctx, created.id, 'PRODUCER', input.question);
  await handToPerson(ctx, { id: created.id, partyName: party.name }, input.question, '0');
  await audit(ctx, {
    action: 'QUESTION_ASKED',
    subject: ['party', input.partyId],
    summary: 'Asked a person a question',
  });
  return created.id;
};

const daysOld = (createdAt: string, today: IsoDate): number =>
  Math.floor((Date.parse(today) - Date.parse(createdAt.slice(0, 10))) / 86_400_000);

/** DSP-9: a producer who is not satisfied always reaches a person. */
export const replyAsProducer = async (ctx: Ctx, id: string, body: string): Promise<void> => {
  const dispute = await getDispute(ctx, id);
  const { dispute_reopen_days: limit } = await loadParameters(ctx);
  if (daysOld(dispute.createdAt, ctx.today) > limit) {
    throw conflict(`Questions can be reopened for ${limit} days. Please ask a new one.`);
  }
  await say(ctx, id, 'PRODUCER', body);
  if (dispute.status !== 'WITH_PERSON') {
    await ctx.tx.query('UPDATE dispute SET reopened = true WHERE id = $1', [id]);
    await handToPerson(ctx, dispute, body, dispute.proposedAmount ?? '0');
  }
};

/** An analyst answers, with an optional correction. The usual limits apply to the amount. */
export const resolveDispute = async (
  ctx: Ctx,
  id: string,
  input: { readonly reply: string; readonly amount: string | null },
): Promise<void> => {
  await ctx.tx.query('SELECT 1 FROM dispute WHERE id = $1 FOR UPDATE', [id]);
  const dispute = await getDispute(ctx, id);
  if (dispute.status !== 'WITH_PERSON') throw conflict('This dispute is not waiting for a person.');
  if (input.amount !== null && !dec(input.amount).isZero()) {
    await postAdjustment(ctx, {
      partyId: dispute.partyId,
      amount: input.amount,
      reason: `Dispute ${dispute.number}`,
      // Goodwill is not tied to the event, so a later recalculation does not take it back.
      correctsId: input.amount === dispute.proposedAmount ? dispute.lineId : null,
    });
  }
  await say(ctx, id, 'PERSON', input.reply);
  await ctx.tx.query("UPDATE dispute SET status = 'CLOSED' WHERE id = $1", [id]);
  await closeWorkItem(ctx, 'DISPUTE', id, 'Answered');
  await audit(ctx, {
    action: 'DISPUTE_CLOSED',
    subject: ['party', dispute.partyId],
    summary: `Dispute ${dispute.number}${input.amount ? `, corrected ${formatMoney(input.amount)}` : ''}`,
  });
};
