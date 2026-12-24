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
  money = true,
}: {
  readonly label: string;
  /** False for counts, such as policies. */
  readonly money?: boolean;
  readonly rows: readonly { readonly month: string; readonly amount: string }[];
}) => {
  const [width, height, bottom] = [640, 200, 172];
  // A month can end below zero when more was taken back than earned, so zero moves up to fit it.
  const top = Math.max(1, ...rows.map((row) => Number(row.amount)));
  const low = Math.min(0, ...rows.map((row) => Number(row.amount)));
  const scale = (bottom - 24) / (top - low);
  const base = bottom + low * scale;
  const slot = width / Math.max(1, rows.length);
  return (
    <svg className="bars" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label}>
      <line x1="0" x2={width} y1={base} y2={base} />
      {rows.map((row, index) => {
        const value = Number(row.amount);
        const tall = Math.abs(value) * scale;
        const wide = Math.min(26, slot - 6);
        const middle = index * slot + slot / 2;
        return (
          <g key={row.month} tabIndex={0}>
            <title>{`${monthName(row.month)} ${row.month.slice(0, 4)}: ${money ? formatMoney(row.amount) : Number(row.amount).toLocaleString('en-US')}`}</title>
            <rect
              x={index * slot}
              y="0"
              width={slot}
              height={bottom}
              style={{ fill: 'transparent' }}
            />
            <rect
              x={middle - wide / 2}
              y={value < 0 ? base : base - tall}
              width={wide}
              height={tall}
              rx={Math.min(4, tall)}
            />
            <text x={middle} y={height - 8} textAnchor="middle">
              {monthName(row.month)}
            </text>
            {(value === top && value > 1) || (index === rows.length - 1 && value > 0) ? (
              <text x={middle} y={base - tall - 7} textAnchor="middle">
                {money ? short(value) : value.toLocaleString('en-US')}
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

/** The shape of a year in a small space. The exact values are read out and shown on hover. */
export const Spark = ({
  label,
  rows,
}: {
  readonly label: string;
  readonly rows: readonly { readonly month: string; readonly amount: string }[];
}) => {
  if (rows.length < 2) return null;
  const [width, height] = [240, 56];
  const values = rows.map((row) => Number(row.amount));
  const top = Math.max(1, ...values);
  const x = (index: number): number => (index / (rows.length - 1)) * width;
  const y = (value: number): number => height - 3 - (value / top) * (height - 8);
  const line = values.map((value, index) => `${x(index).toFixed(1)},${y(value).toFixed(1)}`);
  return (
    <svg
      className="spark"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={label}
    >
      <title>
        {rows.map((row) => `${monthName(row.month)}: ${formatMoney(row.amount)}`).join(', ')}
      </title>
      <polygon points={`0,${height} ${line.join(' ')} ${width},${height}`} />
      <polyline points={line.join(' ')} />
    </svg>
  );
};

/** Two periods side by side for each name. Both amounts are written out. */
export const PairBars = ({
  now,
  before,
  rows,
}: {
  readonly now: string;
  readonly before: string;
  readonly rows: readonly {
    readonly key: string;
    readonly label: string;
    readonly now: string;
    readonly before: string;
  }[];
}) => {
  const most = Math.max(1, ...rows.flatMap((row) => [Number(row.now), Number(row.before)]));
  const wide = (value: string): string => `${Math.max(0.5, (Number(value) / most) * 100)}%`;
  return (
    <div className="stack">
      <p className="legend small">
        <span className="key-now">{now}</span>
        <span className="key-before">{before}</span>
      </p>
      <ul className="pair-bars">
        {rows.map((row) => (
          <li key={row.key}>
            <span>{row.label}</span>
            <span>
              <span className="bar now" style={{ width: wide(row.now) }} />
              <span className="small">{formatMoney(row.now)}</span>
            </span>
            <span>
              <span className="bar before" style={{ width: wide(row.before) }} />
              <span className="small quiet">{formatMoney(row.before)}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
};
