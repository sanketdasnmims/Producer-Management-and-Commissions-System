import { type IsoDate, addDays, addMonths, dec } from '@pmc/domain';
import { conflict, forbidden, notFound } from '../http/errors.js';
import { startWorkflows } from './workflows.js';
import type { Ports } from '../ports/registry.js';
import { type Ctx, audit, seesSensitive } from './context.js';
import { sendMessage } from './messages.js';

export interface Contact {
  readonly email: string;
  readonly phone: string;
  readonly addressLine: string;
  readonly city: string;
  readonly homeState: string;
  readonly postalCode: string;
  readonly contactBy: 'EMAIL' | 'TEXT' | 'MAIL';
  /** Empty means mail goes to the address above. */
  readonly mailingAddress?: string | undefined;
}

export interface Bank {
  readonly bankName: string;
  readonly holder: string;
  readonly accountType: 'CHECKING' | 'SAVINGS';
  readonly routing: string;
  readonly account: string;
}

/** POR-11: contact details, kept with the values they replaced. */
export const updateContact = async (ctx: Ctx, partyId: string, next: Contact): Promise<void> => {
  const columns = `email, phone, address_line AS "addressLine", city, home_state AS "homeState",
                   postal_code AS "postalCode", contact_by AS "contactBy", mailing_address AS "mailingAddress"`;
  const [before] = await ctx.tx.query<Contact>(
    `SELECT ${columns} FROM party WHERE id = $1 FOR UPDATE`,
    [partyId],
  );
  if (!before) throw notFound('That producer');
  await ctx.tx.query(
    `UPDATE party SET email = $2, phone = $3, address_line = $4, city = $5, home_state = $6,
       postal_code = $7, contact_by = $8, mailing_address = $9 WHERE id = $1`,
    [
      partyId,
      next.email,
      next.phone,
      next.addressLine,
      next.city,
      next.homeState || null,
      next.postalCode,
      next.contactBy,
      next.mailingAddress ?? before.mailingAddress,
    ],
  );
  const changed = (Object.keys(next) as (keyof Contact)[]).filter(
    (key) => next[key] !== undefined && (before[key] ?? '') !== next[key],
  );
  if (changed.length === 0) return;
  await audit(ctx, {
    action: 'CONTACT_CHANGED',
    subject: ['party', partyId],
    summary: `Contact details changed: ${changed.map((key) => key.replace(/([A-Z])/g, ' $1').toLowerCase()).join(', ')}`,
    before: Object.fromEntries(changed.map((key) => [key, before[key]])),
    after: Object.fromEntries(changed.map((key) => [key, next[key]])),
  });
};

/**
 * PAY-8: a new account starts the hold and tells the old contact. The full numbers go straight to
 * the payment provider. They are never saved, logged or shown here.
 */
export const changeBank = async (
  ctx: Ctx,
  ports: Ports,
  partyId: string,
  bank: Bank,
): Promise<void> => {
  const [party] = await ctx.tx.query<{ last4: string | null; status: string }>(
    'SELECT bank_last4 AS last4, status FROM party WHERE id = $1 FOR UPDATE',
    [partyId],
  );
  if (!party) throw notFound('That producer');
  const { token } = await ports.vault.keep({ routing: bank.routing, account: bank.account });
  const last4 = bank.account.slice(-4);
  await ctx.tx.query(
    'UPDATE payment_method SET ended_at = now() WHERE party_id = $1 AND ended_at IS NULL AND is_main',
    [partyId],
  );
  await ctx.tx.query(
    `INSERT INTO payment_method (party_id, bank_name, holder, account_type, account_last4, token, added_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [partyId, bank.bankName, bank.holder, bank.accountType, last4, token, ctx.actor.name],
  );
  await ctx.tx.query('UPDATE party SET bank_last4 = $2, bank_changed_on = $3 WHERE id = $1', [
    partyId,
    last4,
    ctx.today,
  ]);
  await audit(ctx, {
    action: 'BANK_CHANGED',
    subject: ['party', partyId],
    summary: `Bank account changed to one ending ${last4}`,
    before: { ending: party.last4 },
    after: { ending: last4 },
  });
  await sendMessage(ctx, ports, {
    partyId,
    subject: 'Your bank details were changed',
    body: `Payments will go to the account ending ${last4} after a short hold. If this was not you, call us now.`,
  });
  // Someone still applying is checked as part of the application.
  if (party.status === 'ACTIVE') await startWorkflows(ctx, ports, 'BANK_CHANGED', partyId);
};

/** The carrier's tax adviser decides this. The product only follows it and keeps the history. */
export const setTaxTreatment = async (
  ctx: Ctx,
  partyId: string,
  change: {
    readonly treatment: 'REPORTED' | 'NOT_REPORTED' | 'WITHHELD';
    readonly reason: string;
  },
): Promise<void> => {
  if (ctx.via === 'AGENT') throw forbidden('A person sets how someone is taxed.');
  const [before] = await ctx.tx.query<{ treatment: string }>(
    'SELECT tax_treatment AS treatment FROM party WHERE id = $1 FOR UPDATE',
    [partyId],
  );
  if (!before) throw notFound('That producer');
  await ctx.tx.query('UPDATE party SET tax_treatment = $2 WHERE id = $1', [
    partyId,
    change.treatment,
  ]);
  await audit(ctx, {
    action: 'TAX_TREATMENT',
    subject: ['party', partyId],
    summary: `Tax treatment changed: ${change.reason}`,
    before,
    after: { treatment: change.treatment },
  });
};

/** Stops payment to one producer until someone takes the hold off. Earnings carry forward. */
export const setPayHold = async (
  ctx: Ctx,
  partyId: string,
  reason: string | null,
): Promise<void> => {
  const [before] = await ctx.tx.query<{ reason: string | null }>(
    'SELECT pay_hold_reason AS reason FROM party WHERE id = $1 FOR UPDATE',
    [partyId],
  );
  if (!before) throw notFound('That producer');
  await ctx.tx.query('UPDATE party SET pay_hold_reason = $2 WHERE id = $1', [partyId, reason]);
  await audit(ctx, {
    action: reason ? 'PAY_HELD' : 'PAY_HOLD_ENDED',
    subject: ['party', partyId],
    summary: reason ? `Payments on hold: ${reason}` : 'Payments no longer on hold',
    before,
    after: { reason },
  });
};

export interface EducationStatus {
  readonly state: string;
  readonly needed: number;
  readonly done: number;
  readonly from: IsoDate;
  readonly dueOn: IsoDate;
  readonly short: number;
}

/** TRN-8: hours in the renewal period that ends when the state license does. */
export const educationFor = async (ctx: Ctx, partyId: string): Promise<EducationStatus[]> => {
  const rules = await ctx.tx.query<{ state: string; hours: number; months: number; ends: IsoDate }>(
    `SELECT r.state, r.education_hours AS hours, r.education_months AS months, max(l.expires_on) AS ends
     FROM state_rule r JOIN license l ON l.state = r.state AND l.party_id = $1 AND l.status = 'ACTIVE'
     WHERE r.education_hours > 0 GROUP BY 1, 2, 3 ORDER BY 1`,
    [partyId],
  );
  const statuses: EducationStatus[] = [];
  for (const rule of rules) {
    const from = addMonths(rule.ends, -rule.months);
    const [sum] = await ctx.tx.query<{ hours: string }>(
      `SELECT coalesce(sum(hours), 0)::text AS hours FROM education_credit
       WHERE party_id = $1 AND state = $2 AND completed_on > $3 AND completed_on <= $4`,
      [partyId, rule.state, from, rule.ends],
    );
    const done = Number(sum?.hours ?? 0);
    statuses.push({
      state: rule.state,
      needed: rule.hours,
      done,
      from,
      dueOn: rule.ends,
      short: Math.max(0, dec(rule.hours).minus(done).toNumber()),
    });
  }
  return statuses;
};

export const addEducation = async (
  ctx: Ctx,
  partyId: string,
  credit: {
    readonly state: string;
    readonly course: string;
    readonly provider: string;
    readonly hours: number;
    readonly completedOn: IsoDate;
  },
): Promise<void> => {
  if (credit.completedOn > ctx.today) throw conflict('That date is in the future.');
  await ctx.tx.query(
    `INSERT INTO education_credit (party_id, state, course, provider, hours, completed_on)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [partyId, credit.state, credit.course, credit.provider, credit.hours, credit.completedOn],
  );
  await audit(ctx, {
    action: 'EDUCATION_ADDED',
    subject: ['party', partyId],
    summary: `${credit.hours} hours for ${credit.state}: ${credit.course}`,
  });
};

/** Everyone short of hours with a license that ends within the days given. */
export const educationGaps = async (
  ctx: Ctx,
  days: number,
): Promise<(EducationStatus & { readonly partyId: string; readonly partyName: string })[]> =>
  ctx.tx.query(
    `SELECT * FROM (
       SELECT p.id AS "partyId", p.name AS "partyName", r.state, r.education_hours AS needed,
              (max(l.expires_on) - make_interval(months => r.education_months))::date AS "from",
              max(l.expires_on) AS "dueOn",
              coalesce((SELECT sum(c.hours) FROM education_credit c WHERE c.party_id = p.id AND c.state = r.state
                AND c.completed_on > (max(l.expires_on) - make_interval(months => r.education_months))::date), 0)::float AS done,
              greatest(0, r.education_hours - coalesce((SELECT sum(c.hours) FROM education_credit c
                WHERE c.party_id = p.id AND c.state = r.state AND c.completed_on >
                (max(l.expires_on) - make_interval(months => r.education_months))::date), 0))::float AS short
       FROM party p JOIN license l ON l.party_id = p.id AND l.status = 'ACTIVE'
       JOIN state_rule r ON r.state = l.state AND r.education_hours > 0
       WHERE p.status = 'ACTIVE' AND p.kind = 'PERSON'
       GROUP BY p.id, p.name, r.state, r.education_hours, r.education_months) x
     WHERE x.short > 0 AND x."dueOn" <= $1 ORDER BY x."dueOn", x."partyName"`,
    [addDays(ctx.today, days)],
  );

export interface Colleague {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly seesSensitive: boolean;
}

export const listColleagues = (ctx: Ctx): Promise<Colleague[]> =>
  ctx.tx.query<Colleague>(
    `SELECT id, name, email, sees_sensitive AS "seesSensitive" FROM app_user
     WHERE role = 'OPERATIONS' ORDER BY name`,
  );

/** Only someone who has the right can pass it on, and nobody can change their own. */
export const setSensitiveAccess = async (ctx: Ctx, id: string, allow: boolean): Promise<void> => {
  if (!seesSensitive(ctx)) throw forbidden('Only someone with this access can change it.');
  if (id === ctx.actor.id) throw forbidden('Someone else must change your own access.');
  if (ctx.via === 'AGENT') throw forbidden('The agent never changes who can see what.');
  const [row] = await ctx.tx.query<{ name: string }>(
    "UPDATE app_user SET sees_sensitive = $2 WHERE id = $1 AND role = 'OPERATIONS' RETURNING name",
    [id, allow],
  );
  if (!row) throw notFound('That person');
  await audit(ctx, {
    action: 'ACCESS_CHANGED',
    subject: ['user', id],
    summary: `${row.name} ${allow ? 'can now' : 'can no longer'} see sensitive records`,
    before: { seesSensitive: !allow },
    after: { seesSensitive: allow },
  });
};
