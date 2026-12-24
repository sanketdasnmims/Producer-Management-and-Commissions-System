import { csvRecords } from '../csv.js';
import { AppError, invalid } from '../http/errors.js';
import type { Ports } from '../ports/registry.js';
import { type Ctx, audit } from './context.js';
import { type NewPolicy, type SourceEvent, recordEvent, recordPolicy } from './sales.js';
import { loadTerms } from './terms.js';

export interface ImportRow {
  readonly line: number;
  readonly what: string;
  readonly ok: boolean;
  readonly result: string;
}

export interface ImportResult {
  readonly saved: boolean;
  readonly good: number;
  readonly bad: number;
  readonly rows: ImportRow[];
}

const OUTCOMES = {
  POSTED: 'Will be posted',
  ALREADY_RECORDED: 'Already recorded. Nothing changes',
  SUSPENSE: 'No open policy with this number. It will wait in unmatched events',
  DIFFERENT: 'This ID was used before with other contents. It will not be paid',
} as const;

const MOST_ROWS = 2000;

/**
 * TXN-9: every row runs for real, one at a time, and a preview then takes it all back. So a preview
 * says exactly what saving would do, and one bad row never stops the good ones.
 */
export const importCsv = async <T>(
  ctx: Ctx,
  text: string,
  options: {
    readonly save: boolean;
    readonly read: (row: Readonly<Record<string, string>>) => T;
    readonly name: (item: T) => string;
    readonly run: (item: T) => Promise<string>;
  },
): Promise<ImportResult> => {
  const records = csvRecords(text);
  if (records.length === 0) throw invalid('That file has no rows under its headings.');
  if (records.length > MOST_ROWS) throw invalid(`Send at most ${MOST_ROWS} rows at a time.`);
  const rows: ImportRow[] = [];
  await ctx.tx.query('SAVEPOINT whole_file');
  for (const { line, row } of records) {
    await ctx.tx.query('SAVEPOINT one_row');
    try {
      const item = options.read(row);
      rows.push({ line, what: options.name(item), ok: true, result: await options.run(item) });
      await ctx.tx.query('RELEASE SAVEPOINT one_row');
    } catch (error) {
      await ctx.tx.query('ROLLBACK TO SAVEPOINT one_row');
      if (!(error instanceof AppError)) throw error;
      rows.push({
        line,
        what: Object.values(row).slice(0, 2).join(', '),
        ok: false,
        result: error.message,
      });
    }
  }
  if (!options.save) await ctx.tx.query('ROLLBACK TO SAVEPOINT whole_file');
  const good = rows.filter((row) => row.ok).length;
  if (options.save) {
    await audit(ctx, {
      action: 'FILE_IMPORTED',
      subject: ['import', ctx.today],
      summary: `${good} rows saved, ${rows.length - good} refused`,
    });
  }
  return { saved: options.save, good, bad: rows.length - good, rows };
};

export const importEvents = async (
  ctx: Ctx,
  text: string,
  save: boolean,
  read: (row: Readonly<Record<string, string>>) => SourceEvent,
): Promise<ImportResult> => {
  const terms = await loadTerms(ctx);
  return importCsv(ctx, text, {
    save,
    read,
    name: (event) => `${event.sourceEventId}, ${event.policyNumber}`,
    run: async (event) => OUTCOMES[await recordEvent(ctx, event, terms)],
  });
};

export const importPolicies = async (
  ctx: Ctx,
  ports: Ports,
  text: string,
  save: boolean,
  read: (row: Readonly<Record<string, string>>) => Omit<NewPolicy, 'sellers'> & {
    readonly sellerNpn: string;
  },
): Promise<ImportResult> => {
  const terms = await loadTerms(ctx);
  return importCsv(ctx, text, {
    save,
    read,
    name: (policy) => policy.number,
    run: async ({ sellerNpn, ...policy }) => {
      const [seller] = await ctx.tx.query<{ id: string; name: string }>(
        'SELECT id, name FROM party WHERE npn = $1',
        [sellerNpn],
      );
      if (!seller) throw invalid(`No producer has NPN ${sellerNpn}.`);
      await recordPolicy(
        ctx,
        ports,
        { ...policy, sellers: [{ partyId: seller.id, premiumPct: '100' }] },
        terms,
      );
      return `Will be sold by ${seller.name}`;
    },
  });
};
