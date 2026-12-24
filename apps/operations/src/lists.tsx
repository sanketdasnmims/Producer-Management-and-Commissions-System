import { FormDrawer, Field, Icon, api, get, post, useToast } from '@pmc/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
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
