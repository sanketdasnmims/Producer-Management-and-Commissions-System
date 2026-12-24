import type { PortalSettings, PortalState } from '@pmc/ui';
import { Problem, api, get, showDate, useToast } from '@pmc/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, createContext, useContext, useEffect, useRef, useState } from 'react';

interface Editor {
  readonly state: PortalState;
  readonly settings: PortalSettings;
  readonly change: (next: PortalSettings) => void;
  readonly problem: unknown;
}
const EditorContext = createContext<Editor | null>(null);
export const useEditor = (): Editor => {
  const editor = useContext(EditorContext);
  if (!editor) throw new Error('No portal is being edited.');
  return editor;
};

/** Holds the draft while it is edited and saves it a moment after the last change. */
export const EditorProvider = ({ children }: { readonly children: ReactNode }) => {
  const client = useQueryClient();
  const { data, error } = useQuery({
    queryKey: ['/portal'],
    queryFn: () => get<PortalState>('/portal'),
  });
  const [edited, setEdited] = useState<PortalSettings | null>(null);
  const timer = useRef(0);
  const save = useMutation({
    mutationFn: (settings: PortalSettings) => api<PortalState>('PUT', '/portal/draft', settings),
    onSuccess: (state) => client.setQueryData(['/portal'], state),
  });
  useEffect(() => () => window.clearTimeout(timer.current), []);
  if (error) return <Problem error={error} />;
  if (!data) return null;
  const change = (next: PortalSettings): void => {
    setEdited(next);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => save.mutate(next), 500);
  };
  return (
    <EditorContext
      value={{ state: data, settings: edited ?? data.draft, change, problem: save.error }}
    >
      <PublishBar
        state={data}
        saving={save.isPending}
        problem={save.error}
        reset={() => {
          window.clearTimeout(timer.current);
          setEdited(null);
        }}
      />
      {children}
    </EditorContext>
  );
};

const PublishBar = ({
  state,
  saving,
  problem,
  reset,
}: {
  readonly state: PortalState;
  readonly saving: boolean;
  readonly problem: unknown;
  readonly reset: () => void;
}) => {
  const client = useQueryClient();
  const toast = useToast();
  const act = useMutation({
    mutationFn: ({ method, path }: { method: 'POST' | 'DELETE'; path: string; said: string }) =>
      api<PortalState>(method, path),
    onSuccess: (next, { said }) => {
      reset();
      client.setQueryData(['/portal'], next);
      toast(said);
    },
  });
  const [latest] = state.versions;
  return (
    <div className="stack tight" style={{ marginBottom: '1.5rem' }}>
      <div className="row between">
        <p className="quiet">
          {saving
            ? 'Saving'
            : state.changed
              ? 'Your changes are saved as a draft. Producers do not see them yet.'
              : latest
                ? `Producers see version ${latest.number}, published ${showDate(latest.publishedAt)}.`
                : 'Producers see the standard portal.'}
        </p>
        <div className="row">
          <button
            type="button"
            className="button"
            disabled={!state.changed || act.isPending}
            onClick={() =>
              act.mutate({ method: 'DELETE', path: '/portal/draft', said: 'Draft discarded' })
            }
          >
            Discard draft
          </button>
          <button
            type="button"
            className="button main"
            disabled={!state.changed || act.isPending || saving || Boolean(problem)}
            onClick={() =>
              act.mutate({
                method: 'POST',
                path: '/portal/publish',
                said: 'Published to producers',
              })
            }
          >
            Publish
          </button>
        </div>
      </div>
      <Problem error={problem ?? act.error} />
    </div>
  );
};
