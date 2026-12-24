import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib';

const ESCAPES: Readonly<Record<string, string>> = {
  n: '\n',
  r: '\r',
  t: '\t',
  b: '',
  f: '',
};
const unescape = (text: string): string =>
  text.replace(/\\(\d{1,3}|[\s\S])/g, (_, code: string) =>
    /^\d/.test(code) ? String.fromCharCode(parseInt(code, 8)) : (ESCAPES[code] ?? code),
  );
const fromHex = (text: string): string =>
  Buffer.from(text.replace(/\s/g, ''), 'hex').toString('latin1');

const TOKEN =
  /\((?:\\[\s\S]|[^\\()])*\)|<[0-9a-fA-F\s]*>|\[|\]|-?\d*\.?\d+|\/[^\s/<>[\]()]+|[A-Za-z'"*]+/g;

/** Follows where text is drawn, so words on one line stay together and new lines start new lines. */
const wordsIn = (content: string): string => {
  let out = '';
  let numbers: number[] = [];
  let parts: string[] = [];
  let line: number | null = null;
  // A step to the next line counts only if text follows it there.
  let stepped = false;
  const newLine = (): void => {
    if (out !== '' && !out.endsWith('\n')) out += '\n';
  };
  for (const [token] of content.matchAll(TOKEN)) {
    if (stepped && /^[(<[]/.test(token)) {
      newLine();
      stepped = false;
    }
    if (token.startsWith('(')) parts.push(unescape(token.slice(1, -1)));
    else if (token.startsWith('<')) parts.push(fromHex(token.slice(1, -1)));
    else if (/^-?[\d.]/.test(token)) {
      const value = Number(token);
      // A wide gap inside one run of text stands for a space.
      if (parts.length > 0 && value < -180) parts.push(' ');
      numbers.push(value);
    } else if (token === 'Tj' || token === 'TJ') {
      out += parts.join('');
      parts = [];
      numbers = [];
    } else if (token === "'" || token === '"') {
      newLine();
      out += parts.join('');
      parts = [];
      numbers = [];
    } else if (token === 'Td' || token === 'TD') {
      if ((numbers.at(-1) ?? 0) !== 0) newLine();
      else if (out !== '' && !/\s$/.test(out)) out += '  ';
      numbers = [];
    } else if (token === 'Tm') {
      stepped = false;
      const down = numbers.at(-1) ?? 0;
      if (line !== null && Math.abs(down - line) > 2) newLine();
      else if (out !== '' && !/\s$/.test(out)) out += '  ';
      line = down;
      numbers = [];
    } else if (token === 'T*') stepped = true;
    else if (/^[A-Za-z]/.test(token)) numbers = [];
  }
  return out;
};

/**
 * The words in a PDF that was made by a computer. Null for a scan, or when its letters use a private
 * code, because half-read text is worse than none.
 */
export const textInPdf = async (bytes: Buffer): Promise<string | null> => {
  try {
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true });
    const pages = pdf.getPages().slice(0, 30);
    const text = pages
      .map((page) => {
        const contents = page.node.Contents();
        const streams =
          contents instanceof PDFArray
            ? contents.asArray().map((ref) => pdf.context.lookup(ref))
            : [contents];
        return streams
          .map((stream) =>
            stream instanceof PDFRawStream
              ? Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1')
              : '',
          )
          .join('\n');
      })
      .map(wordsIn)
      .join('\n');
    const letters = text.match(/[A-Za-z0-9]/g)?.length ?? 0;
    const odd = text.match(/[^\x20-\x7e\n\r\t\u00a0-\u00ff]/g)?.length ?? 0;
    return letters >= 20 && odd < letters / 10 ? text : null;
  } catch {
    return null;
  }
};
