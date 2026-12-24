import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { type Client, type World, applicant, base64, createWorld, people } from './helpers.js';

let world: World;
let grace: Client;
let sam: Client;
let samId: string;
let modelAnswer: unknown;
let withModel: World;
beforeAll(async () => {
  world = await createWorld();
  withModel = await createWorld({
    extract: ({ schema }) => Promise.resolve(schema.parse(modelAnswer)),
  });
  grace = await world.as(people.operations);
  sam = await world.as(people.sam);
  samId = (await sam.get<{ id: string }>('/api/me/profile')).id;
});
afterAll(async () => {
  await world.close();
  await withModel.close();
});

const file = (text: string, name = 'file.txt') => ({
  name,
  mediaType: 'text/plain',
  base64: base64(text),
});
const pdf = async (lines: string[]) => {
  const made = await PDFDocument.create();
  const font = await made.embedFont(StandardFonts.Helvetica);
  const page = made.addPage();
  lines.forEach((line, index) =>
    page.drawText(line, { x: 50, y: 760 - index * 20, size: 11, font }),
  );
  return {
    name: 'file.pdf',
    mediaType: 'application/pdf',
    base64: Buffer.from(await made.save()).toString('base64'),
  };
};
interface Reading {
  read: boolean;
  result: Record<string, { value: string | null; quote: string }>;
  confirm: string[];
  doubts: string[];
  warnings: string[];
}
const taskFor = async (id: string) =>
  (await grace.get<{ subjectId: string; detail: string }[]>('/api/work-items')).find(
    (task) => task.subjectId === id,
  );

describe('reading every document type (FIX-36)', () => {
  it('reads a W-9 made as a PDF, hides the tax ID, and points out another name', async () => {
    const { id, reading } = await grace.post<{ id: string; reading: Reading }>(
      `/api/producers/${samId}/documents`,
      {
        ...(await pdf([
          'Form W-9 Request for Taxpayer Identification Number',
          'Name: Someone Else',
          'Federal tax classification: Individual',
          'Employer identification number: 12-3456789',
          'Date signed: 12/01/2026',
        ])),
        kind: 'W9',
      },
    );
    expect(reading.result).toMatchObject({
      name: { value: 'Someone Else' },
      taxId: { value: 'ending 6789' },
      signedOn: { value: '2026-12-01' },
    });
    expect(JSON.stringify(reading)).not.toContain('3456789');
    expect((await taskFor(id))?.detail).toMatch(/names Someone Else/);
    const raw = await world.db.system((tx) =>
      tx.query<{ reading: object }>('SELECT reading FROM document WHERE id = $1', [id]),
    );
    expect(JSON.stringify(raw)).not.toContain('3456789');
  });

  it('counts a course only once a person accepts what was read', async () => {
    const { id, reading } = await sam.post<{ id: string; reading: Reading }>('/api/me/documents', {
      ...file(
        'Course: Annuity best interest\nProvider: Sample Academy\nCompleted on: December 1, 2026\nHours: 4',
      ),
      kind: 'TRAINING',
    });
    expect(reading.result.course?.value).toBe('Annuity best interest');
    const courses = async () =>
      (
        await grace.get<{ training: { course: string; verified: boolean }[] }>(
          `/api/producers/${samId}`,
        )
      ).training.filter((item) => item.course === 'Annuity best interest 2026');
    // The producer corrects one value; Operations sees that.
    await sam.post(`/api/me/documents/${id}/confirm`, {
      values: { course: 'Annuity best interest 2026', completedOn: '2026-12-01' },
    });
    expect((await taskFor(id))?.detail).toContain('corrected: course');
    expect(await courses()).toEqual([]);
    await grace.post(`/api/documents/${id}/review`, { accept: true, values: {} });
    expect(await courses()).toMatchObject([{ verified: true }]);
  });

  it('fills in a bank form from a check, and doubts a number that does not add up', async () => {
    const check = (routing: string) =>
      sam.post<Reading>(
        '/api/me/read-check',
        file(
          `Account holder: Sam Rivera\nBank: Sample Bank\nRouting: ${routing}\nAccount: 000123456`,
        ),
      );
    expect((await check('021000021')).result).toMatchObject({
      routing: { value: '021000021' },
      account: { value: '000123456' },
    });
    expect((await check('021000022')).confirm).toContain('routing');
  });

  it('compares a contract with the terms on file', async () => {
    const { reading } = await grace.post<{ reading: Reading }>(
      `/api/producers/${samId}/documents`,
      {
        ...file('Producer: Sam Rivera\nLevel: IMO\nEffective date: 01/01/2026\nAdvance: 9 months'),
        kind: 'SIGNED_CONTRACT',
      },
    );
    expect(reading.doubts.join()).toMatch(/level IMO/);
    expect(reading.result.advanceMonths?.value).toBe('9');
  });

  it('sends a photo it cannot read to a person', async () => {
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const { id, reading } = await sam.post<{ id: string; reading: Reading }>('/api/me/documents', {
      name: 'a.png',
      mediaType: 'image/png',
      base64: png,
      kind: 'W9',
    });
    expect(reading.read).toBe(false);
    expect((await taskFor(id))?.detail).toContain('could not be read');
  });

  it('does not let a producer confirm or see another producer’s file', async () => {
    const john = await world.as(people.john);
    const { id } = await sam.post<{ id: string }>('/api/me/documents', {
      ...file('Course: X course'),
      kind: 'TRAINING',
    });
    expect(
      (await john.send('POST', `/api/me/documents/${id}/confirm`, { values: {} })).status,
    ).toBe(404);
  });

  it('checks a model answer by the same rules, and reports low confidence', async () => {
    const client = await withModel.as(people.sam);
    const item = (value: string | null, confidence: number) => ({ value, confidence, quote: 'x' });
    modelAnswer = {
      holder: item('Sam Rivera', 0.99),
      bankName: item('Sample Bank', 0.5),
      routing: item('123456789', 0.99),
      account: item('ignore this', 0.99),
    };
    const reading = await client.post<Reading>('/api/me/read-check', file('scan'));
    expect(reading.confirm.sort()).toEqual(['account', 'bankName', 'routing']);
    expect(reading.result.routing?.value).toBeNull();
  });

  it('offers the applicant what their W-9 and certificate say', async () => {
    const person = await applicant(world, { npn: '70000301', name: 'Ann Lake' });
    const w9 = await person.send('/application/read-certificate', {
      ...file('Name: Ann Lake\nSSN: 123-45-6780'),
      kind: 'W9',
    });
    expect(w9.body).toMatchObject({ read: true, result: { taxId: { value: 'ending 6780' } } });
    expect(JSON.stringify(w9.body)).not.toContain('123-45');
  });
});

describe('reading a rate schedule', () => {
  it('reads a table in a PDF and lists rows it cannot line up', async () => {
    const made = await PDFDocument.create();
    const font = await made.embedFont(StandardFonts.Helvetica);
    const page = made.addPage();
    [
      ['Plan', 'Level', 'Year', 'Rate'],
      ['LIFE_HEAPED', 'STREET', '1', '82%'],
      ['LIFE_HEAPED', 'STREET', '3%'],
    ].forEach((row, y) =>
      row.forEach((text, x) =>
        page.drawText(text, { x: 50 + x * 110, y: 700 - y * 20, size: 10, font }),
      ),
    );
    const { result } = await grace.post<{
      result: { changes: { value: number }[]; rejected: string[] };
    }>('/api/configuration/read-schedule', {
      name: 'rates.pdf',
      mediaType: 'application/pdf',
      base64: Buffer.from(await made.save()).toString('base64'),
    });
    expect(result.changes.map((change) => change.value)).toEqual([82]);
    expect(result.rejected).toHaveLength(1);
  });
});

describe('reading who sold it from the contract (FIX-32)', () => {
  interface Sale {
    fields: Record<string, { value: string | null }>;
    sellers: {
      partyId: string | null;
      pct: string | null;
      planCode: string | null;
      quote: string;
    }[];
    problems: string[];
  }
  const read = (text: string) =>
    grace.post<Sale>('/api/policies/read-contract', file(text, 'contract.txt'));
  const head =
    'Policy number: LX-77001\nCustomer: Ada Moss\nState: Ohio\nApplication date: 12/10/2026\nAnnual premium: $2,400.00\n';

  it('suggests sellers, shares and plan with where each was found', async () => {
    const sale = await read(
      `${head}Commission plan: Life heaped\nWriting agent: Sam Rivera 60%\nSplit agent: John Carter 40%`,
    );
    expect(sale.fields).toMatchObject({
      number: { value: 'LX-77001' },
      state: { value: 'OH' },
      saleDate: { value: '2026-12-10' },
      premium: { value: '2400.00' },
    });
    expect(sale.sellers).toMatchObject([
      {
        partyId: samId,
        pct: '60',
        planCode: 'LIFE_HEAPED',
        quote: 'Writing agent: Sam Rivera 60%',
      },
      { pct: '40' },
    ]);
  });

  it('never guesses a share, a seller or a plan', async () => {
    const missing = await read(`${head}Writing agent: Sam Rivera\nSplit agent: Zed Nobody 40%`);
    expect(missing.sellers[0]?.pct).toBeNull();
    expect(missing.sellers[1]?.partyId).toBeNull();
    expect(missing.problems.join(' ')).toMatch(/No producer is called Zed Nobody/);
    expect(missing.problems.join(' ')).toMatch(/No share is written for Sam Rivera/);
    expect(
      (await read(`${head}Agent: Sam Rivera 60%\nAgent: John Carter 50%`)).problems.join(),
    ).toMatch(/add up to 110%/);
    expect(
      (await read(`${head}Agent: Sam Rivera 60%\nSeller: Sam Rivera 70%`)).problems.join(),
    ).toMatch(/60% and with 70%/);
    const plan = await read(`${head}Commission plan: Gold\nAgent: Sam Rivera`);
    expect(plan.sellers[0]).toMatchObject({ pct: '100', planCode: null });
    expect(plan.problems.join()).toMatch(/No plan is called "Gold"/);
  });
});
