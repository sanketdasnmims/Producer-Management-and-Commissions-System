import { type IsoDate, dec, formatDate, formatMoney } from '@pmc/domain';
import type { ReadField } from '../ai/read-document.js';
import type { KeptReading } from './document-reading.js';
import { conflict, invalid, notFound } from '../http/errors.js';
import type { Ports } from '../ports/registry.js';
import { retryHeldFor } from './commissions.js';
import { type Ctx, audit } from './context.js';
import { sendMessage } from './messages.js';
import { advanceCase } from './onboarding.js';
import { loadParameters } from './parameters.js';
import { closeWorkItem, openWorkItem } from './work-items.js';

export interface Cover {
  readonly carrier: string;
  readonly limit: number;
  readonly expiresOn: IsoDate;
}

interface Certificate {
  readonly id: string;
  readonly reading: KeptReading | null;
}

const certificateFor = async (ctx: Ctx, partyId: string): Promise<Certificate | undefined> => {
  const [row] = await ctx.tx.query<Certificate>(
    `SELECT id, reading FROM document WHERE party_id = $1 AND kind = 'INSURANCE' AND status = 'WAITING'
     ORDER BY uploaded_at DESC LIMIT 1`,
    [partyId],
  );
  return row;
};

const same = (a: string, b: string): boolean => {
  const plain = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, '');
  return plain(a) === plain(b);
};

/** Why a person must look. Empty only when a certificate was read well and says what was typed. */
export const doubtsAbout = (cover: Cover, certificate: Certificate | undefined): string[] => {
  if (!certificate) return ['No certificate was added.'];
  const { reading } = certificate;
  if (!reading?.read) return ['The certificate could not be read automatically.'];
  const read = (name: string): ReadField =>
    reading.result[name] ?? { value: null, confidence: 0, quote: '' };
  const [carrier, limit, expiresOn] = [read('carrier'), read('limit'), read('expiresOn')];
  const doubts = [...reading.warnings];
  if (carrier.value && !same(carrier.value, cover.carrier))
    doubts.push(`Insurer typed as ${cover.carrier}, but the certificate says ${carrier.value}.`);
  if (limit.value && !dec(limit.value).equals(cover.limit))
    doubts.push(
      `Limit typed as ${formatMoney(String(cover.limit))}, but the certificate says ${formatMoney(limit.value)}.`,
    );
  if (expiresOn.value && expiresOn.value !== cover.expiresOn)
    doubts.push(
      `End date typed as ${formatDate(cover.expiresOn)}, but the certificate says ${formatDate(expiresOn.value)}.`,
    );
  const unread = [
    !carrier.value && 'insurer',
    !limit.value && 'limit',
    !expiresOn.value && 'end date',
  ].filter(Boolean);
  if (unread.length > 0)
    doubts.push(`The certificate was not clear about the ${unread.join(', ')}.`);
  else if (reading.confirm.some((name) => name !== 'carrier'))
    doubts.push('The certificate was read with low confidence.');
  return doubts;
};

/** ONB-6: typed details alone never count as proof. They wait for a person unless a certificate agrees. */
export const recordCover = async (
  ctx: Ctx,
  party: { readonly id: string; readonly name: string },
  cover: Cover,
): Promise<void> => {
  const minimum = (await loadParameters(ctx)).eo_limit_min;
  if (cover.limit < minimum)
    throw invalid(`Cover must be at least $${minimum.toLocaleString('en-US')}.`);
  if (cover.expiresOn <= ctx.today) throw invalid('That certificate has expired.');
  const certificate = await certificateFor(ctx, party.id);
  const doubts = doubtsAbout(cover, certificate);
  const proven = doubts.length === 0;
  await ctx.tx.query(
    `INSERT INTO credential_check (party_id, kind, result, detail, limit_amount, expires_on)
     VALUES ($1, 'INSURANCE', $2, $3, $4, $5)
     ON CONFLICT (tenant_id, party_id, kind) DO UPDATE SET result = EXCLUDED.result, detail = EXCLUDED.detail,
       limit_amount = EXCLUDED.limit_amount, expires_on = EXCLUDED.expires_on, decided_by = NULL, updated_at = now()`,
    [party.id, proven ? 'CLEAR' : 'REVIEW', cover.carrier, cover.limit, cover.expiresOn],
  );
  if (certificate) {
    // One task for one question: the cover is reviewed together with its certificate.
    await closeWorkItem(ctx, 'DOCUMENT', certificate.id, 'Reviewed with the cover');
    if (proven) {
      await ctx.tx.query(
        `UPDATE document SET status = 'ACCEPTED', reviewed_by = 'Read automatically', reviewed_at = now(),
           expires_on = $2 WHERE id = $1`,
        [certificate.id, cover.expiresOn],
      );
    }
  }
  if (!proven) {
    await openWorkItem(ctx, {
      type: 'INSURANCE_REVIEW',
      title: `Check E&O cover: ${party.name}`,
      detail: doubts.join(' '),
      subject: ['party', party.id],
      blocksProducer: true,
      dueInDays: 2,
    });
  }
};

/** A named person accepts the cover, or asks for it again with a reason. */
export const decideCover = async (
  ctx: Ctx,
  ports: Ports,
  partyId: string,
  decision: {
    readonly accept: boolean;
    readonly reason?: string | undefined;
    readonly limit?: number | undefined;
    readonly expiresOn?: IsoDate | undefined;
  },
): Promise<void> => {
  const [check] = await ctx.tx.query<{ limit_amount: string; expires_on: IsoDate }>(
    `SELECT limit_amount::text, expires_on FROM credential_check
     WHERE party_id = $1 AND kind = 'INSURANCE' AND result = 'REVIEW' FOR UPDATE`,
    [partyId],
  );
  if (!check) throw notFound('Cover waiting for a decision');
  const certificate = await certificateFor(ctx, partyId);
  if (!decision.accept && !decision.reason) throw invalid('Say what is wrong, so they can fix it.');
  if (decision.accept && !certificate && !decision.reason)
    throw invalid('There is no certificate. Say how you checked the cover.');
  const limit = decision.limit ?? Number(check.limit_amount);
  const expiresOn = decision.expiresOn ?? check.expires_on;
  if (decision.accept && expiresOn <= ctx.today) throw conflict('That cover has already ended.');
  await ctx.tx.query(
    `UPDATE credential_check SET result = $2, limit_amount = $3, expires_on = $4, decided_by = $5, updated_at = now()
     WHERE party_id = $1 AND kind = 'INSURANCE'`,
    [partyId, decision.accept ? 'CLEAR' : 'PENDING', limit, expiresOn, ctx.actor.name],
  );
  if (certificate) {
    await ctx.tx.query(
      `UPDATE document SET status = $2, reason = $3, reviewed_by = $4, reviewed_at = now(), expires_on = $5 WHERE id = $1`,
      [
        certificate.id,
        decision.accept ? 'ACCEPTED' : 'REJECTED',
        decision.accept ? null : decision.reason,
        ctx.actor.name,
        expiresOn,
      ],
    );
  }
  const outcome = decision.accept ? 'accepted' : 'turned down';
  await closeWorkItem(ctx, 'INSURANCE_REVIEW', partyId, outcome);
  await audit(ctx, {
    action: 'COVER_DECIDED',
    subject: ['party', partyId],
    summary: `E&O cover ${outcome}${certificate ? '' : ' without a certificate'}${decision.reason ? `: ${decision.reason}` : ''}`,
    before: { limit: check.limit_amount, expiresOn: check.expires_on },
    after: { limit, expiresOn },
  });
  if (!decision.accept) {
    await sendMessage(ctx, ports, {
      partyId,
      subject: 'We need your E&O certificate again',
      body: `${decision.reason ?? ''} Please add it again.`,
    });
    return;
  }
  await advanceCase(ctx, ports, partyId);
  await retryHeldFor(ctx, partyId);
};
