import { type IsoDate, addMonths } from '@pmc/domain';
import { conflict, forbidden, invalid, notFound } from '../http/errors.js';
import type { Ports } from '../ports/registry.js';
import { type Ctx, audit, seesSensitive } from './context.js';
import type { Contact } from './people.js';

/** FIX-21: the tax number and birth date. Only four digits are ever readable outside a recorded look. */
export const setIdentity = async (
  ctx: Ctx,
  ports: Ports,
  partyId: string,
  next: { readonly birthDate?: IsoDate | null | undefined; readonly taxId?: string | undefined },
): Promise<void> => {
  if (!seesSensitive(ctx) || ctx.via === 'AGENT')
    throw forbidden('Only someone with access to sensitive records can change this.');
  const [party] = await ctx.tx.query<{ kind: string; last4: string | null }>(
    'SELECT kind, tax_id_last4 AS last4 FROM party WHERE id = $1 FOR UPDATE',
    [partyId],
  );
  if (!party) throw notFound('That producer');
  if (next.birthDate && next.birthDate > addMonths(ctx.today, -18 * 12))
    throw invalid('A producer must be at least 18.');
  const digits = next.taxId?.replace(/\D/g, '');
  if (digits !== undefined && digits.length !== 9)
    throw invalid('A Social Security number or tax ID has 9 digits.');
  await ctx.tx.query(
    `UPDATE party SET birth_date = CASE WHEN $2 THEN $3::date ELSE birth_date END,
       tax_id = coalesce($4, tax_id), tax_id_last4 = coalesce($5, tax_id_last4) WHERE id = $1`,
    [
      partyId,
      next.birthDate !== undefined,
      next.birthDate ?? null,
      digits ? ports.files.seal(Buffer.from(digits)) : null,
      digits?.slice(-4) ?? null,
    ],
  );
  // The history says that it changed, never what it changed to.
  await audit(ctx, {
    action: 'IDENTITY_CHANGED',
    subject: ['party', partyId],
    summary: [
      next.birthDate !== undefined && 'Birth date changed',
      digits &&
        `${party.kind === 'PERSON' ? 'SSN' : 'Tax ID'} changed to one ending ${digits.slice(-4)}`,
    ]
      .filter(Boolean)
      .join('. '),
  });
};

export interface ExtraContact {
  readonly id: string;
  readonly kind: 'EMAIL' | 'PHONE' | 'ADDRESS';
  readonly label: string;
  readonly value: string;
}

export const listContacts = (ctx: Ctx, partyId: string): Promise<ExtraContact[]> =>
  ctx.tx.query<ExtraContact>(
    'SELECT id, kind, label, value FROM party_contact WHERE party_id = $1 ORDER BY kind, added_at',
    [partyId],
  );

export const addContact = async (
  ctx: Ctx,
  partyId: string,
  contact: Omit<ExtraContact, 'id'>,
): Promise<void> => {
  if (contact.kind === 'EMAIL' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.value))
    throw invalid('Enter a full email address.');
  if ((await listContacts(ctx, partyId)).length >= 20)
    throw conflict('There are 20 already. Remove one first.');
  await ctx.tx.query(
    'INSERT INTO party_contact (party_id, kind, label, value, added_by) VALUES ($1, $2, $3, $4, $5)',
    [partyId, contact.kind, contact.label, contact.value, ctx.actor.name],
  );
  await audit(ctx, {
    action: 'CONTACT_ADDED',
    subject: ['party', partyId],
    summary: `${contact.label} ${contact.kind.toLowerCase()} added`,
  });
};

export const removeContact = async (ctx: Ctx, partyId: string, id: string): Promise<void> => {
  const [gone] = await ctx.tx.query<{ label: string; kind: string }>(
    'DELETE FROM party_contact WHERE id = $1 AND party_id = $2 RETURNING label, kind',
    [id, partyId],
  );
  if (!gone) throw notFound('That contact');
  await audit(ctx, {
    action: 'CONTACT_REMOVED',
    subject: ['party', partyId],
    summary: `${gone.label} ${gone.kind.toLowerCase()} removed`,
  });
};

/** FIX-43: passes contact details on to the license registry. A failure waits and is tried again. */
export const tellRegistry = async (
  ctx: Ctx,
  ports: Ports,
  partyId: string,
  contact: Contact,
): Promise<{ readonly sent: boolean }> => {
  const [party] = await ctx.tx.query<{ npn: string | null }>(
    'SELECT npn FROM party WHERE id = $1',
    [partyId],
  );
  if (!party?.npn) throw conflict('There is no NPN, so the registry cannot find them.');
  await ctx.tx.query("DELETE FROM registry_update WHERE party_id = $1 AND status = 'WAITING'", [
    partyId,
  ]);
  await ctx.tx.query(
    `INSERT INTO registry_update (party_id, contact, status, asked_by) VALUES ($1, $2, 'WAITING', $3)`,
    [
      partyId,
      JSON.stringify({
        phone: contact.phone,
        addressLine: contact.addressLine,
        city: contact.city,
        homeState: contact.homeState,
        postalCode: contact.postalCode,
      }),
      ctx.actor.name,
    ],
  );
  return { sent: (await sendRegistryUpdates(ctx, ports, partyId)) > 0 };
};

export const sendRegistryUpdates = async (
  ctx: Ctx,
  ports: Ports,
  partyId: string | null = null,
): Promise<number> => {
  const waiting = await ctx.tx.query<{
    id: string;
    party_id: string;
    npn: string;
    contact: Parameters<Ports['registry']['updateContact']>[1];
  }>(
    `SELECT r.id, r.party_id, p.npn, r.contact FROM registry_update r JOIN party p ON p.id = r.party_id
     WHERE r.status = 'WAITING' AND ($1::uuid IS NULL OR r.party_id = $1) ORDER BY r.asked_at LIMIT 200`,
    [partyId],
  );
  let sent = 0;
  for (const item of waiting) {
    const answer = await ports.registry.updateContact(item.npn, item.contact).catch(() => null);
    if (!answer) continue;
    await ctx.tx.query(
      "UPDATE registry_update SET status = 'SENT', reference = $2, sent_at = now() WHERE id = $1",
      [item.id, answer.reference],
    );
    await audit(ctx, {
      action: 'REGISTRY_TOLD',
      subject: ['party', item.party_id],
      summary: `Contact details sent to ${ports.registry.source}, reference ${answer.reference}`,
    });
    sent += 1;
  }
  return sent;
};
