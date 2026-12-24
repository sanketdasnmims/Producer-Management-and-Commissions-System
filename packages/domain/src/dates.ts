/** A calendar date, "YYYY-MM-DD". Insurance dates have no time zone, so neither do these. */
export type IsoDate = string;

export interface Period {
  readonly effectiveFrom: IsoDate;
  readonly effectiveTo: IsoDate | null;
}

const DAY = 86_400_000;
const toTime = (date: IsoDate): number => Date.parse(`${date}T00:00:00Z`);
const fromTime = (time: number): IsoDate => new Date(time).toISOString().slice(0, 10);

export const isIsoDate = (value: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(toTime(value)) &&
  fromTime(toTime(value)) === value;

export const addDays = (date: IsoDate, days: number): IsoDate =>
  fromTime(toTime(date) + days * DAY);

/** The day that comes after this many working days. Holidays are not known here, so they count. */
export const plusWorkingDays = (date: IsoDate, days: number): IsoDate => {
  let result = date;
  for (let left = days; left > 0;) {
    result = addDays(result, 1);
    const weekday = new Date(`${result}T00:00:00Z`).getUTCDay();
    if (weekday !== 0 && weekday !== 6) left -= 1;
  }
  return result;
};

export const daysBetween = (from: IsoDate, to: IsoDate): number =>
  Math.round((toTime(to) - toTime(from)) / DAY);

/** Moves by whole months and stays inside the target month: 31 January + 1 is 28 February. */
export const addMonths = (date: IsoDate, months: number): IsoDate => {
  const source = new Date(toTime(date));
  const target = new Date(Date.UTC(source.getUTCFullYear(), source.getUTCMonth() + months, 1));
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(source.getUTCDate(), lastDay));
  return fromTime(target.getTime());
};

/** Full months completed between two dates. */
export const monthsBetween = (from: IsoDate, to: IsoDate): number => {
  const a = new Date(toTime(from));
  const b = new Date(toTime(to));
  const months = (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + b.getUTCMonth() - a.getUTCMonth();
  return addMonths(from, months) > to ? months - 1 : months;
};

export const isActiveOn = (period: Period, date: IsoDate): boolean =>
  period.effectiveFrom <= date && (period.effectiveTo === null || date <= period.effectiveTo);

export const policyYear = (effective: IsoDate, on: IsoDate): number =>
  Math.max(1, Math.floor(monthsBetween(effective, on) / 12) + 1);

const spoken = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

/** "Dec 31, 2026", for sentences people read. */
export const formatDate = (date: IsoDate): string => spoken.format(new Date(`${date}T00:00:00Z`));
