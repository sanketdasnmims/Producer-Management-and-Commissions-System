import { formatMoney } from '@pmc/domain';
import { Money, Table } from './ui.js';

export interface PayEffect {
  readonly note: string;
  readonly people: number;
  readonly perMonth: string;
  readonly biggest: readonly {
    readonly name: string;
    readonly before: string;
    readonly after: string;
    readonly difference: string;
  }[];
  readonly correctsPast: boolean;
}

/** Pay before and after a change, worked out on real past business. */
export const EffectNote = ({ effect }: { readonly effect: PayEffect }) => (
  <div className="note stack tight" role="status">
    <p>
      <strong>{effect.note}</strong>
    </p>
    {effect.people > 0 ? (
      <>
        <p>
          {Number(effect.perMonth) === 0
            ? ''
            : `About ${formatMoney(Math.abs(Number(effect.perMonth)))} ${Number(effect.perMonth) < 0 ? 'less' : 'more'} a month. `}
          Who it changes most:
        </p>
        <Table
          label="Pay before and after"
          empty=""
          rows={effect.biggest}
          rowKey={(row) => row.name}
          columns={[
            { name: 'Who', show: (row) => row.name },
            { name: 'Before', number: true, show: (row) => <Money value={row.before} /> },
            { name: 'After', number: true, show: (row) => <Money value={row.after} /> },
          ]}
        />
      </>
    ) : null}
    {effect.correctsPast ? (
      <p className="note hold">Going live posts corrections to pay already worked out.</p>
    ) : null}
  </div>
);
