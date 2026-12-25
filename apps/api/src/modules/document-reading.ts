import { type IsoDate, formatDate, formatMoney } from '@pmc/domain';
import type { LanguageModel } from '../ai/language-model.js';
import {
  type DocumentReading,
  type Readable,
  type ReadableFile,
  isReadable,
  masked,
  readDocument,
} from '../ai/read-document.js';
import { conflict, forbidden, invalid } from '../http/errors.js';
import type { Ports } from '../ports/registry.js';
import { type Ctx, audit } from './context.js';
import {
  DOCUMENT_KINDS,
  type DocumentKind,
  findDocument,
  mayOpen,
  reviewDocument,
} from './documents.js';
import { advanceCase, addTraining } from './onboarding.js';
import { loadParameters } from './parameters.js';
import { openWorkItem } from './work-items.js';

/** What is kept with a file: what was read, what does not agree with the record, and who checked it. */
export interface KeptReading extends DocumentReading {
  readonly doubts: readonly string[];
  readonly checkedBy: string | null;
}

const NAMES: Readonly<Record<string, string>> = {
  carrier: 'insurer',
  limit: 'limit',
  expiresOn: 'end date',
  name: 'name',
  businessName: 'business name',
  taxClass: 'tax class',
  taxId: 'tax ID',
  address: 'address',
  signedOn: 'date signed',
  holder: 'name on the account',
  bankName: 'bank',
  routing: 'routing number',
  account: 'account number',
  course: 'course',
  provider: 'provider',
  completedOn: 'date completed',
  hours: 'hours',
  npn: 'NPN',
  producer: 'producer',
  level: 'level',
  effectiveFrom: 'start date',
  states: 'states',
  advanceMonths: 'months paid early',
};
/** Papers often leave these out, so their absence is not a doubt. */
const OPTIONAL = new Set([
  'businessName',
  'hours',
  'states',
  'advanceMonths',
  'address',
  'npn',
  'taxClass',
]);

const plain = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, '');
const lastFour = (text: string): string => text.replace(/\D/g, '').slice(-4);

/** Compares a paper with the record. A person decides what each difference means. */
const doubtsAbout = async (
  ctx: Ctx,
  partyId: string,
  reading: DocumentReading,
): Promise<string[]> => {
  const value = (name: string): string | null => reading.result[name]?.value ?? null;
  const [party] = await ctx.tx.query<{
    name: string;
    npn: string | null;
    tax: string | null;
    account: string | null;
    level: string | null;
    levelName: string | null;
  }>(
    `SELECT p.name, p.npn, p.tax_id_last4 AS tax,
       (SELECT account_last4 FROM payment_method m WHERE m.party_id = p.id AND m.ended_at IS NULL ORDER BY m.is_main DESC LIMIT 1) AS account,
       c.level, (SELECT l.name FROM level l WHERE l.code = c.level LIMIT 1) AS "levelName"
     FROM party p LEFT JOIN LATERAL (
       SELECT level FROM contract WHERE party_id = p.id ORDER BY effective_from DESC LIMIT 1) c ON true
     WHERE p.id = $1`,
    [partyId],
  );
  const doubts: string[] = [];
  const nameDiffers = (...names: string[]): void => {
    const written = names.flatMap((name) => value(name) ?? []);
    if (party && written.length > 0 && !written.some((name) => plain(name) === plain(party.name)))
      doubts.push(`It names ${written.join(' and ')}, but the record says ${party.name}.`);
  };
  switch (reading.kind) {
    case 'INSURANCE': {
      const [limit, ends] = [value('limit'), value('expiresOn')];
      const { eo_limit_min: minimum } = await loadParameters(ctx);
      if (limit && Number(limit) < minimum)
        doubts.push(
          `Cover is ${formatMoney(limit)}. At least ${formatMoney(String(minimum))} is needed.`,
        );
      if (ends && ends <= ctx.today) doubts.push(`It ended on ${formatDate(ends)}.`);
      break;
    }
    case 'W9': {
      nameDiffers('name', 'businessName');
      const taxId = value('taxId');
      if (taxId && party?.tax && lastFour(taxId) !== party.tax)
        doubts.push(`The tax ID ends in ${lastFour(taxId)}, but the record ends in ${party.tax}.`);
      break;
    }
    case 'VOIDED_CHECK': {
      nameDiffers('holder');
      const account = value('account');
      if (account && party?.account && lastFour(account) !== party.account)
        doubts.push(
          `The account ends in ${lastFour(account)}, but pay goes to the one ending in ${party.account}.`,
        );
      break;
    }
    case 'TRAINING': {
      const [npn, done] = [value('npn'), value('completedOn')];
      if (npn && party?.npn && npn !== party.npn)
        doubts.push(`It is for NPN ${npn}, not ${party.npn}.`);
      if (done && done > ctx.today) doubts.push('The date completed has not come yet.');
      break;
    }
    case 'SIGNED_CONTRACT': {
      nameDiffers('producer');
      const level = value('level');
      if (
        level &&
        party?.level &&
        ![party.level, party.levelName ?? ''].some((name) => plain(name) === plain(level))
      )
        doubts.push(
          `It says level ${level}, but the terms on file say ${party.levelName ?? party.level}.`,
        );
      break;
    }
  }
  return doubts;
};

const taskFor = (reading: KeptReading): string => {
  if (!reading.read) return 'It could not be read automatically. Open it and check it yourself.';
  const unsure = reading.confirm.filter(
    (name) => !(OPTIONAL.has(name) && reading.result[name]?.value === null),
  );
  return [
    ...reading.warnings,
    ...reading.doubts,
    ...(unsure.length > 0
      ? [`Not sure about: ${unsure.map((name) => NAMES[name] ?? name).join(', ')}.`]
      : []),
    ...(reading.doubts.length + unsure.length === 0
      ? ['Everything was read clearly and agrees with the record. Check it, then accept.']
      : []),
  ].join(' ');
};

/**
 * FIX-36: reads a file that was just added. The model works between two short transactions, so no
 * lock is held while it thinks. If reading fails the file is still there, for a person to read.
 */
export const readAdded = async (
  file: ReadableFile & {
    readonly id: string;
    readonly kind: DocumentKind;
  },
  tools: {
    readonly run: <T>(work: (ctx: Ctx) => Promise<T>) => Promise<T>;
    readonly model: LanguageModel | null;
    readonly today: string;
  },
): Promise<{ readonly full: DocumentReading; readonly kept: KeptReading } | null> => {
  if (!isReadable(file.kind)) return null;
  const { minimumConfidence, partyId } = await tools.run(async (ctx) => ({
    minimumConfidence: (await loadParameters(ctx)).ai_confidence_min,
    partyId: (
      await ctx.tx.query<{ party_id: string }>('SELECT party_id FROM document WHERE id = $1', [
        file.id,
      ])
    )[0]?.party_id,
  }));
  if (!partyId) return null;
  const full = await readDocument(file.kind, file, {
    model: tools.model,
    today: tools.today,
    minimumConfidence,
  }).catch((): Promise<DocumentReading> =>
    // The model is down or its answer did not fit: read by rules, or leave it to a person.
    readDocument(file.kind as Readable, file, {
      model: null,
      today: tools.today,
      minimumConfidence,
    }),
  );
  return tools.run(async (ctx) => {
    const kept: KeptReading = {
      ...masked(full),
      doubts: await doubtsAbout(ctx, partyId, full),
      checkedBy: null,
    };
    await ctx.tx.query('UPDATE document SET reading = $2 WHERE id = $1', [
      file.id,
      JSON.stringify(kept),
    ]);
    await ctx.tx.query(
      `UPDATE work_item SET detail = $2 WHERE type = 'DOCUMENT' AND subject_id = $1 AND status = 'OPEN'`,
      [file.id, taskFor(kept)],
    );
    return { full, kept };
  });
};

const DATES = new Set(['expiresOn', 'signedOn', 'completedOn', 'effectiveFrom']);
const HIDDEN = new Set(['taxId', 'routing', 'account']);

/** Puts what a person typed in the place of what was read. Secret numbers are never typed here. */
const corrected = (
  reading: KeptReading,
  values: Readonly<Record<string, string>>,
  by: string,
): KeptReading => {
  const result = { ...reading.result };
  for (const [name, typed] of Object.entries(values)) {
    const before = result[name];
    if (!before || HIDDEN.has(name)) continue;
    const value = typed.trim() || null;
    if (value !== null && DATES.has(name) && !/^\d{4}-\d{2}-\d{2}$/.test(value))
      throw invalid(`Use a date for the ${NAMES[name] ?? name}.`);
    if (value !== before.value) result[name] = { value, confidence: 1, quote: `Typed by ${by}` };
  }
  return { ...reading, result, confirm: [], checkedBy: by };
};

/** The person who added a file checks what was read, before anyone reviews it. */
export const confirmReading = async (
  ctx: Ctx,
  id: string,
  values: Readonly<Record<string, string>>,
): Promise<void> => {
  const found = await findDocument(ctx, id);
  if (!mayOpen(ctx, found)) throw forbidden('This file is restricted.');
  if (found.status !== 'WAITING') throw conflict('This file has already been reviewed.');
  if (!found.reading) throw conflict('This file was not read.');
  const kept = corrected(found.reading, values, ctx.actor.name);
  const checked = { ...kept, doubts: await doubtsAbout(ctx, found.partyId, kept) };
  const changed = Object.keys(kept.result).filter(
    (name) => kept.result[name]?.value !== found.reading?.result[name]?.value,
  );
  await ctx.tx.query('UPDATE document SET reading = $2 WHERE id = $1', [
    id,
    JSON.stringify(checked),
  ]);
  await openWorkItem(ctx, {
    type: 'DOCUMENT',
    title: `Review ${DOCUMENT_KINDS[found.kind].label}: ${found.partyName}`,
    detail: `${taskFor(checked)}${changed.length > 0 ? ` ${ctx.actor.name} corrected: ${changed.map((name) => NAMES[name] ?? name).join(', ')}.` : ''}`,
    subject: ['document', id],
    restricted: found.sensitive,
    dueInDays: 5,
  });
};

/** Accepts or turns down a file. Accepting puts what a person confirmed to use. */
export const decideDocument = async (
  ctx: Ctx,
  ports: Ports,
  id: string,
  decision: {
    readonly accept: boolean;
    readonly reason?: string | undefined;
    readonly expiresOn?: IsoDate | null | undefined;
    readonly values?: Readonly<Record<string, string>> | undefined;
  },
): Promise<void> => {
  const found = await findDocument(ctx, id);
  const kept =
    found.reading && decision.accept
      ? corrected(found.reading, decision.values ?? {}, ctx.actor.name)
      : null;
  const value = (name: string): string | null => kept?.result[name]?.value ?? null;
  await reviewDocument(ctx, ports, id, {
    ...decision,
    expiresOn: decision.expiresOn ?? (found.kind === 'INSURANCE' ? value('expiresOn') : undefined),
  });
  // The W-9 or certificate can be the last thing an application was waiting for.
  if (decision.accept && (found.kind === 'W9' || found.kind === 'INSURANCE'))
    await advanceCase(ctx, ports, found.partyId);
  if (!kept) return;
  await ctx.tx.query('UPDATE document SET reading = $2 WHERE id = $1', [id, JSON.stringify(kept)]);
  if (found.kind !== 'TRAINING') return;
  const [course, completedOn] = [value('course'), value('completedOn')];
  if (!course || !completedOn)
    throw invalid('Fill in the course and the date completed, so it can count.');
  if (completedOn > ctx.today) throw invalid('The date completed has not come yet.');
  const known = await ctx.tx.query(
    `UPDATE training_record SET verified = true
     WHERE party_id = $1 AND lower(course) = lower($2) AND completed_on = $3 RETURNING id`,
    [found.partyId, course, completedOn],
  );
  if (known.length > 0)
    await audit(ctx, {
      action: 'TRAINING_VERIFIED',
      subject: ['party', found.partyId],
      summary: `${course} verified from the certificate`,
    });
  await addTraining(
    ctx,
    ports,
    found.partyId,
    known.length > 0 ? null : { course, provider: value('provider') ?? '', completedOn },
  );
};
