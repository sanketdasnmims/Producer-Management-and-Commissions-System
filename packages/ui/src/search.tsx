import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { get } from './api.js';
import { Icon } from './icons.js';

export interface SearchPage {
  readonly to: string;
  readonly label: string;
}
interface Found {
  readonly kind: string;
  readonly id: string;
  readonly title: string;
  readonly detail: string;
}

const mac = /Mac|iPhone|iPad/.test(navigator.userAgent);

/** UX-4: one box for every record and page. Ctrl K, or Command K on a Mac, opens it anywhere. */
export const SearchBox = ({
  pages,
  actions = [],
  toPath,
}: {
  /** Common things to start, such as inviting a producer. */
  readonly actions?: readonly SearchPage[];
  readonly pages: readonly SearchPage[];
  readonly toPath: (found: Found) => string;
}) => {
  const navigate = useNavigate();
  const dialog = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState('');
  const [at, setAt] = useState(0);
  const query = text.trim();
  const { data = [] } = useQuery({
    queryKey: ['/search', query],
    queryFn: () => get<Found[]>(`/search?q=${encodeURIComponent(query)}`),
    enabled: query.length > 1,
    placeholderData: (before) => before,
  });
  const show = (): void => {
    if (!dialog.current?.open) dialog.current?.showModal();
  };
  useEffect(() => {
    const listen = (event: KeyboardEvent): void => {
      if (event.key.toLowerCase() !== 'k' || !(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      show();
    };
    window.addEventListener('keydown', listen);
    return () => window.removeEventListener('keydown', listen);
  }, []);
  const results = [
    ...(query.length > 1 ? data : []).map((item) => ({
      key: `${item.kind}${item.id}`,
      title: item.title,
      detail: item.detail,
      to: toPath(item),
    })),
    ...actions
      .filter((item) => item.label.toLowerCase().includes(query.toLowerCase()))
      .slice(0, query ? 5 : 3)
      .map((item) => ({
        key: `do${item.label}`,
        title: item.label,
        detail: 'Do this',
        to: item.to,
      })),
    ...pages
      .filter((page) => page.label.toLowerCase().includes(query.toLowerCase()))
      .slice(0, query ? 5 : 8)
      .map((page) => ({ key: page.to, title: page.label, detail: 'Page', to: page.to })),
  ];
  const chosen = Math.min(at, results.length - 1);
  const open = (to: string | undefined): void => {
    if (!to) return;
    dialog.current?.close();
    setText('');
    void navigate(to);
  };
  return (
    <>
      <button type="button" className="search-open" onClick={show}>
        <Icon name="search" />
        <span>Search</span>
        <kbd>{mac ? '⌘ K' : 'Ctrl K'}</kbd>
      </button>
      <dialog
        ref={dialog}
        className="search-dialog"
        aria-label="Search"
        onClick={(event) => event.target === dialog.current && dialog.current.close()}
      >
        <input
          type="search"
          role="combobox"
          aria-expanded
          aria-controls="search-results"
          aria-activedescendant={results[chosen] ? `found-${chosen}` : undefined}
          aria-label="Search producers, policies, applications, plans and pages"
          placeholder="Name, NPN, policy, plan or page"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setAt(0);
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              const step = event.key === 'ArrowDown' ? 1 : -1;
              setAt((chosen + step + results.length) % Math.max(1, results.length));
            } else if (event.key === 'Enter') open(results[chosen]?.to);
          }}
        />
        <ul id="search-results" role="listbox" aria-label="Results">
          {results.map((item, index) => (
            <li
              key={item.key}
              id={`found-${index}`}
              role="option"
              aria-selected={index === chosen}
              onPointerMove={() => setAt(index)}
              onClick={() => open(item.to)}
            >
              <strong>{item.title}</strong>
              <span className="quiet small">{item.detail}</span>
            </li>
          ))}
          {results.length === 0 ? <li className="quiet">Nothing matches.</li> : null}
        </ul>
      </dialog>
    </>
  );
};
