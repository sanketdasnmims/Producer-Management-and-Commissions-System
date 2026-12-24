import { addDays, dec, formatDate, formatMoney, money } from '@pmc/domain';
import { PDFDocument, type PDFFont, StandardFonts, rgb } from 'pdf-lib';
import { toCsv } from '../csv.js';
import { notFound } from '../http/errors.js';
import { type LineDetail, listLines } from './commissions.js';
import { type Ctx, isOperations } from './context.js';
import { loadParameters } from './parameters.js';
import { type PaymentRow, listPayments } from './runs.js';

export interface Statement {
  readonly carrier: string;
  readonly payment: PaymentRow;
  /** One total per kind of line. Together they equal the activity. */
  readonly totals: { readonly kind: string; readonly amount: string }[];
  readonly lines: LineDetail[];
}

const KIND_NAMES: Record<string, string> = {
  COMMISSION: 'Commission',
  OVERRIDE: 'Override',
  ADVANCE: 'Advance paid early',
  RECOVERY: 'Advance repaid',
  CHARGEBACK: 'Chargeback',
  ADJUSTMENT: 'Adjustment',
  BONUS: 'Bonus',
  LOAN: 'Loan paid',
  LOAN_REPAID: 'Loan repaid',
  DRAW: 'Topped up to the guarantee',
  DRAW_REPAID: 'Guarantee earned back',
  TOP_UP: 'Topped up',
};

/** PAY-14: one payment with every line behind it. Producers reach only their own. */
export const getStatement = async (ctx: Ctx, paymentId: string): Promise<Statement> => {
  const [found] = await ctx.tx.query<{ run_id: string; party_id: string }>(
    `SELECT p.run_id, p.party_id FROM payment p JOIN commission_run r ON r.id = p.run_id
     WHERE p.id = $1 AND ($2 OR (r.status = 'PAID' AND p.party_id = $3))`,
    [paymentId, isOperations(ctx), ctx.actor.partyId],
  );
  if (!found) throw notFound('That statement');
  const [payment] = (await listPayments(ctx, { runId: found.run_id })).filter(
    (row) => row.id === paymentId,
  );
  if (!payment) throw notFound('That statement');
  const [tenant] = await ctx.tx.query<{ name: string }>('SELECT name FROM tenant');
  return {
    carrier: tenant?.name ?? '',
    payment: isOperations(ctx) ? payment : { ...payment, unusual: null },
    totals: Object.keys(KIND_NAMES).flatMap((kind) =>
      payment.breakdown[kind] === undefined
        ? []
        : [{ kind, amount: Number(payment.breakdown[kind]).toFixed(2) }],
    ),
    lines: await listLines(ctx, {
      partyId: found.party_id,
      runId: found.run_id,
      limit: 10_000,
      oldestFirst: true,
    }),
  };
};

const fileName = (statement: Statement, extension: string): string =>
  `statement-${statement.payment.periodEnd}-${statement.payment.partyName.replace(/[^A-Za-z0-9]+/g, '-')}.${extension}`;

export const statementCsv = (statement: Statement): { name: string; body: string } => {
  const { payment, lines } = statement;
  const row = (what: string, amount: string): Record<string, unknown> => ({ what, amount });
  return {
    name: fileName(statement, 'csv'),
    body: toCsv(
      [
        { key: 'what', label: 'Item' },
        { key: 'policy', label: 'Policy' },
        { key: 'product', label: 'Product' },
        { key: 'earned', label: 'Earned on' },
        { key: 'amount', label: 'Amount' },
      ],
      [
        row('Opening balance', payment.openingBalance),
        ...lines.map((line) => ({
          what: KIND_NAMES[line.kind] ?? line.kind,
          policy: line.policyNumber,
          product: line.product,
          earned: line.earnedOn,
          amount: line.amount,
        })),
        row('Total activity', payment.activity),
        row('Net pay', payment.paid),
        ...(dec(payment.withheld).isZero()
          ? []
          : [
              row('Tax withheld', payment.withheld),
              row('Sent to your account', money(dec(payment.paid).minus(payment.withheld))),
            ]),
        row('Carried forward', payment.closingBalance),
      ],
    ),
  };
};

const PAGE = { width: 612, height: 792, margin: 48 } as const;

/** The built-in PDF fonts cover Western European letters only. Others become a question mark. */
const printable = (font: PDFFont, text: string): string =>
  [...text]
    .map((char) => {
      try {
        font.encodeText(char);
        return char;
      } catch {
        return '?';
      }
    })
    .join('');

export const statementPdf = async (
  statement: Statement,
): Promise<{ name: string; body: Buffer }> => {
  const { payment, lines, totals, carrier } = statement;
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Commission statement to ${payment.periodEnd}`);
  const plain = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let page = pdf.addPage([PAGE.width, PAGE.height]);
  let y = PAGE.height - PAGE.margin;
  const right = PAGE.width - PAGE.margin;
  const write = (
    text: string,
    x: number,
    options: { size?: number; font?: PDFFont; end?: boolean; soft?: boolean; most?: number } = {},
  ): void => {
    const { size = 9, font = plain } = options;
    let shown = printable(font, text);
    while (options.most && font.widthOfTextAtSize(shown, size) > options.most)
      shown = `${shown.slice(0, -4)}...`;
    page.drawText(shown, {
      x: options.end ? x - font.widthOfTextAtSize(shown, size) : x,
      y,
      size,
      font,
      color: options.soft ? rgb(0.35, 0.4, 0.46) : rgb(0.08, 0.13, 0.18),
    });
  };
  const rule = (): void =>
    page.drawLine({
      start: { x: PAGE.margin, y: y - 5 },
      end: { x: right, y: y - 5 },
      thickness: 0.6,
      color: rgb(0.85, 0.88, 0.91),
    });
  const heading = (): void => {
    write('Item', PAGE.margin, { font: bold });
    write('Policy', 170, { font: bold });
    write('Product', 260, { font: bold });
    write('Earned', 400, { font: bold });
    write('Amount', right, { font: bold, end: true });
    rule();
    y -= 18;
  };
  write(carrier, PAGE.margin, { size: 11, font: bold });
  y -= 26;
  write('Commission statement', PAGE.margin, { size: 18, font: bold });
  y -= 18;
  write(`${payment.partyName}, period to ${formatDate(payment.periodEnd)}`, PAGE.margin, {
    size: 10,
    soft: true,
  });
  y -= 28;
  const summary: [string, string][] = [
    ['Opening balance', payment.openingBalance],
    ...totals.map((item): [string, string] => [KIND_NAMES[item.kind] ?? item.kind, item.amount]),
    ['Total activity', payment.activity],
    ['Net pay', payment.paid],
    ...(dec(payment.withheld).isZero()
      ? []
      : ([
          ['Tax withheld', payment.withheld],
          ['Sent to your account', money(dec(payment.paid).minus(payment.withheld))],
        ] as [string, string][])),
    ['Carried forward', payment.closingBalance],
  ];
  for (const [label, amount] of summary) {
    const strong = label === 'Net pay' || label === 'Total activity';
    write(label, PAGE.margin, { size: 10, font: strong ? bold : plain });
    write(formatMoney(amount), 320, { size: 10, font: strong ? bold : plain, end: true });
    y -= 16;
  }
  if (payment.holdReason) {
    write(`On hold: ${payment.holdReason}`, PAGE.margin, { size: 9, soft: true });
    y -= 16;
  }
  y -= 14;
  heading();
  for (const line of lines) {
    if (y < PAGE.margin + 24) {
      page = pdf.addPage([PAGE.width, PAGE.height]);
      y = PAGE.height - PAGE.margin;
      heading();
    }
    write(KIND_NAMES[line.kind] ?? line.kind, PAGE.margin);
    write(line.policyNumber ?? '', 170, { most: 84 });
    write(line.product ?? '', 260, { most: 132 });
    write(formatDate(line.earnedOn), 400);
    write(formatMoney(line.amount), right, { end: true });
    y -= 14;
  }
  const pages = pdf.getPages();
  for (const [index, sheet] of pages.entries()) {
    sheet.drawText(`Page ${index + 1} of ${pages.length}`, {
      x: PAGE.margin,
      y: 28,
      size: 8,
      font: plain,
      color: rgb(0.35, 0.4, 0.46),
    });
  }
  return { name: fileName(statement, 'pdf'), body: Buffer.from(await pdf.save()) };
};

export interface YearEnd {
  readonly partyId: string;
  readonly name: string;
  readonly npn: string | null;
  readonly payments: number;
  readonly paid: string;
  readonly taxForm: string;
  readonly withheld: string;
  readonly treatment: 'REPORTED' | 'NOT_REPORTED' | 'WITHHELD';
  /** At or over the carrier's own limit, and not set to be left out. */
  readonly report: boolean;
}

/** PAY-16: cash paid in a calendar year. It decides nothing about tax. */
export const yearEndTotals = async (ctx: Ctx, year: number): Promise<YearEnd[]> => {
  const { tax_report_from: from } = await loadParameters(ctx);
  return ctx.tx.query<YearEnd>(
    `SELECT p.id AS "partyId", p.name, p.npn, count(*) FILTER (WHERE y.paid > 0)::int AS payments,
            sum(y.paid)::text AS paid, sum(y.withheld)::text AS withheld, p.tax_treatment AS treatment,
            p.tax_treatment <> 'NOT_REPORTED' AND sum(y.paid) >= $3 AS report,
            coalesce((SELECT CASE d.status WHEN 'ACCEPTED' THEN 'On file' ELSE 'Waiting for review' END FROM document d
              WHERE d.party_id = p.id AND d.kind = 'W9' AND d.status IN ('ACCEPTED', 'WAITING')
              ORDER BY d.status, d.uploaded_at DESC LIMIT 1), 'Missing') AS "taxForm"
     FROM payment y JOIN commission_run r ON r.id = y.run_id JOIN party p ON p.id = y.party_id
     WHERE r.status = 'PAID' AND r.paid_on BETWEEN $1 AND $2
     GROUP BY p.id, p.name, p.npn HAVING sum(y.paid) > 0 ORDER BY sum(y.paid) DESC`,
    [`${year}-01-01`, addDays(`${year + 1}-01-01`, -1), from],
  );
};

/** For the tax adviser. The product reports cash and leaves every answer to them. */
export const TAX_QUESTIONS: readonly string[] = [
  'Is an advance reported when it is paid, or as it is earned?',
  'How are chargebacks and repayments from an earlier year treated?',
  'Is a written-off advance income to the producer, and in which year?',
  'Who receives the form when commission is paid to an agency for a producer?',
  'Does backup withholding apply to payees with no W-9 on file?',
  'Are bonuses and overrides reported in the same box as commission?',
];
