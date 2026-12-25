import {
  ApiError,
  Frame,
  Load,
  type PortalSettings,
  SessionGate,
  ToastProvider,
  configureApi,
  useSession,
} from '@pmc/ui';
import '@pmc/ui/styles.css';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ReactNode, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Outlet, Route, Routes } from 'react-router';
import { ApplyPage } from './apply/page.js';
import { EditorProvider } from './configuration/editor.js';
import {
  AssistantPage,
  BrandPage,
  HomeLayoutPage,
  NavigationPage,
  OnboardingSettingsPage,
  StatementPage,
  VersionsPage,
} from './configuration/pages.js';
import { ProductionPreview } from './configuration/production.js';
import './portal.css';
import { PortalPages } from './portal-pages.js';
import { PreviewFrame } from './preview-frame.js';

const FRAME = '/portal/frame';
const inFrame = window.location.pathname.startsWith(`${FRAME}/`);
const query = new URLSearchParams(window.location.search);
configureApi({ app: 'portal', viewAs: inFrame ? query.get('as') : null });

const client = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      // Only a lost connection is worth trying again. A refusal stays a refusal.
      retry: (count, error) => error instanceof ApiError && error.status === 0 && count < 2,
    },
  },
});

const LINKS = [
  { to: '/configuration/look', icon: 'gear', label: 'Look and contact' },
  { to: '/configuration/pages', icon: 'plan', label: 'Pages' },
  { to: '/configuration/home-page', icon: 'home', label: 'Home page' },
  { to: '/configuration/onboarding', icon: 'people', label: 'Onboarding' },
  { to: '/configuration/statement', icon: 'money', label: 'Statement' },
  { to: '/configuration/assistant', icon: 'spark', label: 'Assistant' },
  { to: '/configuration/versions', icon: 'data', label: 'Versions' },
] as const;

const OperationsView = ({ groups }: { readonly groups: Parameters<typeof Frame>[0]['groups'] }) => (
  <Frame
    name={useSession().tenant.name}
    logo={useSession().tenant.logo}
    place="Producer portal"
    views={[
      { label: 'Set up', to: '/configuration' },
      { label: 'View as producer', to: '/production' },
    ]}
    groups={groups}
    tools={
      <a className="button text" href="/operations/">
        Open Operations
      </a>
    }
    full
  >
    <EditorProvider>
      <Outlet />
    </EditorProvider>
  </Frame>
);

/** Operations configure the portal here and look at it as any producer. */
const ConfigurePortal = () => (
  <Routes>
    <Route element={<OperationsView groups={[{ links: LINKS }]} />}>
      <Route path="configuration">
        <Route index element={<Navigate to="look" replace />} />
        <Route path="look" element={<BrandPage />} />
        <Route path="pages" element={<NavigationPage />} />
        <Route path="home-page" element={<HomeLayoutPage />} />
        <Route path="onboarding" element={<OnboardingSettingsPage />} />
        <Route path="statement" element={<StatementPage />} />
        <Route path="assistant" element={<AssistantPage />} />
        <Route path="versions" element={<VersionsPage />} />
      </Route>
    </Route>
    <Route element={<OperationsView groups={[]} />}>
      <Route path="production" element={<ProductionPreview />} />
    </Route>
    <Route path="*" element={<Navigate to="/configuration" replace />} />
  </Routes>
);

const LivePortal = () => (
  <Load<PortalSettings> path="/me/portal" whole>
    {(settings) => <PortalPages settings={settings} />}
  </Load>
);

const Portal = () => {
  const session = useSession();
  return (
    <>
      {session.tenant.usesSampleData ? (
        <p className="sample">Demo with fictional carriers and people. Nothing is sent or paid.</p>
      ) : null}
      {session.role === 'PRODUCER' ? <LivePortal /> : <ConfigurePortal />}
    </>
  );
};

const App = ({ children }: { readonly children: ReactNode }) => (
  <StrictMode>
    <QueryClientProvider client={client}>
      <BrowserRouter basename={inFrame ? FRAME : '/portal'}>
        <ToastProvider>{children}</ToastProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>
);

const root = document.getElementById('root');
if (!root) throw new Error('The page has no root element.');
createRoot(root).render(
  <App>
    {inFrame ? (
      <SessionGate app="portal">
        {' '}
        <PreviewFrame
          source={query.get('source') === 'draft' ? 'draft' : 'live'}
          application={query.has('application')}
        />
      </SessionGate>
    ) : (
      <Routes>
        <Route path="/apply/:slug" element={<ApplyPage />} />
        <Route
          path="*"
          element={
            <SessionGate app="portal">
              <Portal />
            </SessionGate>
          }
        />
      </Routes>
    )}
  </App>,
);
