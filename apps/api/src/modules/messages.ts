import { notFound } from '../http/errors.js';
import type { Ports } from '../ports/registry.js';
import { type Ctx, audit } from './context.js';

export interface Message {
  readonly id: string;
  readonly recipient: string;
  readonly subject: string;
  readonly body: string;
  readonly simulated: boolean;
  readonly sentBy: string;
  readonly sentAt: string;
}

export const listMessages = (ctx: Ctx, partyId: string): Promise<Message[]> =>
  ctx.tx.query<Message>(
    `SELECT id, recipient, subject, body, simulated, sent_by AS "sentBy", sent_at::text AS "sentAt"
     FROM message WHERE party_id = $1 ORDER BY sent_at DESC LIMIT 100`,
    [partyId],
  );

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
  const [saved] = await ctx.tx.query(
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
  await ports.mail.send({ to, subject: message.subject, body: message.body });
  if (message.partyId) {
    await audit(ctx, {
      action: 'MESSAGE_SENT',
      subject: ['party', message.partyId],
      summary: `Email: ${message.subject}`,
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
