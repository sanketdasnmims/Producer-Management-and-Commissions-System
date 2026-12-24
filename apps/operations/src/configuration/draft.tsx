import {
  Problem,
  api,
  get,
  plural,
  post,
  useSession,
  useToast,
  type Change,
  type ChangeSet,
} from '@pmc/ui';
import { formatMoney } from '@pmc/domain';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, createContext, useCallback, useContext, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { ChangeForm } from './change-form.js';

interface Draft {
  /** The person's open change set, if there is one. */
  readonly set: ChangeSet | null;
  readonly edit: (change: Change) => void;
  readonly add: (change: Change) => Promise<void>;
  /** Adds many at once and returns the ones that were refused, each with its reason. */
  readonly addMany: (changes: readonly Change[]) => Promise<string[]>;
  /** The agent starts a set of its own, so its work is never mixed with yours. */
  readonly start: (title: string, prompt?: string) => Promise<string>;
}

const DraftContext = createContext<Draft | null>(null);
export const useDraft = (): Draft => {
  const draft = useContext(DraftContext);
  if (!draft) throw new Error('No change set is available here.');
  return draft;
};

export const DraftProvider = ({ children }: { readonly children: ReactNode }) => {
  const client = useQueryClient();
  const { name } = useSession();
  const toast = useToast();
  const [editing, setEditing] = useState<Change | null>(null);
  const { data } = useQuery({
    queryKey: ['/change-sets'],
    queryFn: () => get<ChangeSet[]>('/change-sets'),
  });
  const set =
    data?.find(
      (item) => (item.status === 'DRAFT' || item.status === 'TESTED') && item.createdBy === name,
    ) ?? null;

  const start = useCallback(
    async (title: string, prompt?: string) => {
      const { id } = await post<{ id: string }>('/change-sets', {
        title,
        ...(prompt ? { prompt } : {}),
      });
      await client.invalidateQueries({ queryKey: ['/change-sets'] });
      return id;
    },
    [client],
  );
  const openSet = useCallback(async (): Promise<string> => {
    const sets = await get<ChangeSet[]>('/change-sets');
    const open = sets.find(
      (item) => (item.status === 'DRAFT' || item.status === 'TESTED') && item.createdBy === name,
    );
    return open?.id ?? (await start('My changes'));
  }, [name, start]);
  const addMany = useCallback(
    async (changes: readonly Change[]) => {
      if (changes.length === 0) return [];
      const id = await openSet();
      const { added, refused } = await post<{ added: number; refused: string[] }>(
        `/change-sets/${id}/changes/many`,
        { changes },
      );
      toast(`${plural(added, 'change')} added`);
      await client.invalidateQueries({ queryKey: ['/change-sets'] });
      return refused;
    },
    [client, openSet, toast],
  );
  const add = useCallback(
    async (change: Change) => {
      const id = await openSet();
      const saved = await post<ChangeSet>(`/change-sets/${id}/changes`, change);
      toast(`Added: ${saved.descriptions.at(-1) ?? ''}`);
      setEditing(null);
      await client.invalidateQueries({ queryKey: ['/change-sets'] });
    },
    [client, openSet, toast],
  );
  const value = useMemo(
    () => ({ set, edit: setEditing, add, addMany, start }),
    [set, add, addMany, start],
  );
  return (
    <DraftContext value={value}>
      {children}
      {editing ? (
        <ChangeForm
          key={JSON.stringify(editing)}
          change={editing}
          save={add}
          close={() => setEditing(null)}
        />
      ) : null}
    </DraftContext>
  );
};

export const EffectNote = ({ effect }: { readonly effect: NonNullable<ChangeSet['effect']> }) => (
  <div className="note stack tight">
    <p>
      <strong>{effect.note}</strong>
    </p>
    {effect.people > 0 ? (
      <>
        <p>About {formatMoney(effect.perMonth)} a month. Biggest changes:</p>
        <ul>
          {effect.biggest.map((item) => (
            <li key={item.name} className="row between">
              <span>{item.name}</span>
              <span>{formatMoney(item.difference)}</span>
            </li>
          ))}
        </ul>
      </>
    ) : null}
    {effect.correctsPast ? (
      <p className="note hold">Going live posts corrections to pay already worked out.</p>
    ) : null}
  </div>
);

export const useChangeSetAction = () => {
  const client = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: ({
      method = 'POST',
      path,
    }: {
      method?: 'POST' | 'DELETE';
      path: string;
      said: string;
    }) => api<ChangeSet>(method, `/change-sets/${path}`),
    onSuccess: async (_, { said }) => {
      toast(said);
      await client.invalidateQueries();
    },
  });
};

export const Tray = () => {
  const { set } = useDraft();
  const act = useChangeSetAction();
  if (!set || set.changes.length === 0) return null;
  return (
    <aside className="tray" aria-label="Changes not live yet">
      <div>
        <strong>{plural(set.changes.length, 'change')} not live yet.</strong>{' '}
        {set.effect?.note ?? 'Test to see who it affects.'}{' '}
        <Link to={`/configuration/changes/${set.id}`}>Review</Link>
        <Problem error={act.error} />
      </div>
      <div className="row">
        <button
          className="button"
          onClick={() => act.mutate({ method: 'DELETE', path: set.id, said: 'Changes discarded' })}
        >
          Discard
        </button>
        {set.status === 'DRAFT' ? (
          <button
            className="button main"
            disabled={act.isPending}
            onClick={() => act.mutate({ path: `${set.id}/test`, said: 'Test finished' })}
          >
            Test changes
          </button>
        ) : set.needsSecond ? (
          <span>
            Someone else must put this live, because it changes pay.{' '}
            <Link to={`/configuration/changes/${set.id}`}>Send them this page</Link>
          </span>
        ) : (
          <button
            className="button main"
            disabled={act.isPending}
            onClick={() => act.mutate({ path: `${set.id}/release`, said: 'Changes are live' })}
          >
            Go live
          </button>
        )}
      </div>
    </aside>
  );
};
