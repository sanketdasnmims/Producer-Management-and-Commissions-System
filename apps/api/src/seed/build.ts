import { type IsoDate, addDays } from '@pmc/domain';
import type { Tx } from '../db/database.js';
import type { Ctx } from '../modules/context.js';
import { AML_COURSE } from '../ports/sample.js';

/** Repeatable pseudo-random numbers, so every demo and test starts from the same data. */
export const createRandom = (seed: number): (() => number) => {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
};

/** Inserts one row and returns its id. Table and column names are literals in this folder only. */
export const insert = async (
  tx: Tx,
  table: string,
  values: Record<string, unknown>,
): Promise<string> => {
  const columns = Object.keys(values);
  const [row] = await tx.query<{ id: string }>(
    `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})
     RETURNING *`,
    Object.values(values),
  );
  return row?.id ?? '';
};

export const seedCtx = (tx: Tx, userId: string, name: string, today: IsoDate): Ctx => ({
  tx,
  today,
  via: 'SYSTEM',
  actor: { id: userId, name, partyId: null, role: 'OPERATIONS', seesSensitive: true },
});

export interface SeedParty {
  readonly name: string;
  readonly kind?: 'PERSON' | 'BUSINESS';
  readonly npn: string;
  readonly level: string;
  readonly upline?: string;
  readonly channel?: string;
  readonly advanceMonths?: number;
  readonly frequency?: string;
  readonly states: readonly string[];
  readonly authorities: readonly string[];
  /** Approved for annuities without having done the course yet. */
  readonly sellsAnnuities?: boolean;
  readonly courses?: readonly string[];
  readonly licenseEnds?: IsoDate;
}

const LINES_FOR: Record<string, readonly string[]> = {
  LIFE: ['LIFE', 'ANNUITY'],
  HEALTH: ['GROUP'],
  PROPERTY_CASUALTY: ['PC'],
};

/** A producer with a full, valid file: licenses, appointments, checks, training and contract. */
export const addParty = async (
  tx: Tx,
  party: SeedParty,
  dates: { readonly start: IsoDate; readonly end: IsoDate },
  idOf: ReadonlyMap<string, string>,
): Promise<string> => {
  const id = await insert(tx, 'party', {
    kind: party.kind ?? 'PERSON',
    name: party.name,
    npn: party.npn,
    email: `${(party.name.toLowerCase().match(/[a-z]+/g) ?? []).join('.')}@example.com`,
    channel: party.channel ?? 'INDEPENDENT',
    home_state: party.states[0],
    pay_frequency: party.frequency ?? 'MONTHLY',
    bank_last4: party.npn.slice(-4),
  });
  for (const [index, state] of party.states.entries()) {
    for (const authority of party.authorities) {
      await insert(tx, 'license', {
        party_id: id,
        state,
        number: `${state}-${party.npn}-${authority[0]}`,
        line_of_authority: authority,
        status: 'ACTIVE',
        effective_from: dates.start,
        expires_on: index === 0 && party.licenseEnds ? party.licenseEnds : dates.end,
      });
      await insert(tx, 'appointment', {
        party_id: id,
        state,
        line_of_authority: authority,
        status: 'ACTIVE',
        effective_from: dates.start,
        renews_on: addDays(dates.end, -340 + index * 25),
        reference: `SAMPLE-${state}-${party.npn}`,
        note: 'Simulated. Nothing was sent to NIPR.',
      });
    }
  }
  for (const state of party.states) {
    for (const line of party.authorities.flatMap((authority) => LINES_FOR[authority] ?? [])) {
      // Annuities only for those who sell them. Everyone else is licensed, but never asked.
      if (line === 'ANNUITY' && !party.sellsAnnuities && !party.courses) continue;
      await insert(tx, 'selling_authority', {
        party_id: id,
        state,
        product_line: line,
        status: 'APPROVED',
        asked_by: 'Opening records',
        decided_by: 'Opening records',
        decided_at: dates.start,
      });
    }
  }
  // The simulator starts out knowing what is on file, so the first sync changes nothing.
  await tx.query(
    `INSERT INTO simulated_registry (npn, record)
     SELECT $2, jsonb_build_object('name', $3::text, 'regulatoryActions', '[]'::jsonb, 'appointments', '[]'::jsonb,
       'licenses', jsonb_agg(jsonb_build_object('state', state, 'number', number, 'lineOfAuthority', line_of_authority,
         'status', status, 'effectiveFrom', effective_from, 'expiresOn', expires_on)))
     FROM license WHERE party_id = $1`,
    [id, party.npn, party.name],
  );
  await tx.query(
    "UPDATE party SET synced_at = now(), sync_source = 'NIPR simulator' WHERE id = $1",
    [id],
  );
  const courses = [...(party.courses ?? [])];
  if (party.authorities.includes('LIFE')) courses.push(AML_COURSE);
  for (const course of courses) {
    await insert(tx, 'training_record', {
      party_id: id,
      course,
      provider: 'RegEd (sample)',
      completed_on: dates.start,
      verified: true,
    });
  }
  for (const kind of ['BACKGROUND', 'SANCTIONS']) {
    await insert(tx, 'credential_check', {
      party_id: id,
      kind,
      result: 'CLEAR',
      detail: 'No records found.',
      updated_at: dates.start,
    });
  }
  await insert(tx, 'credential_check', {
    party_id: id,
    kind: 'INSURANCE',
    result: 'CLEAR',
    detail: 'Sample Casualty Co.',
    limit_amount: 1_000_000,
    expires_on: dates.end,
  });
  await insert(tx, 'contract', {
    party_id: id,
    level: party.level,
    advance_months: party.advanceMonths ?? 0,
    recovery_pct: 50,
    effective_from: dates.start,
  });
  const upline = party.upline && idOf.get(party.upline);
  if (upline) {
    await insert(tx, 'hierarchy_link', {
      lower_id: id,
      upper_id: upline,
      kind: 'COMPENSATION',
      effective_from: dates.start,
      reason: 'Opening hierarchy',
    });
  }
  return id;
};

export const addRates = async (
  tx: Tx,
  planCode: string,
  from: IsoDate,
  rows: readonly (readonly [
    level: string,
    yearFrom: number,
    yearTo: number,
    value: number,
    state?: string,
  ])[],
): Promise<void> => {
  for (const [level, yearFrom, yearTo, value, state] of rows) {
    await insert(tx, 'commission_rate', {
      plan_code: planCode,
      level,
      year_from: yearFrom,
      year_to: yearTo,
      value,
      state: state ?? null,
      effective_from: from,
    });
  }
};
