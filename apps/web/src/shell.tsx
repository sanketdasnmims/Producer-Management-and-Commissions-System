import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type CSSProperties, useState } from 'react';
import { NavLink, Outlet } from 'react-router';
import { AssistantPanel } from './agent/assistant.js';
import { api } from './api.js';
import { useCan, useSession } from './session/session.js';

const PRODUCER_LINKS = [
  ['/', 'Home'],
  ['/pay', 'Pay'],
  ['/business', 'Business'],
  ['/credentials', 'Where I can sell'],
  ['/team', 'Team'],
  ['/questions', 'Questions'],
] as const;
const CARRIER_LINKS = [
  ['/', 'Work'],
  ['/producers', 'Producers'],
  ['/hierarchy', 'Hierarchy'],
  ['/policies', 'Policies'],
  ['/runs', 'Payment runs'],
  ['/disputes', 'Pay questions'],
  ['/insights', 'Insights'],
  ['/studio', 'Settings'],
] as const;

export const Shell = () => {
  const session = useSession();
  const client = useQueryClient();
  const [asking, setAsking] = useState(false);
  const [menu, setMenu] = useState(false);
  const signOut = useMutation({
    mutationFn: () => api('DELETE', '/session'),
    onSuccess: () => {
      window.history.replaceState(null, '', '/');
      return client.resetQueries();
    },
  });
  const links = session.partyId ? PRODUCER_LINKS : CARRIER_LINKS;
  return (
    <>
      {session.tenant.usesSampleData ? (
        <p className="sample">Demo with fictional carriers and people. Nothing is sent or paid.</p>
      ) : null}
      <header className="top">
        <div className="carrier">
          <i aria-hidden style={{ '--mark': session.tenant.brandColor } as CSSProperties} />
          {session.tenant.name}
        </div>
        <nav className="nav" aria-label="Main">
          {links.map(([to, label]) => (
            <NavLink key={to} to={to} end={to === '/'}>
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="top-actions">
          <button
            type="button"
            className="button ai"
            aria-expanded={asking}
            onClick={() => setAsking(!asking)}
          >
            Ask AI
          </button>
          <div className="menu">
            <button
              type="button"
              className="button"
              aria-expanded={menu}
              onClick={() => setMenu(!menu)}
            >
              {session.name.split(' ')[0]}
            </button>
            {menu ? (
              <div className="stack">
                <p>
                  <strong>{session.name}</strong>
                  <br />
                  <span className="quiet small">{session.roles.join(', ')}</span>
                </p>
                <button type="button" className="button" onClick={() => signOut.mutate()}>
                  Sign out
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </header>
      <div className={`layout ${asking ? 'with-panel' : ''}`}>
        <main>
          <Outlet />
        </main>
        {asking ? <AssistantPanel close={() => setAsking(false)} /> : null}
      </div>
    </>
  );
};

export const StudioLayout = () => {
  const can = useCan();
  return (
    <div className="stack wide">
      <nav className="nav sub" aria-label="Settings">
        <NavLink to="/studio/rates">Rates</NavLink>
        <NavLink to="/studio/rules">Products and rules</NavLink>
        <NavLink to="/studio/limits">Limits</NavLink>
        <NavLink to="/studio/programs">Bonus programs</NavLink>
        <NavLink to="/studio/changes">Changes</NavLink>
        {can('audit.read') ? <NavLink to="/studio/history">History</NavLink> : null}
      </nav>
      <div>
        <Outlet />
      </div>
    </div>
  );
};
