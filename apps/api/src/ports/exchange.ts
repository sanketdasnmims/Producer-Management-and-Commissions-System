/**
 * FIX-30: the place for industry file formats. A format turns a file into the same rows as our CSV,
 * and everything after that (checks, preview, saving) is shared. DTCC, IVANS and AL3 are not written
 * from guesses: each needs its official record layout, which comes with membership.
 */
export interface FileFormat {
  readonly key: string;
  readonly name: string;
  readonly about: string;
  /** What is missing before it can be used. Null means it works. */
  readonly needs: string | null;
  /** Rows by the column names our import page lists. */
  readonly rows?: (text: string, kind: 'events' | 'policies') => Record<string, string>[];
}

/** A made-up layout that proves the way in works. Each line is "TAG|name=value|name=value". */
const tagged = (text: string, kind: 'events' | 'policies'): Record<string, string>[] =>
  text
    .split(/\r?\n/)
    .filter((line) => line.startsWith(kind === 'events' ? 'EVT|' : 'POL|'))
    .map((line) =>
      Object.fromEntries(
        line
          .split('|')
          .slice(1)
          .map((part) => {
            const at = part.indexOf('=');
            return [part.slice(0, at).trim(), part.slice(at + 1).trim()];
          }),
      ),
    );

export const FORMATS: readonly FileFormat[] = [
  { key: 'CSV', name: 'CSV', about: 'A spreadsheet with our column names', needs: null },
  {
    key: 'SAMPLE',
    name: 'Tagged sample',
    about: 'A made-up format that shows how a new one plugs in',
    needs: null,
    rows: tagged,
  },
  {
    key: 'DTCC',
    name: 'DTCC Insurance and Retirement Services',
    about: 'Life and annuity commission and position files',
    needs: 'DTCC membership and its record layouts',
  },
  {
    key: 'IVANS',
    name: 'IVANS',
    about: 'Property and casualty downloads to agencies',
    needs: 'an IVANS account and its documents',
  },
  {
    key: 'AL3',
    name: 'ACORD AL3',
    about: 'Property and casualty policy and commission records',
    needs: 'an ACORD license and the AL3 standard',
  },
];
