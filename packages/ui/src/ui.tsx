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
import { Link, NavLink, useLocation } from 'react-router';
import { ApiError, get } from './api.js';
import { showDate } from './format.js';
import { Icon, type IconName } from './icons.js';

export const Money = ({ value }: { readonly value: Numeric }) => (
  <span className={dec(value).isNegative() && !dec(value).isZero() ? 'debit' : undefined}>
    {formatMoney(value)}
  </span>
);

type Tone = 'good' | 'wait' | 'bad' | 'plain';
export const Tag = ({ tone, children }: { readonly tone: Tone; readonly children: ReactNode }) => (
  <span className={`tag ${tone}`}>{children}</span>
);

/** The filters each list had when it was last seen, so going back finds it as it was left. */
const lists = new Map<string, string>();

/** The top of every page: where you are, what it is, and what you can do about it. */
export const Page = ({
  title,
  lead,
  back,
  tags,
  facts,
  tabs,
  actions,
  children,
}: {
  readonly title: string;
  readonly lead?: ReactNode;
  /** The list this record came from. */
  readonly back?: { readonly to: string; readonly label: string };
  readonly tags?: ReactNode;
  /** The few facts that say which record this is. */
  readonly facts?: readonly (readonly [label: string, value: ReactNode])[];
  readonly tabs?: readonly { readonly to: string; readonly label: string }[];
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}) => {
  const { pathname, search } = useLocation();
  useEffect(() => {
    document.title = title;
  }, [title]);
  useEffect(() => {
    if (!back) lists.set(pathname, search);
  }, [back, pathname, search]);
  return (
    <div className="page">
      <header className={tabs ? 'page-head has-tabs' : 'page-head'}>
        <div className="page-title">
          {back ? (
            <Link
              to={`${back.to}${lists.get(back.to) ?? ''}`}
              className="back"
              aria-label={`Back to ${back.label}`}
            >
              <Icon name="back" />
            </Link>
          ) : null}
          <div className="grow">
            <div className="row">
              <h1>{title}</h1>
              {tags}
            </div>
            {facts ? (
              <dl className="page-facts">
                {facts.map(([label, value]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
            {lead ? <p className="quiet">{lead}</p> : null}
          </div>
          {actions ? <div className="row actions">{actions}</div> : null}
        </div>
        {tabs ? (
          <nav className="tabs" aria-label={title}>
            {tabs.map((tab) => (
              <NavLink key={tab.to} to={tab.to}>
                {tab.label}
              </NavLink>
            ))}
          </nav>
        ) : null}
      </header>
      <div className="page-body">{children}</div>
    </div>
  );
};

/** A card with a heading. Tables and lists inside it run to its edges. */
export const Section = ({
  title,
  icon,
  about,
  actions,
  children,
}: {
  readonly title: string;
  readonly icon?: IconName;
  readonly about?: ReactNode;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}) => (
  <section className="card">
    <header>
      <h2>
        {icon ? <Icon name={icon} /> : null}
        {title}
      </h2>
      {about ? <span className="quiet small">{about}</span> : null}
      {actions ? <div className="row actions">{actions}</div> : null}
    </header>
    <div className="card-body">{children}</div>
  </section>
);

/** Labels and values in two columns. An empty value is shown as a dash, never left out in silence. */
export const Details = ({
  rows,
}: {
  readonly rows: readonly (readonly [label: string, value: ReactNode])[];
}) => (
  <dl className="details">
    {rows.map(([label, value]) => (
      <div key={label}>
        <dt>{label}</dt>
        <dd>{value === null || value === undefined || value === '' ? '–' : value}</dd>
      </div>
    ))}
  </dl>
);

/** One figure with what it means underneath. It opens the page behind it. */
export const Figure = ({
  label,
  value,
  note,
  change,
  goodWhenUp = true,
  to,
  children,
}: {
  readonly label: string;
  readonly value: ReactNode;
  readonly note?: ReactNode;
  /** Percent against the period before. Null means there is nothing to compare with. */
  readonly change?: string | null;
  readonly goodWhenUp?: boolean;
  readonly to?: string;
  readonly children?: ReactNode;
}) => {
  const up = Number(change) >= 0;
  const inside = (
    <>
      <span className="figure-label">{label}</span>
      <span className="figure-value">{value}</span>
      <span className="quiet small">
        {change ? (
          <span className={up === goodWhenUp ? 'up' : 'down'}>
            {up ? 'Up' : 'Down'} {Math.abs(Number(change)).toLocaleString('en-US')}%{' '}
          </span>
        ) : null}
        {note}
      </span>
      {children}
    </>
  );
  return to ? (
    <Link className="figure" to={to}>
      {inside}
    </Link>
  ) : (
    <div className="figure">{inside}</div>
  );
};

/** Choices with how many each holds, to narrow a list. */
export const Pills = <T extends string>({
  label,
  options,
  value,
  choose,
}: {
  readonly label: string;
  readonly options: readonly { readonly key: T; readonly label: string; readonly count?: number }[];
  readonly value: T;
  readonly choose: (key: T) => void;
}) => (
  <div className="pills" role="group" aria-label={label}>
    {options.map((option) => (
      <button
        key={option.key}
        type="button"
        aria-pressed={option.key === value}
        onClick={() => choose(option.key)}
      >
        {option.label}
        {option.count === undefined ? null : <span>{option.count}</span>}
      </button>
    ))}
  </div>
);

/** A button that opens a short list of actions. */
export const ActionMenu = ({
  label,
  main = false,
  items,
}: {
  readonly label: string;
  readonly main?: boolean;
  readonly items: readonly { readonly label: string; readonly act: () => void }[];
}) => {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: Event): void => {
      if (
        event instanceof KeyboardEvent
          ? event.key === 'Escape'
          : !box.current?.contains(event.target as Node)
      )
        setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);
  return (
    <div className="action-menu" ref={box}>
      <button
        type="button"
        className={`button ${main ? 'main' : ''}`}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {label}
        <Icon name="down" />
      </button>
      {open ? (
        <ul>
          {items.map((item) => (
            <li key={item.label}>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  item.act();
                }}
              >
                {item.label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
};

/** Stages from left to right, each with the day it was reached. */
export const Stages = ({
  stages,
}: {
  readonly stages: readonly {
    readonly key: string;
    readonly label: string;
    readonly at: string | null;
    readonly state: 'DONE' | 'CURRENT' | 'AHEAD';
  }[];
}) => (
  <ol className="stages" tabIndex={0} aria-label="Stages">
    {stages.map((stage) => (
      <li
        key={stage.key}
        data-state={stage.state}
        aria-current={stage.state === 'CURRENT' ? 'step' : undefined}
      >
        <strong>{stage.label}</strong>
        <span className="quiet small">
          {stage.at ? showDate(stage.at) : stage.state === 'CURRENT' ? 'Now' : 'Not reached'}
        </span>
      </li>
    ))}
  </ol>
);

export const ExportLink = ({
  href,
  children = 'Export',
}: {
  readonly href: string;
  readonly children?: ReactNode;
}) => (
  <a className="button" href={`/api${href}`} download>
    <Icon name="download" />
    {children}
  </a>
);

export interface Column<T> {
  readonly name: string;
  readonly number?: boolean;
  /** A short meaning, for an insurance word in the heading. */
  readonly means?: string | undefined;
  /** For words that need more than one line. */
  readonly tall?: boolean;
  /** Never cut, because it is what a row is known by. Other columns give way. */
  readonly whole?: boolean;
  /** Takes the room the other columns leave, and is cut there. */
  readonly fill?: boolean;
  /** Left out where the table is narrow, because another column or a filter says it too. */
  readonly extra?: boolean;
  readonly show: (row: T) => ReactNode;
}

/** An empty cell shows a dash, so nothing looks forgotten. */
const cell = (value: ReactNode): ReactNode =>
  value === null || value === undefined || value === '' ? <span className="quiet">–</span> : value;
/** A value cut short shows in full when pointed at. */
const showWhole = (event: { readonly currentTarget: HTMLElement }): void => {
  const { currentTarget: target } = event;
  target.title = target.scrollWidth > target.clientWidth ? (target.textContent ?? '') : '';
};

/** The first column names the row for screen readers. */
export const Table = <T,>({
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
  readonly empty: ReactNode;
  readonly foot?: ReactNode;
}) =>
  rows.length === 0 ? (
    <div className="empty">{empty}</div>
  ) : (
    <div className="table-wrap" tabIndex={0} role="region" aria-label={label}>
      {/* On a phone each row becomes a card. The roles keep it a table for screen readers. */}
      <table className={columns.length > 3 ? 'table stacks' : 'table'} role="table">
        <thead role="rowgroup">
          <tr role="row">
            {columns.map((column) => (
              <th
                key={column.name}
                scope="col"
                role="columnheader"
                className={column.number ? 'number' : column.extra ? 'extra' : undefined}
              >
                {column.means ? <Term means={column.means}>{column.name}</Term> : column.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map((row) => (
            <tr
              role="row"
              key={rowKey(row)}
              className={open ? 'can-open' : undefined}
              onClick={open ? () => open(row) : undefined}
            >
              {columns.map((column, index) =>
                index === 0 ? (
                  <th
                    key={column.name}
                    scope="row"
                    role="rowheader"
                    className={column.whole ? 'whole' : column.tall ? 'tall' : undefined}
                    onPointerEnter={showWhole}
                  >
                    {open ? (
                      <button
                        type="button"
                        className="link-button"
                        onClick={(event) => {
                          event.stopPropagation();
                          open(row);
                        }}
                      >
                        {cell(column.show(row))}
                      </button>
                    ) : (
                      cell(column.show(row))
                    )}
                  </th>
                ) : (
                  <td
                    key={column.name}
                    role="cell"
                    data-label={column.name}
                    className={
                      column.number
                        ? 'number'
                        : column.whole
                          ? 'whole'
                          : column.tall
                            ? 'tall'
                            : column.fill
                              ? 'fill'
                              : column.extra
                                ? 'extra'
                                : undefined
                    }
                    onPointerEnter={showWhole}
                  >
                    {cell(column.show(row))}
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

/** What is wrong with each named field, set by a CheckedForm. */
const FieldProblems = createContext<Readonly<Record<string, string>>>({});

type Checked = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

/**
 * Says what is wrong beside each field, in words, and moves to the first one. Nothing typed is lost.
 * A field's own `title` is used as its message, so the rule and its explanation stay together.
 */
export const CheckedForm = ({
  submit,
  children,
}: {
  readonly submit: (form: FormData) => void;
  readonly children: ReactNode;
}) => {
  const [problems, setProblems] = useState<Readonly<Record<string, string>>>({});
  return (
    <FieldProblems value={problems}>
      <form
        className="stack"
        noValidate
        onChange={({ target }) => {
          const name = (target as unknown as Checked).name;
          if (!problems[name]) return;
          const { [name]: _fixed, ...rest } = problems;
          setProblems(rest);
        }}
        onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const wrong = [...form.elements].filter(
            (item): item is Checked => 'validity' in item && !(item as Checked).validity.valid,
          );
          setProblems(
            Object.fromEntries(
              wrong.map((item) => [
                item.name,
                item.validity.valueMissing
                  ? item.type === 'radio'
                    ? item.title
                    : item.type === 'checkbox'
                      ? 'Tick this to go on.'
                      : 'Fill this in.'
                  : item.title || item.validationMessage,
              ]),
            ),
          );
          wrong[0]?.focus();
          if (wrong.length === 0) submit(new FormData(form));
        }}
      >
        {children}
      </form>
    </FieldProblems>
  );
};
export const FieldProblem = ({ name }: { readonly name: string }) => {
  const text = useContext(FieldProblems)[name];
  return text ? (
    <small className="debit" id={`${name}-problem`} role="alert">
      {text}
    </small>
  ) : null;
};

export const Field = ({
  label,
  hint,
  name,
  children,
}: {
  /** In a CheckedForm, the name of the input inside, so its problem shows here. */
  readonly name?: string;
  readonly label: string;
  readonly hint?: string | undefined;
  readonly children: ReactNode;
}) => (
  <label className="field">
    {label}
    {children}
    {name ? <FieldProblem name={name} /> : null}
    {hint ? <small>{hint}</small> : null}
  </label>
);

/** A side sheet on the browser's own dialog, so focus and Escape work as people expect. */
export const Drawer = ({
  title,
  close,
  children,
  beside = false,
  wide = false,
  small = false,
}: {
  readonly title: string;
  readonly close: () => void;
  readonly children: ReactNode;
  /** Leaves the page usable, so the agent panel stays reachable next to it. */
  readonly beside?: boolean;
  /** Centered and broad, for a table or a longer form. */
  readonly wide?: boolean;
  /** Centered and narrow, for one question. */
  readonly small?: boolean;
}) => {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || dialog.open) return;
    const opener = document.activeElement;
    if (beside) dialog.show();
    else dialog.showModal();
    return () => {
      dialog.close();
      // Back to the button that opened it, so someone on a keyboard does not start over.
      if (opener instanceof HTMLElement && opener.isConnected)
        opener.focus({ preventScroll: true });
    };
  }, [beside]);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className={beside ? 'beside' : wide ? 'centered' : small ? 'centered small' : undefined}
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

/** An insurance word with a short meaning. */
export const Term = ({
  children,
  means,
}: {
  readonly children: ReactNode;
  readonly means: string;
}) => (
  <button type="button" className="term">
    {children}
    <span role="tooltip">{means}</span>
  </button>
);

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
  whole = false,
  children,
}: {
  readonly path: string;
  /** The whole page waits for this, so what it says meanwhile is the page. */
  readonly whole?: boolean;
  readonly children: (data: T) => ReactNode;
}) => {
  const { data, error, refetch, isFetching } = useQuery({
    queryKey: [path],
    queryFn: () => get<T>(path),
    // While a filter changes, the list it had stays, so nothing jumps and no search box is redrawn.
    placeholderData: (before, query) =>
      String(query?.queryKey[0]).split('?')[0] === path.split('?')[0] ? before : undefined,
  });
  const place = (content: ReactNode): ReactNode =>
    whole ? <main className="door">{content}</main> : content;
  if (error)
    return place(
      <div className="note debit stack tight" role="alert">
        <p>
          {error instanceof ApiError && error.status >= 500
            ? 'This part did not load. Nothing you saved is lost.'
            : error.message}
        </p>
        <div>
          <button
            type="button"
            className="button"
            disabled={isFetching}
            onClick={() => void refetch()}
          >
            Try again
          </button>
        </div>
      </div>,
    );
  if (data === undefined)
    return place(
      <div className="skeleton" role="status" aria-label="Loading">
        <i />
        <i />
        <i />
      </div>,
    );
  return <>{children(data)}</>;
};
