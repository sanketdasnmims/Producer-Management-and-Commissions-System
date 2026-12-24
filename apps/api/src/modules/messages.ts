import { notFound } from '../http/errors.js';
import type { Ports } from '../ports/registry.js';
import { type Ctx, audit } from './context.js';

export interface Message {
  readonly id: string;
  readonly recipient: string;
  readonly subject: string;
  readonly body: string;
  readonly simulated: boolean;
  /** WAITING means it has not gone out yet. */
  readonly status: 'SENT' | 'WAITING';
  readonly sentBy: string;
  readonly sentAt: string;
}

export const listMessages = (ctx: Ctx, partyId: string): Promise<Message[]> =>
  ctx.tx.query<Message>(
    `SELECT id, recipient, subject, body, simulated, status, sent_by AS "sentBy", sent_at::text AS "sentAt"
     FROM message WHERE party_id = $1 ORDER BY sent_at DESC LIMIT 100`,
    [partyId],
  );

/** A mail service that is down never undoes the work the message is about. The message waits. */
const deliver = async (
  ctx: Ctx,
  ports: Ports,
  message: {
    readonly id: string;
    readonly to: string;
    readonly subject: string;
    readonly body: string;
  },
): Promise<boolean> => {
  const { id, ...content } = message;
  const sent = await ports.mail.send(content).then(
    () => true,
    () => false,
  );
  await ctx.tx.query(
    `UPDATE message SET status = $2, sent_at = CASE WHEN $2 = 'SENT' THEN now() ELSE sent_at END,
       tries = CASE WHEN status = 'WAITING' THEN tries + 1 ELSE tries END WHERE id = $1`,
    [id, sent ? 'SENT' : 'WAITING'],
  );
  return sent;
};

/** Sends what is still waiting, oldest first. Stops at the first failure, so order is kept. */
export const sendWaitingMessages = async (
  ctx: Ctx,
  ports: Ports,
): Promise<{ readonly sent: number; readonly waiting: number }> => {
  const waiting = await ctx.tx.query<{ id: string; to: string; subject: string; body: string }>(
    `SELECT id, recipient AS "to", subject, body FROM message WHERE status = 'WAITING'
     ORDER BY sent_at LIMIT 500 FOR UPDATE SKIP LOCKED`,
  );
  let sent = 0;
  for (const message of waiting) {
    if (!(await deliver(ctx, ports, message))) break;
    sent += 1;
  }
  return { sent, waiting: waiting.length - sent };
};

/** Sends one email and keeps a copy. With a key, the same message goes out only once. */
export const sendMessage = async (
  ctx: Ctx,
  ports: Ports,
  message: {
    readonly partyId: string | null;
    readonly to?: string;
    readonly subject: string;
    readonly body: string;
    readonly onceKey?: string;
  },
): Promise<boolean> => {
  const [party] = message.partyId
    ? await ctx.tx.query<{ email: string | null }>('SELECT email FROM party WHERE id = $1', [
        message.partyId,
      ])
    : [];
  if (message.partyId && !party) throw notFound('That producer');
  const to = message.to ?? party?.email;
  if (!to) return false;
  const [saved] = await ctx.tx.query<{ id: string }>(
    `INSERT INTO message (party_id, recipient, subject, body, once_key, simulated, sent_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (tenant_id, once_key) DO NOTHING RETURNING id`,
    [
      message.partyId,
      to,
      message.subject,
      message.body,
      message.onceKey ?? null,
      ports.mail.simulated,
      ctx.actor.name,
    ],
  );
  if (!saved) return false;
  const sent = await deliver(ctx, ports, {
    id: saved.id,
    to,
    subject: message.subject,
    body: message.body,
  });
  if (message.partyId) {
    await audit(ctx, {
      action: 'MESSAGE_SENT',
      subject: ['party', message.partyId],
      summary: `Email${sent ? '' : ' waiting to be sent'}: ${message.subject}`,
    });
  }
  return true;
};

export interface Note {
  readonly id: string;
  readonly body: string;
  readonly author: string;
  readonly at: string;
}
export type NoteSubject = 'party' | 'policy' | 'onboarding_case';

export const listNotes = (ctx: Ctx, type: NoteSubject, id: string): Promise<Note[]> =>
  ctx.tx.query<Note>(
    `SELECT id, body, author, at::text FROM note WHERE subject_type = $1 AND subject_id = $2
     ORDER BY at DESC`,
    [type, id],
  );

export const addNote = async (
  ctx: Ctx,
  type: NoteSubject,
  id: string,
  body: string,
): Promise<void> => {
  // The table name comes from a fixed list, never from the request.
  const table = { party: 'party', policy: 'policy', onboarding_case: 'onboarding_case' }[type];
  const [subject] = await ctx.tx.query(`SELECT 1 FROM ${table} WHERE id = $1`, [id]);
  if (!subject) throw notFound('That record');
  await ctx.tx.query(
    'INSERT INTO note (subject_type, subject_id, body, author) VALUES ($1, $2, $3, $4)',
    [type, id, body, ctx.actor.name],
  );
  await audit(ctx, { action: 'NOTE_ADDED', subject: [type, id], summary: 'Added a note' });
};
