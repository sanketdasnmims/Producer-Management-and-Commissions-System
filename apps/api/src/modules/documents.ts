import type { IsoDate } from '@pmc/domain';
import { conflict, forbidden, invalid, notFound } from '../http/errors.js';
import type { Ports } from '../ports/registry.js';
import type { KeptReading } from './document-reading.js';
import { type Ctx, audit, isOperations, seesSensitive } from './context.js';
import { sendMessage } from './messages.js';
import { closeWorkItem, openWorkItem } from './work-items.js';

export const DOCUMENT_KINDS = {
  INSURANCE: { label: 'E&O certificate', sensitive: false },
  W9: { label: 'W-9', sensitive: true },
  VOIDED_CHECK: { label: 'Voided check', sensitive: true },
  SIGNED_CONTRACT: { label: 'Signed contract', sensitive: false },
  SIGNATURE: { label: 'Signature', sensitive: true },
  TRAINING: { label: 'Training certificate', sensitive: false },
  BACKGROUND: { label: 'Background report', sensitive: true },
  OTHER: { label: 'Other', sensitive: false },
} as const;
export type DocumentKind = keyof typeof DOCUMENT_KINDS;

export interface StoredDocument {
  readonly id: string;
  readonly partyId: string;
  readonly partyName: string;
  readonly kind: DocumentKind;
  readonly name: string;
  readonly size: number;
  readonly sensitive: boolean;
  readonly status: 'WAITING' | 'ACCEPTED' | 'REJECTED' | 'REPLACED';
  readonly reason: string | null;
  readonly expiresOn: IsoDate | null;
  readonly uploadedBy: string;
  readonly uploadedAt: string;
  readonly reviewedBy: string | null;
  /** False when this person may know the file exists but may not open it (ONB-17). */
  readonly canOpen: boolean;
  /** What was read from it. Null when nothing was, or when this person may not open it. */
  readonly reading: KeptReading | null;
}

const DOCUMENT = `SELECT d.id, d.party_id AS "partyId", p.name AS "partyName", d.kind, d.name, d.size,
    d.sensitive, d.status, d.reason, d.expires_on AS "expiresOn", d.uploaded_by AS "uploadedBy",
    d.uploaded_at::text AS "uploadedAt", d.reviewed_by AS "reviewedBy", d.reading
  FROM document d JOIN party p ON p.id = d.party_id`;

export const mayOpen = (
  ctx: Ctx,
  document: { partyId: string; kind: string; sensitive: boolean },
) =>
  isOperations(ctx)
    ? !document.sensitive || seesSensitive(ctx)
    : // A producer reads their own files, but never what a background check found.
      document.partyId === ctx.actor.partyId &&
      document.kind !== 'BACKGROUND' &&
      !(document.sensitive && ctx.actor.previewing);

export const listDocuments = async (
  ctx: Ctx,
  filter: { readonly partyId?: string | undefined; readonly waiting?: boolean } = {},
): Promise<StoredDocument[]> => {
  const rows = await ctx.tx.query<StoredDocument>(
    `${DOCUMENT} WHERE ($1::uuid IS NULL OR d.party_id = $1) AND (NOT $2 OR d.status = 'WAITING')
     ORDER BY d.uploaded_at DESC LIMIT 300`,
    [filter.partyId ?? null, filter.waiting ?? false],
  );
  return rows
    .map((row) => {
      const canOpen = mayOpen(ctx, row);
      return { ...row, canOpen, reading: canOpen ? row.reading : null };
    })
    .filter((row) => isOperations(ctx) || row.canOpen);
};

const SIGNATURES: Record<string, (bytes: Buffer) => boolean> = {
  'application/pdf': (bytes) => bytes.subarray(0, 5).toString('latin1') === '%PDF-',
  'image/png': (bytes) => bytes.subarray(1, 4).toString('latin1') === 'PNG',
  'image/jpeg': (bytes) => bytes[0] === 0xff && bytes[1] === 0xd8,
  'text/plain': (bytes) => !bytes.includes(0),
  'text/csv': (bytes) => !bytes.includes(0),
};

export const addDocument = async (
  ctx: Ctx,
  ports: Ports,
  input: {
    readonly partyId: string;
    readonly kind: DocumentKind;
    readonly name: string;
    readonly mediaType: string;
    readonly contents: Buffer;
    readonly expiresOn?: IsoDate | null | undefined;
    /** Files the system makes itself need no review. */
    readonly accepted?: boolean;
  },
): Promise<string> => {
  if (input.contents.length === 0) throw invalid('That file is empty.');
  if (!SIGNATURES[input.mediaType]?.(input.contents))
    throw invalid('That file is not what its name says. Use a PDF, PNG, JPG, CSV or text file.');
  const [party] = await ctx.tx.query<{ name: string }>('SELECT name FROM party WHERE id = $1', [
    input.partyId,
  ]);
  if (!party) throw notFound('That producer');
  // A contract signed again takes the place of the earlier one, which was accepted by itself.
  if (input.kind === 'SIGNED_CONTRACT' || input.kind === 'SIGNATURE')
    await ctx.tx.query(
      "UPDATE document SET status = 'REPLACED' WHERE party_id = $1 AND kind = $2 AND status = 'ACCEPTED'",
      [input.partyId, input.kind],
    );
  // A newer file of the same kind takes the place of one still waiting or turned down.
  if (input.kind !== 'OTHER' && input.kind !== 'TRAINING') {
    const replaced = await ctx.tx.query<{ id: string }>(
      `UPDATE document SET status = 'REPLACED' WHERE party_id = $1 AND kind = $2
         AND status IN ('WAITING', 'REJECTED') RETURNING id`,
      [input.partyId, input.kind],
    );
    for (const { id } of replaced) await closeWorkItem(ctx, 'DOCUMENT', id, 'Replaced');
  }
  const { label, sensitive } = DOCUMENT_KINDS[input.kind];
  const [row] = await ctx.tx.query<{ id: string }>(
    `INSERT INTO document (party_id, kind, name, media_type, size, sealed, sensitive, status, expires_on, uploaded_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
    [
      input.partyId,
      input.kind,
      input.name.replace(/[^\p{L}\p{N} ._()-]/gu, '_').slice(0, 120),
      input.mediaType,
      input.contents.length,
      ports.files.seal(input.contents),
      sensitive,
      input.accepted ? 'ACCEPTED' : 'WAITING',
      input.expiresOn ?? null,
      ctx.actor.name,
    ],
  );
  if (!row) throw new Error('The file was not saved');
  await audit(ctx, {
    action: 'DOCUMENT_ADDED',
    subject: ['party', input.partyId],
    summary: `${label} added`,
  });
  if (!input.accepted) {
    await openWorkItem(ctx, {
      type: 'DOCUMENT',
      title: `Review ${label}: ${party.name}`,
      detail: 'Open it, then accept it or say what is wrong.',
      subject: ['document', row.id],
      restricted: sensitive,
      // An application cannot be approved before its W-9 is accepted (FIX-49).
      blocksProducer: input.kind === 'W9',
      dueInDays: input.kind === 'W9' ? 2 : 5,
    });
  }
  return row.id;
};

export const findDocument = async (ctx: Ctx, id: string): Promise<StoredDocument> => {
  const [row] = await ctx.tx.query<StoredDocument>(`${DOCUMENT} WHERE d.id = $1`, [id]);
  // Someone else's file is reported as missing, so its existence is not given away.
  if (!row || (!isOperations(ctx) && row.partyId !== ctx.actor.partyId))
    throw notFound('That document');
  return row;
};

/** ONB-17: opens a file and records who opened it, in the same transaction. */
export const openDocument = async (
  ctx: Ctx,
  ports: Ports,
  id: string,
): Promise<{ readonly name: string; readonly mediaType: string; readonly contents: Buffer }> => {
  const found = await findDocument(ctx, id);
  if (!mayOpen(ctx, found)) {
    throw forbidden(
      'This file is restricted. Someone with access to sensitive records can open it.',
    );
  }
  const [file] = await ctx.tx.query<{ sealed: Buffer; media_type: string }>(
    'SELECT sealed, media_type FROM document WHERE id = $1',
    [id],
  );
  if (!file) throw notFound('That document');
  await audit(ctx, {
    action: 'DOCUMENT_VIEWED',
    subject: ['party', found.partyId],
    summary: `Opened ${DOCUMENT_KINDS[found.kind].label}`,
  });
  return {
    name: found.name,
    mediaType: file.media_type,
    contents: ports.files.open(file.sealed),
  };
};

export const reviewDocument = async (
  ctx: Ctx,
  ports: Ports,
  id: string,
  decision: {
    readonly accept: boolean;
    readonly reason?: string | undefined;
    readonly expiresOn?: IsoDate | null | undefined;
  },
): Promise<void> => {
  const found = await findDocument(ctx, id);
  if (!mayOpen(ctx, found)) throw forbidden('This file is restricted.');
  if (found.status !== 'WAITING') throw conflict('This file has already been reviewed.');
  if (!decision.accept && !decision.reason) throw invalid('Say what is wrong with it.');
  await ctx.tx.query(
    `UPDATE document SET status = $2, reason = $3, reviewed_by = $4, reviewed_at = now(),
       expires_on = coalesce($5, expires_on) WHERE id = $1`,
    [
      id,
      decision.accept ? 'ACCEPTED' : 'REJECTED',
      decision.accept ? null : decision.reason,
      ctx.actor.name,
      decision.expiresOn ?? null,
    ],
  );
  const { label } = DOCUMENT_KINDS[found.kind];
  if (found.kind === 'INSURANCE' && decision.accept && decision.expiresOn) {
    // A renewal: the end date a person read from the certificate becomes the cover on file.
    await ctx.tx.query(
      `UPDATE credential_check SET result = 'CLEAR', expires_on = $2, decided_by = $3, updated_at = now()
       WHERE party_id = $1 AND kind = 'INSURANCE' AND limit_amount IS NOT NULL`,
      [found.partyId, decision.expiresOn, ctx.actor.name],
    );
    await closeWorkItem(ctx, 'INSURANCE_REVIEW', found.partyId, 'Certificate accepted');
  }
  await closeWorkItem(ctx, 'DOCUMENT', id, decision.accept ? 'Accepted' : 'Turned down');
  await audit(ctx, {
    action: 'DOCUMENT_REVIEWED',
    subject: ['party', found.partyId],
    summary: `${label} ${decision.accept ? 'accepted' : `turned down: ${decision.reason ?? ''}`}`,
    before: { status: found.status },
    after: { status: decision.accept ? 'ACCEPTED' : 'REJECTED' },
  });
  if (!decision.accept) {
    await sendMessage(ctx, ports, {
      partyId: found.partyId,
      subject: `We need a new ${label}`,
      body: `${decision.reason ?? ''} Please upload it again.`,
    });
  }
};
