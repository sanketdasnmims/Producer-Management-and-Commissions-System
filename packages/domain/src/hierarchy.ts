import { type IsoDate, type Period, isActiveOn } from './dates.js';
import { type Numeric, dec } from './money.js';

export type HierarchyKind =
  'COMPENSATION' | 'REPORTING' | 'CONTRACTING' | 'OWNERSHIP' | 'SERVICING' | 'CREDIT';

export type ProductLine = 'PC' | 'LIFE' | 'ANNUITY' | 'GROUP';

export interface HierarchyLink extends Period {
  readonly id: string;
  readonly lowerId: string;
  readonly upperId: string;
  readonly kind: HierarchyKind;
  /** Null means every product line. A link for one line wins over a general one. */
  readonly productLine: ProductLine | null;
}

const linkFor = (
  links: readonly HierarchyLink[],
  partyId: string,
  kind: HierarchyKind,
  line: ProductLine,
  date: IsoDate,
): HierarchyLink | undefined => {
  const candidates = links.filter(
    (link) => link.lowerId === partyId && link.kind === kind && isActiveOn(link, date),
  );
  return (
    candidates.find((link) => link.productLine === line) ??
    candidates.find((link) => link.productLine === null)
  );
};

/** The parties above one party, nearest first, as they stood on a date (HIE-2). */
export const uplineChain = (
  links: readonly HierarchyLink[],
  partyId: string,
  kind: HierarchyKind,
  line: ProductLine,
  date: IsoDate,
): string[] => {
  const chain: string[] = [];
  const seen = new Set([partyId]);
  let current = linkFor(links, partyId, kind, line, date);
  while (current && !seen.has(current.upperId)) {
    chain.push(current.upperId);
    seen.add(current.upperId);
    current = linkFor(links, current.upperId, kind, line, date);
  }
  return chain;
};

/** Everyone below a party on a date, at any depth. */
export const downline = (
  links: readonly HierarchyLink[],
  partyId: string,
  kind: HierarchyKind,
  date: IsoDate,
): Set<string> => {
  const below = new Set<string>();
  const queue = [partyId];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    for (const link of links) {
      if (
        link.upperId === next &&
        link.kind === kind &&
        isActiveOn(link, date) &&
        !below.has(link.lowerId) &&
        link.lowerId !== partyId
      ) {
        below.add(link.lowerId);
        queue.push(link.lowerId);
      }
    }
  }
  return below;
};

export interface LinkProblem {
  readonly code: 'SELF' | 'LOOP' | 'OVERLAP' | 'RATE_ABOVE_UPLINE' | 'DATES';
  readonly message: string;
}

const overlaps = (a: Period, b: Period): boolean =>
  a.effectiveFrom <= (b.effectiveTo ?? '9999-12-31') &&
  b.effectiveFrom <= (a.effectiveTo ?? '9999-12-31');

/** R-7: every reason a proposed link cannot be saved. An empty list means it can. */
export const findLinkProblems = (
  existing: readonly HierarchyLink[],
  proposed: HierarchyLink,
  rates?: { readonly lower: Numeric; readonly upper: Numeric; readonly exceptionApproved: boolean },
): LinkProblem[] => {
  const problems: LinkProblem[] = [];
  if (proposed.effectiveTo !== null && proposed.effectiveTo < proposed.effectiveFrom) {
    problems.push({ code: 'DATES', message: 'The end date is before the start date.' });
  }
  if (proposed.lowerId === proposed.upperId) {
    problems.push({ code: 'SELF', message: 'A producer cannot report to themselves.' });
    return problems;
  }
  const others = existing.filter((link) => link.id !== proposed.id);
  if (
    downline(others, proposed.lowerId, proposed.kind, proposed.effectiveFrom).has(proposed.upperId)
  ) {
    problems.push({
      code: 'LOOP',
      message: 'The new upline already sits below this producer, which would make a loop.',
    });
  }
  const clash = others.find(
    (link) =>
      link.lowerId === proposed.lowerId &&
      link.kind === proposed.kind &&
      link.productLine === proposed.productLine &&
      overlaps(link, proposed),
  );
  if (clash) {
    problems.push({
      code: 'OVERLAP',
      message: `Another upline already covers these dates from ${clash.effectiveFrom}. End it first.`,
    });
  }
  if (rates && !rates.exceptionApproved && dec(rates.lower).greaterThan(rates.upper)) {
    problems.push({
      code: 'RATE_ABOVE_UPLINE',
      message: `The producer's rate of ${dec(rates.lower).toString()}% is above the upline's ${dec(rates.upper).toString()}%.`,
    });
  }
  return problems;
};
