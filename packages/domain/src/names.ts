/** Letters and digits only, without accents, titles and endings, so "Dr. José O'Neil Jr." is jose oneil. */
const LEFT_OUT = new Set(['mr', 'mrs', 'ms', 'dr', 'jr', 'sr', 'ii', 'iii', 'iv']);
const wordsOf = (name: string): string[] => {
  // "Rivera, Sam" is the same person as "Sam Rivera".
  const [last, first] = name.split(',');
  const ordered =
    first && !LEFT_OUT.has(first.trim().toLowerCase().replace('.', ''))
      ? `${first} ${last ?? ''}`
      : name;
  return (
    ordered
      .normalize('NFD')
      .replace(/[\p{M}'’.]/gu, '')
      .toLowerCase()
      .match(/[\p{L}\d]+/gu) ?? []
  ).filter((word) => !LEFT_OUT.has(word));
};

/** The short form must be at least three letters, so "Jo" is not taken for "Jonathan". */
const sameFirstName = (a: string, b: string): boolean =>
  a === b || (Math.min(a.length, b.length) >= 3 && (a.startsWith(b) || b.startsWith(a)));

/**
 * FIX-48: whether a signature is in the legal name. Case, accents, middle names, titles and a short
 * first name such as Sam for Samuel are not a difference. Another first or last name is.
 */
export const isSignedAs = (signed: string, legal: string): boolean => {
  const [mine, theirs] = [wordsOf(signed), wordsOf(legal)];
  const [first, last] = [theirs[0], theirs.at(-1)];
  if (!first || !last || !mine[0]) return false;
  if (theirs.length === 1) return mine.length === 1 && mine[0] === first;
  return mine.length > 1 && sameFirstName(mine[0], first) && mine.at(-1) === last;
};

/** The first and last letter must fit the name. A middle letter may be there or not. */
export const initialsFit = (initials: string, name: string): boolean => {
  const letters = initials
    .normalize('NFD')
    .toLowerCase()
    .replace(/[^\p{L}]/gu, '');
  const words = wordsOf(name).filter((word) => /^\p{L}/u.test(word));
  const [first, last] = [words[0]?.[0], words.at(-1)?.[0]];
  if (!first || !last || !letters) return false;
  if (words.length === 1) return letters === first;
  return letters.length > 1 && letters.startsWith(first) && letters.endsWith(last);
};
