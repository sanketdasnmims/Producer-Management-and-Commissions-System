import { describe, expect, it } from 'vitest';
import { initialsFit, isSignedAs } from '../src/index.js';

describe('a signature in the legal name', () => {
  it.each([
    ['Sam Rivera', 'Sam Rivera'],
    ['  sam   RIVERA ', 'Sam Rivera'],
    ['Sam Rivera', 'Samuel J. Rivera'],
    ['Samuel James Rivera Jr.', 'Sam Rivera'],
    ['Jose Nunez', 'José Núñez'],
    ['Pat OBrien', "Pat O'Brien"],
    ['Ann Smith-Jones', 'Ann Smith Jones'],
    ['Sam Rivera', 'RIVERA, SAM'],
    ['Sample Producer 0044', 'Sample Producer 0044'],
  ])('takes %s for %s', (signed, legal) => {
    expect(isSignedAs(signed, legal)).toBe(true);
  });
  it.each([
    ['Someone Else', 'Sample Producer 0044'],
    ['Sam', 'Sam Rivera'],
    ['Rivera', 'Sam Rivera'],
    ['Sam Chen', 'Sam Rivera'],
    ['Maya Rivera', 'Sam Rivera'],
    ['S Rivera', 'Sam Rivera'],
    ['Sam Rivera', ''],
  ])('does not take %s for %s', (signed, legal) => {
    expect(isSignedAs(signed, legal)).toBe(false);
  });
});

describe('initials', () => {
  it.each([
    ['SR', 'Sam Rivera'],
    ['s.r.', 'Sam Rivera'],
    ['SJR', 'Sam Rivera'],
    ['SP', 'Sample Producer 0044'],
  ])('%s fits %s', (initials, name) => {
    expect(initialsFit(initials, name)).toBe(true);
  });
  it.each([
    ['XX', 'Sam Rivera'],
    ['S', 'Sam Rivera'],
    ['RS', 'Sam Rivera'],
    ['', 'Sam Rivera'],
  ])('%s does not fit %s', (initials, name) => {
    expect(initialsFit(initials, name)).toBe(false);
  });
});
