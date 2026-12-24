import { type Numeric, type TraceStep, dec, formatMoney } from '@pmc/domain';
import { useQuery } from '@tanstack/react-query';
import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { get } from '../api.js';

export const Money = ({ value }: { readonly value: Numeric }) => (
  <span className={dec(value).isNegative() && !dec(value).isZero() ? 'debit' : undefined}>
    {formatMoney(value)}
  </span>
);

type Tone = 'good' | 'wait' | 'bad' | 'plain';
export const Tag = ({ tone, children }: { readonly tone: Tone; readonly children: ReactNode }) => (
  <span className={`tag ${tone}`}>{children}</span>
);

export const Page = ({
  title,
  lead,
  actions,
  children,
}: {
  readonly title: string;
  readonly lead?: ReactNode;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}) => {
  useEffect(() => {
    document.title = title;
  }, [title]);
  return (
    <div className="stack wide">
      <header className="row between">
        <div className="stack tight">
          <h1>{title}</h1>
          {lead ? <p className="quiet">{lead}</p> : null}
        </div>
        {actions ? <div className="row">{actions}</div> : null}
      </header>
      {children}
    </div>
  );
};

export const Section = ({
  title,
  actions,
  children,
}: {
  readonly title: string;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}) => (
  <section className="stack">
    <div className="row between">
      <h2>{title}</h2>
      {actions}
    </div>
    {children}
  </section>
);

export interface Column<T> {
  readonly name: string;
  readonly number?: boolean;
  readonly show: (row: T) => ReactNode;
}

/** Striped like the paper it replaces. The first column names the row for screen readers. */
export const Ledger = <T,>({
  label,
  columns,
  rows,
  rowKey,
  open,
  empty,
  foot,
}: {
  readonly label: string;
  readonly columns: readonly Column<T>[];
  readonly rows: readonly T[];
  readonly rowKey: (row: T) => string;
  readonly open?: (row: T) => void;
  readonly empty: string;
  readonly foot?: ReactNode;
}) =>
  rows.length === 0 ? (
    <p className="note quiet">{empty}</p>
  ) : (
    <div className="ledger-wrap" tabIndex={0} role="region" aria-label={label}>
      <table className="ledger">
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column.name} scope="col" className={column.number ? 'number' : undefined}>
                {column.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={rowKey(row)}
              className={open ? 'can-open' : undefined}
              onClick={open ? () => open(row) : undefined}
            >
              {columns.map((column, index) =>
                index === 0 ? (
                  <th key={column.name} scope="row">
                    {open ? (
                      <button
                        type="button"
                        className="button text"
                        style={{ padding: 0, minHeight: 0, textAlign: 'left' }}
                        onClick={(event) => {
                          event.stopPropagation();
                          open(row);
                        }}
                      >
                        {column.show(row)}
                      </button>
                    ) : (
                      column.show(row)
                    )}
                  </th>
                ) : (
                  <td key={column.name} className={column.number ? 'number' : undefined}>
                    {column.show(row)}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
        {foot ? <tfoot>{foot}</tfoot> : null}
      </table>
    </div>
  );

export const Trace = ({ steps }: { readonly steps: readonly TraceStep[] }) => (
  <ol className="trace" aria-label="How this was worked out">
    {steps.map((step, index) => (
      <li key={`${step.label}-${index}`}>
        <span>{step.label}</span>
        <span className="quiet small">{step.detail}</span>
        <span className="number">{step.value}</span>
      </li>
    ))}
  </ol>
);

export const Field = ({
  label,
  hint,
  children,
}: {
  readonly label: string;
  readonly hint?: string | undefined;
  readonly children: ReactNode;
}) => (
  <label className="field">
    {label}
    {children}
    {hint ? <small>{hint}</small> : null}
  </label>
);

/** A side sheet on the browser's own dialog, so focus and Escape work as people expect. */
export const Drawer = ({
  title,
  close,
  children,
  beside = false,
}: {
  readonly title: string;
  readonly close: () => void;
  readonly children: ReactNode;
  /** Leaves the page usable, so the agent panel stays reachable next to it. */
  readonly beside?: boolean;
}) => {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || dialog.open) return;
    if (beside) dialog.show();
    else dialog.showModal();
    return () => dialog.close();
  }, [beside]);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className={beside ? 'beside' : undefined}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <div className="stack">
        <div className="row between">
          <h2>{title}</h2>
          <button type="button" className="button text" onClick={close}>
            Close
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
};

const ToastContext = createContext<(message: string) => void>(() => undefined);
export const useToast = (): ((message: string) => void) => useContext(ToastContext);

export const ToastProvider = ({ children }: { readonly children: ReactNode }) => {
  const [message, setMessage] = useState('');
  const timer = useRef(0);
  const show = useCallback((text: string) => {
    window.clearTimeout(timer.current);
    setMessage(text);
    timer.current = window.setTimeout(() => setMessage(''), 6000);
  }, []);
  return (
    <ToastContext value={show}>
      {children}
      <div role="status">{message ? <p className="toast">{message}</p> : null}</div>
    </ToastContext>
  );
};

export const Problem = ({ error }: { readonly error: unknown }) =>
  error ? (
    <p className="note debit" role="alert">
      {error instanceof Error ? error.message : 'Something went wrong.'}
    </p>
  ) : null;

/** Loads one address and shows what came back, or says plainly why it did not. */
export const Load = <T,>({
  path,
  children,
}: {
  readonly path: string;
  readonly children: (data: T) => ReactNode;
}) => {
  const { data, error } = useQuery({ queryKey: [path], queryFn: () => get<T>(path) });
  if (error) return <Problem error={error} />;
  if (data === undefined) return <p className="quiet">Loading</p>;
  return <>{children(data)}</>;
};
