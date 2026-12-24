/** One place for CSV in and out, so every file is quoted and read the same way. */
export const csvCell = (value: unknown): string => {
  const text = value === null || value === undefined ? '' : String(value);
  // A leading = + - @ would run as a formula when the file is opened in a spreadsheet.
  const safe = /^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
};

export interface CsvColumn {
  readonly key: string;
  readonly label: string;
}

export const toCsv = (
  columns: readonly CsvColumn[],
  rows: readonly Readonly<Record<string, unknown>>[],
): string =>
  [
    columns.map((column) => csvCell(column.label)).join(','),
    ...rows.map((row) => columns.map((column) => csvCell(row[column.key])).join(',')),
  ].join('\r\n');

/** Reads quoted fields, doubled quotes and line breaks inside quotes. */
export const parseCsv = (text: string): string[][] => {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const source = text.replace(/^\uFEFF/, '');
  const endRow = (): void => {
    row.push(cell.trim());
    if (row.some((value) => value !== '')) rows.push(row);
    row = [];
    cell = '';
  };
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (char === '\n') endRow();
    else if (char !== '\r') cell += char;
  }
  endRow();
  return rows;
};

/** Rows as objects, named by the heading row. Headings match whatever their case or spacing. */
export const csvRecords = (text: string): { line: number; row: Record<string, string> }[] => {
  const [head = [], ...body] = parseCsv(text);
  const names = head.map((name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '_'));
  return body.map((cells, index) => ({
    line: index + 2,
    row: Object.fromEntries(names.map((name, column) => [name, cells[column] ?? ''])),
  }));
};
