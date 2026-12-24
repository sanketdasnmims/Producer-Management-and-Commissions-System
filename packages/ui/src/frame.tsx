import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type CSSProperties, type ReactNode, useState } from 'react';
import { NavLink } from 'react-router';
import { api } from './api.js';
import { useSession } from './session.js';

export interface NavGroup {
  readonly title?: string;
  readonly links: readonly {
    readonly to: string;
    readonly label: string;
    readonly count?: number | undefined;
  }[];
}

export interface View {
  readonly label: string;
  readonly to: string;
}

const AccountMenu = () => {
  const session = useSession();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const signOut = useMutation({
    mutationFn: () => api('DELETE', '/session'),
    onSuccess: () => client.resetQueries(),
  });
  return (
    <div className="menu">
      <button type="button" className="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {session.name.split(' ')[0]}
      </button>
      {open ? (
        <div className="stack">
          <p>
            <strong>{session.name}</strong>
            <br />
            <span className="quiet small">{session.roleLabel}</span>
          </p>
          <button type="button" className="button" onClick={() => signOut.mutate()}>
            Sign out
          </button>
        </div>
      ) : null}
    </div>
  );
};

/** The outside of both apps: a header, the two views, a sidebar for the open one, and the page. */
export const Frame = ({
  name,
  color,
  views = [],
  groups,
  tools,
  panel,
  full = false,
  bare = false,
  children,
}: {
  readonly name: string;
  readonly color?: string;
  readonly views?: readonly View[];
  readonly groups: readonly NavGroup[];
  readonly tools?: ReactNode;
  readonly panel?: ReactNode;
  readonly full?: boolean;
  /** Inside a preview there is no account to show. */
  readonly bare?: boolean;
  readonly children: ReactNode;
}) => (
  <div style={(color ? { '--accent': color } : {}) as CSSProperties}>
    <header className="frame-top">
      <div className="name">
        <span className="mark" aria-hidden>
          {name.charAt(0)}
        </span>
        <strong>{name}</strong>
      </div>
      {views.length > 0 ? (
        <nav className="view-switch" aria-label="View">
          <div className="switch">
            {views.map((view) => (
              <NavLink key={view.to} to={view.to}>
                {view.label}
              </NavLink>
            ))}
          </div>
        </nav>
      ) : null}
      <div className="tools">
        {tools}
        {bare ? null : <AccountMenu />}
      </div>
    </header>
    <div className={groups.length === 0 ? undefined : `frame ${panel ? 'with-panel' : ''}`}>
      {groups.length === 0 ? null : (
        <div className="side">
          {groups.map((group, index) => (
            <nav key={group.title ?? index} aria-label={group.title ?? 'Pages'}>
              {group.title ? <h2>{group.title}</h2> : null}
              <ul>
                {group.links.map((link) => (
                  <li key={link.to}>
                    <NavLink to={link.to} end={link.to.endsWith('/home') || link.to === '/'}>
                      {link.label}
                      {link.count ? <span className="count">{link.count}</span> : null}
                    </NavLink>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>
      )}
      <main className={full ? 'full' : undefined}>{children}</main>
      {panel}
    </div>
  </div>
);
