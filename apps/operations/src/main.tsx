import {
  ApiError,
  Frame,
  type NavGroup,
  Panel,
  Questions,
  SessionGate,
  ToastProvider,
  type WorkItem,
  configureApi,
  get,
  useSession,
} from '@pmc/ui';
import '@pmc/ui/styles.css';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router';
import { Agent } from './agent.js';
import { ChangePage, ChangesPage, HistoryPage } from './configuration/changes.js';
import { DraftProvider } from './configuration/draft.js';
import { PlanPage, PlansPage } from './configuration/plans.js';
import { LimitsPage, ProductsPage, ProgramsPage, RulesPage } from './configuration/rules.js';
import './operations.css';
import { AdvancesPage } from './preview/advances.js';
import { DashboardPage } from './preview/dashboard.js';
import { HierarchyPage } from './preview/hierarchy.js';
import { DisputePage, DisputesPage, RunPage, RunsPage } from './preview/money.js';
import { OnboardingPage } from './preview/onboarding.js';
import { PoliciesPage } from './preview/policies.js';
import { ProducerPage } from './preview/producer.js';
import { ProducersPage } from './preview/producers.js';
import { TasksPage } from './preview/work.js';

configureApi({ app: 'operations' });

const client = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      // Only a lost connection is worth trying again. A refusal stays a refusal.
      retry: (count, error) => error instanceof ApiError && error.status === 0 && count < 2,
    },
  },
});

const CONFIGURATION: readonly NavGroup[] = [
  {
    title: 'Pay',
    links: [
      { to: '/configuration/plans', label: 'Commission plans' },
      { to: '/configuration/programs', label: 'Bonus programs' },
      { to: '/configuration/products', label: 'Products' },
    ],
  },
  {
    title: 'Rules',
    links: [
      { to: '/configuration/rules', label: 'Selling rules' },
      { to: '/configuration/limits', label: 'Limits' },
    ],
  },
  {
    title: 'Control',
    links: [
      { to: '/configuration/changes', label: 'Changes' },
      { to: '/configuration/history', label: 'History' },
    ],
  },
];

const production = (tasks: number): readonly NavGroup[] => [
  {
    links: [
      { to: '/production/home', label: 'Home' },
      { to: '/production/tasks', label: 'Tasks', count: tasks },
    ],
  },
  {
    title: 'Producers',
    links: [
      { to: '/production/producers', label: 'All producers' },
      { to: '/production/onboarding', label: 'Onboarding' },
      { to: '/production/hierarchy', label: 'Hierarchy' },
    ],
  },
  {
    title: 'Pay',
    links: [
      { to: '/production/policies', label: 'Policies' },
      { to: '/production/runs', label: 'Payment runs' },
      { to: '/production/advances', label: 'Advances' },
      { to: '/production/questions', label: 'Pay questions' },
    ],
  },
];

const Operations = () => {
  const session = useSession();
  const configuring = useLocation().pathname.startsWith('/configuration');
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const tasks = useQuery({
    queryKey: ['/work-items'],
    queryFn: () => get<WorkItem[]>('/work-items'),
  }).data;
  return (
    <DraftProvider>
      {session.tenant.usesSampleData ? (
        <p className="sample">Demo with fictional carriers and people. Nothing is sent or paid.</p>
      ) : null}
      <Frame
        name={`${session.tenant.name} operations`}
        views={[
          { label: 'Configuration', to: '/configuration' },
          { label: 'Production preview', to: '/production' },
        ]}
        groups={configuring ? CONFIGURATION : production(tasks?.length ?? 0)}
        tools={
          <>
            <a className="button text" href="/portal/">
              Open portal
            </a>
            <button
              type="button"
              className="button"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
            >
              Ask AI
            </button>
          </>
        }
        panel={
          open ? (
            <Panel
              title={asking ? 'Assistant' : 'Agent'}
              close={() => setOpen(false)}
              actions={
                <button type="button" className="button text" onClick={() => setAsking(!asking)}>
                  {asking ? 'Change settings' : 'Ask a question'}
                </button>
              }
            >
              {asking ? (
                <Questions
                  intro="Ask about your work, or name a producer in full and ask about their pay, advances or where they can sell."
                  ideas={['What should I do first?']}
                />
              ) : (
                <Agent />
              )}
            </Panel>
          ) : null
        }
      >
        <Routes>
          <Route path="configuration">
            <Route index element={<Navigate to="plans" replace />} />
            <Route path="plans" element={<PlansPage />} />
            <Route path="plans/:code/:tab?" element={<PlanPage />} />
            <Route path="programs" element={<ProgramsPage />} />
            <Route path="products" element={<ProductsPage />} />
            <Route path="rules" element={<RulesPage />} />
            <Route path="limits" element={<LimitsPage />} />
            <Route path="changes" element={<ChangesPage />} />
            <Route path="changes/:id" element={<ChangePage />} />
            <Route path="history" element={<HistoryPage />} />
          </Route>
          <Route path="production">
            <Route index element={<Navigate to="home" replace />} />
            <Route path="home" element={<DashboardPage />} />
            <Route path="tasks" element={<TasksPage />} />
            <Route path="producers" element={<ProducersPage />} />
            <Route path="producers/:id/:tab?" element={<ProducerPage />} />
            <Route path="onboarding" element={<OnboardingPage />} />
            <Route path="hierarchy" element={<HierarchyPage />} />
            <Route path="policies" element={<PoliciesPage />} />
            <Route path="runs" element={<RunsPage />} />
            <Route path="runs/:id" element={<RunPage />} />
            <Route path="advances" element={<AdvancesPage />} />
            <Route path="questions" element={<DisputesPage />} />
            <Route path="questions/:id" element={<DisputePage />} />
          </Route>
          <Route path="*" element={<Navigate to="/configuration" replace />} />
        </Routes>
      </Frame>
    </DraftProvider>
  );
};

const root = document.getElementById('root');
if (!root) throw new Error('The page has no root element.');
createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <BrowserRouter basename="/operations">
        <ToastProvider>
          <SessionGate title="Operations">
            <Operations />
          </SessionGate>
        </ToastProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
