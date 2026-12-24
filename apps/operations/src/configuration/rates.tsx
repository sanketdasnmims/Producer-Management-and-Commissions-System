import {
  Money,
  Problem,
  Table,
  plural,
  post,
  readUpload,
  showDate,
  useLevelName,
  useSession,
  type Change,
  type Configuration,
  type Rate,
} from '@pmc/ui';
import { useMutation } from '@tanstack/react-query';
import { useDraft } from './draft.js';
import { useNextMonth } from './shared.js';

const yearsOf = (rate: Rate): string =>
  rate.yearTo >= 99
    ? `Year ${rate.yearFrom} on`
    : rate.yearFrom === rate.yearTo
      ? `Year ${rate.yearFrom}`
      : `Years ${rate.yearFrom} to ${rate.yearTo}`;

/** RAT-6: rates laid out like the spreadsheet they came from, levels down and years across. */
export const RateGrid = ({
  config,
  planCode,
}: {
  readonly config: Configuration;
  readonly planCode: string;
}) => {
  const { edit, set } = useDraft();
  const { today } = useSession();
  const levelName = useLevelName();
  const next = useNextMonth();
  const plan = config.plans.find((item) => item.code === planCode);
  if (!plan) return null;
  if (plan.bands.length > 0) {
    return (
      <Table
        label={`${plan.name} tiers`}
        empty=""
        rows={plan.bands}
        rowKey={(band) => band.upTo ?? 'rest'}
        columns={[
          {
            name: 'Premium in the year',
            show: (band) =>
              band.upTo ? (
                <>
                  Up to <Money value={band.upTo} />
                </>
              ) : (
                'Everything above'
              ),
          },
          { name: 'Rate', number: true, show: (band) => `${band.ratePct}%` },
        ]}
      />
    );
  }
  const current = config.rates.filter(
    (rate) =>
      rate.planCode === planCode &&
      (rate.effectiveTo === null || rate.effectiveTo >= today) &&
      rate.effectiveFrom <= today,
  );
  const coming = config.rates.filter(
    (rate) => rate.planCode === planCode && rate.effectiveFrom > today,
  );
  const columns = [
    ...new Map(current.map((rate) => [`${rate.yearFrom}-${rate.yearTo}`, rate])).values(),
  ].sort((a, b) => a.yearFrom - b.yearFrom);
  const rows = [
    ...new Map(
      current.map((rate) => [`${rate.level}|${rate.state ?? ''}|${rate.productCode ?? ''}`, rate]),
    ).values(),
  ];
  if (current.length === 0 && coming.length === 0) {
    return (
      <p className="note">No rates yet. Add the first one, or a schedule from a spreadsheet.</p>
    );
  }
  // The column appears only once a rate is set for one product, so simple plans stay simple.
  const byProduct = current.some((rate) => rate.productCode !== null);
  const unit = plan.method === 'PEPM' || plan.method === 'FLAT_AMOUNT' ? '$' : '%';
  const pending = (rate: Rate): boolean =>
    set?.changes.some(
      (change) =>
        change.type === 'SET_RATE' &&
        change.planCode === planCode &&
        change.level === rate.level &&
        change.state === rate.state &&
        (change.productCode ?? null) === rate.productCode &&
        Number(change.yearFrom) === rate.yearFrom,
    ) ?? false;
  return (
    <>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Level</th>
              <th scope="col">State</th>
              {byProduct ? <th scope="col">Product</th> : null}
              {columns.map((column) => (
                <th key={column.id} scope="col" className="number">
                  {yearsOf(column)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <th scope="row">{levelName(row.level)}</th>
                <td>{row.state ?? <span className="quiet">All</span>}</td>
                {byProduct ? (
                  <td>
                    {config.products.find((item) => item.code === row.productCode)?.name ?? (
                      <span className="quiet">All</span>
                    )}
                  </td>
                ) : null}
                {columns.map((column) => {
                  const rate = current.find(
                    (item) =>
                      item.level === row.level &&
                      item.state === row.state &&
                      item.productCode === row.productCode &&
                      item.yearFrom === column.yearFrom &&
                      item.yearTo === column.yearTo,
                  );
                  if (!rate) return <td key={column.id} />;
                  const shown =
                    unit === '%' ? `${Number(rate.value)}%` : <Money value={rate.value} />;
                  return (
                    <td key={column.id} className="number">
                      <button
                        type="button"
                        className={`cell-button ${pending(rate) ? 'changed' : ''}`}
                        data-agent={
                          rate.state === null && rate.productCode === null
                            ? `${planCode}:${rate.level}:${rate.yearFrom}`
                            : undefined
                        }
                        aria-label={`Change ${levelName(rate.level)}, ${yearsOf(rate)}, now ${Number(rate.value)}`}
                        onClick={() =>
                          edit({
                            type: 'SET_RATE',
                            planCode,
                            productCode: rate.productCode,
                            state: rate.state,
                            level: rate.level,
                            yearFrom: rate.yearFrom,
                            yearTo: rate.yearTo,
                            value: Number(rate.value),
                            effectiveFrom: next,
                          })
                        }
                      >
                        {shown}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {coming.length > 0 ? (
        <p className="quiet">
          Coming:{' '}
          {coming
            .map(
              (rate) =>
                `${levelName(rate.level)} ${yearsOf(rate).toLowerCase()} becomes ${Number(rate.value)} on ${showDate(rate.effectiveFrom)}`,
            )
            .join('; ')}
          .
        </p>
      ) : null}
    </>
  );
};

/** RAT-8: a schedule from a spreadsheet becomes ordinary changes that are checked one by one. */
export const ScheduleUpload = () => {
  const { add } = useDraft();
  const read = useMutation({
    mutationFn: async (file: File) => {
      const reading = await post<{
        result: { changes: Change[]; rejected: string[] };
        warnings: string[];
      }>('/configuration/read-schedule', await readUpload(file));
      const refused = [...reading.result.rejected];
      let added = 0;
      for (const change of reading.result.changes) {
        try {
          await add(change);
          added += 1;
        } catch (error) {
          refused.push(
            `${String(change.planCode)}, ${String(change.level)}: ${error instanceof Error ? error.message : ''}`,
          );
        }
      }
      return { added, refused, warnings: reading.warnings };
    },
  });
  return (
    <div className="stack">
      <ScheduleField file={(file) => read.mutate(file)} />
      <Problem error={read.error} />
      {read.data ? (
        <div className="note stack tight" role="status">
          <p>{plural(read.data.added, 'rate')} added to your changes.</p>
          {read.data.refused.length > 0 ? (
            <>
              <p>These rows were not used:</p>
              <ul>
                {read.data.refused.map((row) => (
                  <li key={row}>{row}</li>
                ))}
              </ul>
            </>
          ) : null}
          {read.data.warnings.map((warning) => (
            <p key={warning} className="note hold">
              {warning}
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
};
const ScheduleField = ({ file }: { readonly file: (file: File) => void }) => (
  <label className="field">
    Add a rate schedule
    <input
      type="file"
      accept=".csv,.tsv,.txt"
      onChange={(event) => {
        const [chosen] = event.target.files ?? [];
        if (chosen) file(chosen);
      }}
    />
    <small>CSV with the columns plan, level, year and rate. State and from are optional.</small>
  </label>
);
