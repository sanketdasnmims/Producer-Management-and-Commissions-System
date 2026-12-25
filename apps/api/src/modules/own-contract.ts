import { type IsoDate, formatDate, formatMoney, isActiveOn } from '@pmc/domain';
import type { AUTHORITY } from './clearance.js';
import { LINE_LABELS } from './clearance.js';
import type { Ctx } from './context.js';
import { loadLinks } from './hierarchy.js';
import { levelNames } from './levels.js';
import { loadTerms } from './terms.js';

interface ContractRow {
  readonly level: string;
  readonly advanceMonths: number;
  readonly recoveryPct: string;
  readonly advanceCap: string | null;
  readonly advanceCapMonths: number;
  readonly vesting: readonly { readonly years: number; readonly pct: number }[] | null;
  readonly vestingLostForCause: boolean;
  readonly effectiveFrom: IsoDate;
  readonly effectiveTo: IsoDate | null;
}

/** The terms in sentences, built from the same values the calculator uses. */
const inWords = (row: ContractRow): string[] => [
  row.advanceMonths > 0
    ? `When a policy is issued, up to ${row.advanceMonths} months of commission can be paid early. Some products set their own number.`
    : 'Commission is paid as premium comes in. Nothing is paid early, unless a product says so.',
  ...(row.advanceMonths > 0
    ? [
        row.advanceCap
          ? `At most ${formatMoney(row.advanceCap)} is paid early in any ${row.advanceCapMonths} months.`
          : 'Your contract sets no dollar limit on what is paid early.',
        `If a policy ends before the part paid early is earned, you owe the rest of it. At most ${Number(row.recoveryPct)}% of a payment goes towards it.`,
      ]
    : []),
  row.vesting && row.vesting.length > 0
    ? `If your contract ends, you keep part of your renewals: ${[...row.vesting]
        .sort((a, b) => a.years - b.years)
        .map((step) => `${step.pct}% from year ${step.years}`)
        .join(', ')}.${row.vestingLostForCause ? ' You keep none if it ends for cause.' : ''}`
    : 'Your contract has no vesting schedule. If it ends, renewals follow what is agreed then.',
];

const limitsOf = (rate: {
  readonly ageFrom?: number | null;
  readonly ageTo?: number | null;
  readonly amountFrom?: string | null;
  readonly amountTo?: string | null;
}): string => {
  const span = (from: string, to: string): string =>
    from && to ? `${from} to ${to}` : from ? `${from} and over` : `up to ${to}`;
  const money = (value?: string | null): string => (value ? formatMoney(value) : '');
  return [
    rate.ageFrom || rate.ageTo
      ? `insured aged ${span(String(rate.ageFrom ?? ''), String(rate.ageTo ?? ''))}`
      : '',
    rate.amountFrom || rate.amountTo
      ? `face amount ${span(money(rate.amountFrom), money(rate.amountTo))}`
      : '',
  ]
    .filter(Boolean)
    .join(', ');
};

/** FIX-41: a producer's own terms and rates today, what changes next, and what they signed. */
export const ownContract = async (ctx: Ctx, partyId: string) => {
  const { tx, today } = ctx;
  const names = await levelNames(ctx);
  const contracts = await tx.query<ContractRow>(
    `SELECT level, advance_months AS "advanceMonths", recovery_pct::text AS "recoveryPct",
            advance_cap::text AS "advanceCap", advance_cap_months AS "advanceCapMonths", vesting, vesting_lost_for_cause AS "vestingLostForCause",
            effective_from AS "effectiveFrom", effective_to AS "effectiveTo"
     FROM contract WHERE party_id = $1 ORDER BY effective_from`,
    [partyId],
  );
  const current = contracts.find((row) => isActiveOn(row, today));
  const links = (await loadLinks(ctx)).filter(
    (link) =>
      link.lowerId === partyId &&
      link.kind === 'COMPENSATION' &&
      (link.effectiveTo === null || link.effectiveTo >= today),
  );
  const uppers = new Map(
    (
      await tx.query<{ id: string; name: string }>(
        'SELECT id, name FROM party WHERE id = ANY($1)',
        [links.map((link) => link.upperId)],
      )
    ).map((row) => [row.id, row.name]),
  );
  const assigned = await tx.query<{
    line: keyof typeof LINE_LABELS;
    code: string;
    from: IsoDate;
    to: IsoDate | null;
  }>(
    `SELECT product_line AS line, plan_code AS code, effective_from AS "from", effective_to AS "to"
     FROM plan_assignment WHERE party_id = $1 AND (effective_to IS NULL OR effective_to >= $2)
     ORDER BY product_line, effective_from`,
    [partyId, today],
  );
  const { plans, rates } = await loadTerms(ctx);
  const planOf = (code: string) => plans.find((plan) => plan.code === code);
  const lineName = (line: keyof typeof LINE_LABELS | null): string =>
    line ? LINE_LABELS[line] : 'every line';
  const [signed] = await tx.query<{ id: string; name: string }>(
    `SELECT id, name FROM document WHERE party_id = $1 AND kind = 'SIGNED_CONTRACT' AND status = 'ACCEPTED'
     ORDER BY uploaded_at DESC LIMIT 1`,
    [partyId],
  );
  const places = await tx.query<{ state: string; line: keyof typeof AUTHORITY }>(
    `SELECT state, product_line AS line FROM selling_authority
     WHERE party_id = $1 AND status = 'APPROVED' ORDER BY state, product_line`,
    [partyId],
  );
  const own = rates.filter((row) => row.level === current?.level);
  return {
    since: contracts[0]?.effectiveFrom ?? null,
    level: current ? (names[current.level] ?? current.level) : null,
    words: current ? inWords(current) : [],
    uplines: links
      .filter((link) => link.effectiveFrom <= today)
      .map((link) => ({ name: uppers.get(link.upperId) ?? '', line: lineName(link.productLine) })),
    places: [...new Set(places.map((place) => place.line))].map((line) => ({
      line: LINE_LABELS[line],
      states: places.filter((place) => place.line === line).map((place) => place.state),
    })),
    plans: assigned
      .filter((row) => row.from <= today)
      .map((row) => {
        const plan = planOf(row.code);
        return {
          line: LINE_LABELS[row.line],
          name: plan?.name ?? row.code,
          method: plan?.method ?? 'PERCENT',
          basis: plan?.basis ?? 'COLLECTED',
          bands: plan?.bands ?? [],
          excessRatePct: plan?.excessRatePct ?? null,
          rates: own
            .filter((rate) => rate.planCode === row.code && isActiveOn(rate, today))
            .map(({ productCode, state, yearFrom, yearTo, value, ...rate }) => ({
              /** Set when the rate also depends on the insured's age or the face amount. */
              limits: limitsOf(rate),
              productCode,
              state,
              yearFrom,
              yearTo,
              value,
            })),
        };
      }),
    upcoming: [
      ...contracts
        .filter((row) => row.effectiveFrom > today)
        .map((row) => ({
          on: row.effectiveFrom,
          text: `Your level becomes ${names[row.level] ?? row.level}. ${inWords(row).join(' ')}`,
        })),
      ...links
        .filter((link) => link.effectiveFrom > today)
        .map((link) => ({
          on: link.effectiveFrom,
          text: `Your upline for ${lineName(link.productLine)} becomes ${uppers.get(link.upperId) ?? ''}.`,
        })),
      ...assigned
        .filter((row) => row.from > today)
        .map((row) => ({
          on: row.from,
          text: `Your ${LINE_LABELS[row.line]} plan becomes ${planOf(row.code)?.name ?? row.code}.`,
        })),
      ...own
        .filter(
          (rate) =>
            rate.effectiveFrom > today && assigned.some((row) => row.code === rate.planCode),
        )
        .map((rate) => ({
          on: rate.effectiveFrom,
          text: `${planOf(rate.planCode)?.name ?? rate.planCode}: a new rate starts for policy years ${rate.yearFrom} to ${rate.yearTo}.`,
        })),
    ].sort((a, b) => a.on.localeCompare(b.on)),
    signed: signed
      ? { ...signed, label: `Signed contract, ${formatDate(contracts[0]?.effectiveFrom ?? today)}` }
      : null,
  };
};
