// Rewrites the tables and diagrams in docs/DATA_MODEL.md from a running database.
// The sentence about each table is written by hand, and a new table without one stops the script.
import { readFile, writeFile } from 'node:fs/promises';
import process from 'node:process';
import { URL } from 'node:url';
import pg from 'pg';

const FILE = new URL('../docs/DATA_MODEL.md', import.meta.url);
const client = new pg.Client({
  connectionString: process.env.DATABASE_URL ?? 'postgres://pmc:pmc@127.0.0.1:5433/pmc',
});
await client.connect();
const { rows: columns } = await client.query(
  `SELECT n.nspname AS schema, c.relname AS name, a.attname AS "column",
          split_part(format_type(a.atttypid, NULL), ' with', 1) AS type,
          EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = c.oid AND i.indisprimary AND a.attnum = ANY(i.indkey)) AS key
   FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
   WHERE c.relkind = 'r' AND n.nspname <> 'public' ORDER BY c.relname, a.attnum`,
);
const { rows: links } = await client.query(
  `SELECT n.nspname AS schema, c.relname AS name, u.nspname AS "otherSchema", o.relname AS other,
          (SELECT string_agg(a.attname, ', ') FROM pg_attribute a WHERE a.attrelid = k.conrelid
             AND a.attnum = ANY(k.conkey) AND a.attname <> 'tenant_id') AS via
   FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
   JOIN pg_class o ON o.oid = k.confrelid JOIN pg_namespace u ON u.oid = o.relnamespace
   WHERE k.contype = 'f' ORDER BY c.relname, k.conname`,
);
const { rows: notes } = await client.query(
  `SELECT c.relname AS name, obj_description(c.oid, 'pg_class') AS note FROM pg_class c
   JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind = 'r' AND obj_description(c.oid, 'pg_class') IS NOT NULL`,
);
// The comment on the table is what this page says when nobody has written more here.
const comments = new Map(notes.map(({ name, note }) => [name, note]));
await client.end();

const TYPES = { 'timestamp with time zone': 'timestamptz', timestamp: 'timestamptz' };
const text = await readFile(FILE, 'utf8');
const missing = [];
const updated = text.replace(
  /(## [^\n]*`(\w+)`\n\n[^\n]*\n\n)(\| Table[\s\S]*?\n)\n(?:```mermaid[\s\S]*?```\n)?/g,
  (whole, head, schema, table) => {
    const own = columns.filter((column) => column.schema === schema);
    const names = [...new Set(own.map((column) => column.name))];
    if (names.length === 0) return whole; // Views have no columns here.
    const about = new Map(
      [...table.matchAll(/^\| `(\w+)`\s*\| (.*?)\s*\|$/gm)].map((found) => [
        found[1],
        found[2] || comments.get(found[1]) || '',
      ]),
    );
    missing.push(...names.filter((name) => !about.get(name) && !comments.has(name)));
    const list = names.map(
      (name) => `| \`${name}\` | ${about.get(name) ?? comments.get(name) ?? ''} |`,
    );
    const boxes = names.map((name) => {
      const fields = own
        .filter((column) => column.name === name && column.column !== 'tenant_id')
        .map(({ type, column, key }) => {
          const short = (TYPES[type] ?? type).replace('[]', '_list').replaceAll(' ', '_');
          return `    ${short} ${column}${key ? ' PK' : ''}`;
        });
      return `  ${name} {\n${fields.join('\n')}\n  }`;
    });
    const lines = links
      .filter((link) => link.schema === schema && link.otherSchema === schema && link.via)
      .map((link) => `  ${link.other} ||--o{ ${link.name} : "${link.via}"`);
    const diagram = ['```mermaid', 'erDiagram', ...boxes, ...lines, '```'].join('\n');
    return `${head}| Table | What it holds |\n| --- | --- |\n${list.join('\n')}\n\n${diagram}\n`;
  },
);
await writeFile(FILE, updated);
if (missing.length > 0) {
  process.exitCode = 1;
  globalThis.console.error(`Describe these tables in docs/DATA_MODEL.md: ${missing.join(', ')}`);
}
