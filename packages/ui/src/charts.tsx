import { formatMoney } from '@pmc/domain';

const monthName = (month: string): string =>
  new Date(`${month}-15T00:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    timeZone: 'UTC',
  });

const short = (value: number): string =>
  value >= 1000 ? `$${Math.round(value / 1000)}k` : `$${Math.round(value)}`;

/** One measure over time, so one color and no legend. Each bar names its exact value. */
export const MonthBars = ({
  label,
  rows,
}: {
  readonly label: string;
  readonly rows: readonly { readonly month: string; readonly amount: string }[];
}) => {
  const [width, height, base] = [640, 200, 172];
  const top = Math.max(1, ...rows.map((row) => Number(row.amount)));
  const slot = width / Math.max(1, rows.length);
  return (
    <svg className="bars" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label}>
      <line x1="0" x2={width} y1={base} y2={base} />
      {rows.map((row, index) => {
        const value = Number(row.amount);
        const tall = (value / top) * (base - 24);
        const wide = Math.min(26, slot - 6);
        const middle = index * slot + slot / 2;
        return (
          <g key={row.month} tabIndex={0}>
            <title>{`${monthName(row.month)} ${row.month.slice(0, 4)}: ${formatMoney(row.amount)}`}</title>
            <rect
              x={index * slot}
              y="0"
              width={slot}
              height={base}
              style={{ fill: 'transparent' }}
            />
            <rect
              x={middle - wide / 2}
              y={base - tall}
              width={wide}
              height={tall}
              rx={Math.min(4, tall)}
            />
            <text x={middle} y={height - 8} textAnchor="middle">
              {monthName(row.month)}
            </text>
            {(value === top && value > 1) || (index === rows.length - 1 && value > 0) ? (
              <text x={middle} y={base - tall - 7} textAnchor="middle">
                {short(value)}
              </text>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
};

/** Amounts side by side, longest first, each with its value written out. */
export const Meters = ({
  rows,
}: {
  readonly rows: readonly {
    readonly label: string;
    readonly value: number;
    readonly text: string;
  }[];
}) => {
  const most = Math.max(1, ...rows.map((row) => row.value));
  return (
    <ul className="stack">
      {rows.map((row) => (
        <li key={row.label} className="stack tight">
          <span className="row between">
            <span>{row.label}</span>
            <strong>{row.text}</strong>
          </span>
          <span
            className="meter"
            aria-hidden
            style={{ width: `${Math.max(1, (row.value / most) * 100)}%` }}
          />
        </li>
      ))}
    </ul>
  );
};
