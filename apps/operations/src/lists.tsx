import { type Column, FormDrawer, Field, Icon, api, get, post, useToast } from '@pmc/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';

/**
 * A filter kept in the address, so it survives opening a record and coming back, a reload, and
 * being sent to a colleague. The first value is the default and stays out of the address.
 */
export const useFilter = <T extends string>(
  key: string,
  fallback: T,
  allowed?: readonly T[],
): readonly [T, (value: T) => void] => {
  const [params, setParams] = useSearchParams();
  const now = params.get(key) as T | null;
  const value = now !== null && (!allowed || allowed.includes(now)) ? now : fallback;
  const set = (next: T): void =>
    setParams(
      (before) => {
        const after = new URLSearchParams(before);
        if (next === fallback) after.delete(key);
        else after.set(key, next);
        return after;
      },
      { replace: true },
    );
  return [value, set];
};

/** A button with a small panel under it. Escape or a click elsewhere closes it. */
const Popover = ({
  label,
  count = 0,
  children,
}: {
  readonly label: string;
  readonly count?: number;
  readonly children: ReactNode;
}) => {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: Event): void => {
      if (
        event instanceof KeyboardEvent
          ? event.key !== 'Escape'
          : box.current?.contains(event.target as Node)
      )
        return;
      setOpen(false);
      if (event instanceof KeyboardEvent) box.current?.querySelector('button')?.focus();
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
      <button type="button" className="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {label}
        {count > 0 ? <span className="count">{count}</span> : null}
        <Icon name="down" />
      </button>
      {open ? <div className="popover stack tight">{children}</div> : null}
    </div>
  );
};

export interface FilterField<T> {
  readonly key: string;
  readonly label: string;
  /** What this row is filed under. A list when it can be several. */
  readonly of: (row: T) => string | null | readonly string[];
  readonly name?: (value: string) => string;
}

/** UI-05: more filters behind one button, kept in the address like the rest. */
export const useMoreFilters = <T,>(
  rows: readonly T[],
  fields: readonly FilterField<T>[],
): { readonly rows: readonly T[]; readonly button: ReactNode } => {
  const [params, setParams] = useSearchParams();
  const valuesOf = (field: FilterField<T>, row: T): readonly string[] =>
    [field.of(row) ?? []].flat();
  const active = fields.filter((field) => params.has(field.key));
  const set = (changes: Readonly<Record<string, string>>): void =>
    setParams(
      (before) => {
        const after = new URLSearchParams(before);
        for (const [key, value] of Object.entries(changes))
          if (value) after.set(key, value);
          else after.delete(key);
        return after;
      },
      { replace: true },
    );
  return {
    rows: rows.filter((row) =>
      active.every((field) => valuesOf(field, row).includes(params.get(field.key) ?? '')),
    ),
    button: (
      <Popover label="Filter" count={active.length}>
        {fields.map((field) => {
          const name = field.name ?? ((value: string) => value);
          const now = params.get(field.key) ?? '';
          const options = [
            ...new Set([...rows.flatMap((row) => valuesOf(field, row)), ...(now ? [now] : [])]),
          ].sort((a, b) => name(a).localeCompare(name(b)));
          return (
            <Field key={field.key} label={field.label}>
              <select value={now} onChange={(event) => set({ [field.key]: event.target.value })}>
                <option value="">Any</option>
                {options.map((value) => (
                  <option key={value} value={value}>
                    {name(value)}
                  </option>
                ))}
              </select>
            </Field>
          );
        })}
        {active.length > 0 ? (
          <button
            type="button"
            className="button text"
            onClick={() => set(Object.fromEntries(fields.map((field) => [field.key, ''])))}
          >
            Clear filters
          </button>
        ) : null}
      </Popover>
    ),
  };
};

/** UI-05: which columns a list shows, remembered in this browser. The first one always stays. */
export const useColumns = <T,>(
  list: string,
  columns: readonly Column<T>[],
): { readonly columns: readonly Column<T>[]; readonly button: ReactNode } => {
  const key = `pmc-columns-${list}`;
  const [hidden, setHidden] = useState<readonly string[]>(() => {
    try {
      const saved: unknown = JSON.parse(window.localStorage.getItem(key) ?? '[]');
      return Array.isArray(saved) ? saved.map(String) : [];
    } catch {
      return [];
    }
  });
  const toggle = (name: string): void => {
    const next = hidden.includes(name) ? hidden.filter((item) => item !== name) : [...hidden, name];
    setHidden(next);
    try {
      window.localStorage.setItem(key, JSON.stringify(next));
    } catch {
      // Not remembered in a private window. The choice still holds for this visit.
    }
  };
  return {
    columns: columns.filter((column, index) => index === 0 || !hidden.includes(column.name)),
    button: (
      <Popover label="Columns">
        {columns.slice(1).map((column) => (
          <label key={column.name} className="check">
            <input
              type="checkbox"
              checked={!hidden.includes(column.name)}
              onChange={() => toggle(column.name)}
            />
            {column.name}
          </label>
        ))}
      </Popover>
    ),
  };
};

interface View {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly shared: boolean;
  readonly owner: string;
  readonly own: boolean;
}

/** Keeps a list and its filters under a name, for one person or for everyone. */
export const SavedViews = () => {
  const { pathname, search } = useLocation();
  const client = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const { data = [] } = useQuery({ queryKey: ['/views'], queryFn: () => get<View[]>('/views') });
  const remove = useMutation({
    mutationFn: (id: string) => api('DELETE', `/views/${id}`),
    onSuccess: async () => {
      toast('View removed');
      await client.invalidateQueries({ queryKey: ['/views'] });
    },
  });
  const own = data.filter((view) => view.path.split('?')[0] === pathname);
  return (
    <div className="action-menu">
      <button type="button" className="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        Views
        <Icon name="down" />
      </button>
      {open ? (
        <ul>
          {own.map((view) => (
            <li key={view.id} className="row between">
              <Link to={view.path} onClick={() => setOpen(false)}>
                {view.name}
                {view.own ? '' : `, from ${view.owner}`}
              </Link>
              {view.own ? (
                <button
                  type="button"
                  aria-label={`Remove ${view.name}`}
                  style={{ width: 'auto' }}
                  onClick={() => remove.mutate(view.id)}
                >
                  Remove
                </button>
              ) : null}
            </li>
          ))}
          <li>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setSaving(true);
              }}
            >
              Save this view
            </button>
          </li>
        </ul>
      ) : null}
      {saving ? (
        <FormDrawer
          title="Save this view"
          button="Save view"
          close={() => setSaving(false)}
          save={async (form) => {
            await post('/views', {
              name: form.text('name'),
              path: `/production${pathname.replace(/^\/production/, '')}${search}`,
              shared: form.checked('shared'),
            });
            return 'View saved';
          }}
        >
          <p>It keeps the filters you see now.</p>
          <Field label="Name">
            <input name="name" required minLength={2} maxLength={60} />
          </Field>
          <label className="check">
            <input type="checkbox" name="shared" />
            Share it with everyone in Operations
          </label>
        </FormDrawer>
      ) : null}
    </div>
  );
};
