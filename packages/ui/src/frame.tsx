import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type CSSProperties, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { NavLink, useLocation } from 'react-router';
import { api } from './api.js';
import { Icon, type IconName } from './icons.js';
import { useSession } from './session.js';

export interface NavLinkItem {
  readonly to: string;
  readonly label: string;
  readonly count?: number | undefined;
  readonly icon?: IconName;
}
export interface NavGroup {
  /** Left out for links that stand on their own, such as Home. */
  readonly title?: string;
  readonly icon?: IconName;
  readonly links: readonly NavLinkItem[];
}

/** The carrier's logo, or the first letter of its name until there is one. */
export const Mark = ({
  name,
  logo = '',
}: {
  readonly name: string;
  readonly logo?: string | undefined;
}) =>
  logo ? (
    <img className="mark logo" src={logo} alt="" />
  ) : (
    <span className="mark" aria-hidden>
      {name.charAt(0)}
    </span>
  );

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
  const initials = session.name
    .split(' ')
    .slice(0, 2)
    .map((word) => word.charAt(0))
    .join('');
  return (
    <div className="account">
      {open ? (
        <div className="account-menu stack tight">
          <p className="quiet small">{session.roleLabel}</p>
          <button type="button" className="button" onClick={() => signOut.mutate()}>
            Sign out
          </button>
        </div>
      ) : null}
      <button
        type="button"
        className="account-button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className="avatar" aria-hidden>
          {initials}
        </span>
        <span className="account-name" title={session.name}>
          {session.name}
        </span>
        <Icon name="down" />
      </button>
    </div>
  );
};

const NavItem = ({ link }: { readonly link: NavLinkItem }) => (
  <li>
    <NavLink to={link.to} end={link.to.endsWith('/home') || link.to === '/'}>
      {link.icon ? <Icon name={link.icon} /> : null}
      <span>{link.label}</span>
      {link.count ? <span className="count">{link.count}</span> : null}
    </NavLink>
  </li>
);

const holdsPage = (group: NavGroup, path: string): boolean =>
  group.links.some((link) => path.startsWith(link.to.split('?')[0] ?? link.to));

/** One group is open at a time, so the whole menu fits on a small laptop. */
const Group = ({
  group,
  open,
  toggle,
}: {
  readonly group: NavGroup;
  readonly open: boolean;
  readonly toggle: () => void;
}) => {
  const { pathname } = useLocation();
  const holds = holdsPage(group, pathname);
  const id = useId();
  if (!group.title) {
    return (
      <ul>
        {group.links.map((link) => (
          <NavItem key={link.to} link={link} />
        ))}
      </ul>
    );
  }
  return (
    <div className={holds ? 'group holds' : 'group'}>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={toggle}>
        {group.icon ? <Icon name={group.icon} /> : null}
        <span>{group.title}</span>
        <Icon name="down" />
      </button>
      <ul id={id} hidden={!open}>
        {group.links.map((link) => (
          <NavItem key={link.to} link={link} />
        ))}
      </ul>
    </div>
  );
};

/** The outside of both apps: a sidebar with the two views, search and pages, and then the page. */
export const Frame = ({
  name,
  logo,
  place,
  color,
  views = [],
  groups,
  search,
  way,
  tools,
  panel,
  full = false,
  bare = false,
  children,
}: {
  readonly name: string;
  readonly logo?: string;
  /** Which app this is, under the carrier's name. */
  readonly place?: string;
  readonly color?: string;
  readonly views?: readonly View[];
  readonly groups: readonly NavGroup[];
  readonly search?: ReactNode;
  /** The way between daily work and setup. It sits at the bottom, or on top as the way back. */
  readonly way?: {
    readonly to: string;
    readonly label: string;
    readonly icon: IconName;
    readonly first: boolean;
  };
  readonly tools?: ReactNode;
  readonly panel?: ReactNode;
  readonly full?: boolean;
  /** Inside a preview there is no account to show. */
  readonly bare?: boolean;
  readonly children: ReactNode;
}) => {
  const [menu, setMenu] = useState(false);
  const { pathname } = useLocation();
  const button = useRef<HTMLButtonElement>(null);
  const main = useRef<HTMLElement>(null);
  useEffect(() => setMenu(false), [pathname]);
  const here = groups.find((group) => group.title && holdsPage(group, pathname))?.title ?? null;
  const [opened, setOpened] = useState(here);
  // Going to a page opens its group.
  useEffect(() => setOpened(here), [here]);
  useEffect(() => {
    if (!menu) return;
    const close = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      setMenu(false);
      button.current?.focus();
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [menu]);
  return (
    <div
      className={`shell ${panel ? 'with-panel' : ''}`}
      style={(color ? { '--accent': color } : {}) as CSSProperties}
    >
      <a
        className="skip"
        href="#content"
        onClick={(event) => {
          event.preventDefault();
          main.current?.focus();
        }}
      >
        Skip to content
      </a>
      <header className="phone-bar">
        <button
          ref={button}
          type="button"
          className="button"
          aria-expanded={menu}
          onClick={() => setMenu(!menu)}
        >
          <Icon name="menu" />
          Menu
        </button>
        <strong>{name}</strong>
      </header>
      {menu ? <div className="menu-shade" onClick={() => setMenu(false)} aria-hidden /> : null}
      <div className={`side ${menu ? 'open' : ''}`}>
        <div className="side-top">
          <div className="name">
            <Mark name={name} logo={logo} />
            <span>
              <strong>{name}</strong>
              {place ? <span className="quiet small">{place}</span> : null}
            </span>
          </div>
          {views.length > 0 ? (
            <nav className="switch" aria-label="View">
              {views.map((view) => (
                <NavLink key={view.to} to={view.to}>
                  {view.label}
                </NavLink>
              ))}
            </nav>
          ) : null}
          {search}
        </div>
        <nav className="side-links" aria-label="Pages">
          {way?.first ? (
            <ul>
              <NavItem link={way} />
            </ul>
          ) : null}
          {groups.map((group, index) => (
            <Group
              key={group.title ?? index}
              group={group}
              open={group.title !== undefined && opened === group.title}
              toggle={() => setOpened(opened === group.title ? null : (group.title ?? null))}
            />
          ))}
        </nav>
        <div className="side-foot">
          {way && !way.first ? (
            <NavLink className="setup" to={way.to}>
              <Icon name={way.icon} />
              {way.label}
            </NavLink>
          ) : null}
          {tools}
          {bare ? null : <AccountMenu />}
        </div>
      </div>
      <main id="content" ref={main} tabIndex={-1} className={full ? 'full' : undefined}>
        {children}
      </main>
      {panel}
    </div>
  );
};
