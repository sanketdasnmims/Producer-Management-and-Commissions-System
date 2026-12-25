import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PSM, type Worker, createWorker } from 'tesseract.js';
import { READ_WIDTH, cleanPicture } from './clean-picture.js';

/**
 * Reads the words in any file people send: a text file, a PDF, a scan or a photo (FIX-36).
 *
 * It runs inside this server. No file leaves it and no account is needed, so a carrier can read
 * documents before, or without, connecting a language model.
 */
export interface FileText {
  readonly text: string;
  /**
   * The same picture read a second time in another order, and null for text that was typed. A value
   * found both times is very likely right. One found once needs a second look.
   */
  readonly again: string | null;
}

const require = createRequire(import.meta.url);
const MOST_PAGES = 10;
const MOST_PIXELS = 40_000_000;
const LONGEST = 4;
const KEEP_READY_MS = 60_000;

let ready: Promise<Worker> | null = null;
let resting: NodeJS.Timeout | undefined;
let line: Promise<unknown> = Promise.resolve();

const startWorker = (): Promise<Worker> =>
  createWorker('eng', 1, {
    langPath: join(
      dirname(require.resolve('@tesseract.js-data/eng/package.json')),
      '4.0.0_best_int',
    ),
    // The letters come with the app, so nothing is downloaded or written.
    cacheMethod: 'none',
    gzip: true,
  });

const words = async (picture: Buffer): Promise<FileText> => {
  clearTimeout(resting);
  ready ??= startWorker();
  try {
    const worker = await ready;
    const read = async (mode: PSM): Promise<string> => {
      await worker.setParameters({ tessedit_pageseg_mode: mode });
      return (await worker.recognize(picture)).data.text;
    };
    // Rows first, so a label and its value stay together. Then every scrap of text by itself.
    return { text: await read(PSM.SINGLE_COLUMN), again: await read(PSM.SPARSE_TEXT) };
  } catch (failure) {
    ready = null;
    throw failure;
  } finally {
    // Reading takes memory, so it is given back when nobody sends files.
    resting = setTimeout(() => void stopReading(), KEEP_READY_MS);
    resting.unref();
  }
};
/** One picture at a time: two at once would only make both slower. */
const inLine = (picture: Buffer): Promise<FileText> => {
  const next = line.then(() => words(picture));
  line = next.catch(() => undefined);
  return next;
};
export const stopReading = async (): Promise<void> => {
  clearTimeout(resting);
  const worker = ready;
  ready = null;
  await (await worker?.catch(() => null))?.terminate();
};

/** Width and height from the first bytes, so a tiny file that unpacks into a huge picture stays shut. */
const sizeOf = (bytes: Buffer): readonly [number, number] | null => {
  if (bytes.length > 24 && bytes.readUInt32BE(0) === 0x89504e47)
    return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xffd8) return null;
  for (let at = 2; at + 9 < bytes.length;) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1] ?? 0;
    // The markers that begin a picture, and none of the tables that share their range.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return [bytes.readUInt16BE(at + 7), bytes.readUInt16BE(at + 5)];
    at += 2 + bytes.readUInt16BE(at + 2);
  }
  return null;
};
const checkSize = (width: number, height: number): void => {
  // A paper is never this long and thin, and reading one would take all the memory.
  if (width < 1 || height > width * LONGEST || width * height > MOST_PIXELS)
    throw new Error('The picture has a size no paper has.');
};

const inPicture = async (bytes: Buffer): Promise<FileText | null> => {
  const size = sizeOf(bytes);
  if (!size) return null;
  checkSize(...size);
  const image = await loadImage(bytes);
  return inLine(cleanPicture(image));
};

const inPdf = async (bytes: Buffer): Promise<FileText | null> => {
  const folder = dirname(require.resolve('pdfjs-dist/package.json'));
  // The library asks for a forward slash at the end, on Windows too.
  const loading = getDocument({
    data: new Uint8Array(bytes),
    standardFontDataUrl: join(folder, 'standard_fonts') + '/',
    cMapUrl: join(folder, 'cmaps') + '/',
    wasmUrl: join(folder, 'wasm') + '/',
    verbosity: 0,
  });
  try {
    const pdf = await loading.promise;
    const pages: FileText[] = [];
    for (let number = 1; number <= Math.min(pdf.numPages, MOST_PAGES); number += 1) {
      const page = await pdf.getPage(number);
      const written = linesOf(
        (await page.getTextContent()).items.flatMap((item) => ('str' in item ? [item] : [])),
      );
      const filled = (await page.getAnnotations()).flatMap((item: { fieldValue?: unknown }) =>
        typeof item.fieldValue === 'string' && item.fieldValue.trim() ? [item.fieldValue] : [],
      );
      // A page without letters is a scan. One with filled boxes is drawn, so each value sits in place.
      if ((written.match(/[A-Za-z0-9]/g)?.length ?? 0) >= 20 && filled.length === 0) {
        pages.push({ text: written, again: null });
        continue;
      }
      const size = page.getViewport({ scale: 1 });
      checkSize(size.width, size.height);
      const viewport = page.getViewport({ scale: Math.min(4, READ_WIDTH / size.width) });
      const canvas = createCanvas(Math.round(viewport.width), Math.round(viewport.height));
      await page.render({
        canvas: canvas as unknown as HTMLCanvasElement,
        viewport,
        background: '#fff',
      }).promise;
      pages.push(await inLine(cleanPicture(canvas)));
    }
    return {
      text: pages.map((page) => page.text).join('\n'),
      again: pages.some((page) => page.again !== null)
        ? pages.map((page) => page.again ?? page.text).join('\n')
        : null,
    };
  } finally {
    await loading.destroy();
  }
};

interface Piece {
  readonly str: string;
  readonly transform: number[];
  readonly width: number;
}
/** Puts words that share a line together, left to right, with wide gaps kept so columns stay apart. */
const linesOf = (pieces: readonly Piece[]): string => {
  const rows: { y: number; pieces: Piece[] }[] = [];
  for (const piece of pieces.filter((item) => item.str.trim() !== '')) {
    const y = piece.transform[5] ?? 0;
    const row = rows.find((item) => Math.abs(item.y - y) <= 3);
    if (row) row.pieces.push(piece);
    else rows.push({ y, pieces: [piece] });
  }
  return rows
    .sort((a, b) => b.y - a.y)
    .map(({ pieces: row }) => {
      let end: number | null = null;
      return row
        .sort((a, b) => (a.transform[4] ?? 0) - (b.transform[4] ?? 0))
        .map((piece) => {
          const x = piece.transform[4] ?? 0;
          const gap = end === null ? '' : x - end > 8 ? '   ' : x - end > 0.5 ? ' ' : '';
          end = x + piece.width;
          return gap + piece.str;
        })
        .join('');
    })
    .join('\n');
};

/** Null when there are no words to be found, so a person reads the file instead. */
export const textInFile = async (mediaType: string, bytes: Buffer): Promise<FileText | null> => {
  try {
    const found = mediaType.startsWith('image/')
      ? await inPicture(bytes)
      : mediaType === 'application/pdf'
        ? await inPdf(bytes)
        : { text: bytes.toString('utf8'), again: null };
    return found && /[A-Za-z0-9]{2}/.test(found.text) ? found : null;
  } catch {
    return null;
  }
};
