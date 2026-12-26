import {
  ApiError,
  Frame,
  Icon,
  type NavGroup,
  Panel,
  Questions,
  SearchBox,
  SessionGate,
  ToastProvider,
  type WorkItem,
  configureApi,
  get,
  useSession,
  Pills,
} from '@pmc/ui';
import '@pmc/ui/styles.css';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Navigate, Route, Routes, useLocation } from 'react-router';
import { Agent } from './agent.js';
import { HelperProvider, type HelperMode } from './helper.js';
import { TaskHelper } from './task-helper.js';
import { PrioritiesPage } from './preview/priorities.js';
import { CoursesPage } from './configuration/courses.js';
import { InactivePage } from './preview/inactive.js';
import { WorkflowPage, WorkflowsPage } from './configuration/workflows.js';
import { AccessPage, ConnectionsPage } from './configuration/access.js';
import { AiPage } from './configuration/ai.js';
import { SignInSettingsPage } from './configuration/sign-in.js';
import { ChangePage, ChangesPage, HistoryPage } from './configuration/changes.js';
import { DraftProvider } from './configuration/draft.js';
import { PlanPage, PlansPage } from './configuration/plans.js';
import {
  LevelsPage,
  HoldsPage,
  LimitsPage,
  ProductsPage,
  ProgramsPage,
  RulesPage,
} from './configuration/rules.js';
import './operations.css';
import { DebtPage, HeldPage, PayeesPage } from './preview/balances.js';
import { DocumentsPage, EducationPage, ExpiringPage } from './preview/credentials.js';
import { DailyPage, ImportPage } from './preview/data.js';
import { FilingsPage } from './preview/filings.js';
import { HierarchyPage } from './preview/hierarchy.js';
import { HomePage } from './preview/home.js';
import { DisputePage, DisputesPage, LedgerPage, RunPage, RunsPage } from './preview/money.js';
import { ApplicationPage, OnboardingPage } from './preview/onboarding.js';
import { PoliciesPage } from './preview/policies.js';
import { PolicyPage } from './preview/policy.js';
import { ProducerPage } from './preview/producer.js';
import { ProducersPage } from './preview/producers.js';
import { DashboardPage, DashboardsPage } from './preview/dashboards.js';
import { ReportBuilderPage } from './preview/report-builder.js';
import { InsightsPage, ReportPage } from './preview/reports.js';
import { ReportsPage } from './preview/saved-reports.js';
import { ScenarioPage, ScenariosPage } from './preview/scenarios.js';
import { UnmatchedPage } from './preview/unmatched.js';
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
    icon: 'money',
    links: [
      { to: '/configuration/plans', label: 'Commission plans' },
      { to: '/configuration/programs', label: 'Bonus programs' },
      { to: '/configuration/products', label: 'Products' },
      { to: '/configuration/levels', label: 'Levels' },
    ],
  },
  {
    title: 'Rules',
    icon: 'shield',
    links: [
      { to: '/configuration/rules', label: 'Selling rules' },
      { to: '/configuration/courses', label: 'Courses' },
      { to: '/configuration/workflows', label: 'Workflows' },
      { to: '/configuration/holds', label: 'Payment holds and tax' },
      { to: '/configuration/limits', label: 'Limits' },
    ],
  },
  {
    title: 'Control',
    icon: 'data',
    links: [
      { to: '/configuration/changes', label: 'Changes' },
      { to: '/configuration/history', label: 'History' },
      { to: '/configuration/access', label: 'People and access' },
      { to: '/configuration/sign-in', label: 'Sign-in' },
      { to: '/configuration/ai', label: 'AI' },
      { to: '/configuration/connections', label: 'Connections' },
    ],
  },
];

const production = (tasks: number): readonly NavGroup[] => [
  {
    links: [
      { to: '/production/home', label: 'Home', icon: 'home' },
      { to: '/production/tasks', label: 'Tasks', icon: 'tasks', count: tasks },
      { to: '/production/priorities', label: 'Priorities', icon: 'scale' },
    ],
  },
  {
    title: 'Producers',
    icon: 'people',
    links: [
      { to: '/production/producers', label: 'All producers' },
      { to: '/production/onboarding', label: 'Onboarding' },
      { to: '/production/hierarchy', label: 'Hierarchy' },
      { to: '/production/inactive', label: 'Not selling' },
    ],
  },
  {
    title: 'Licensing',
    icon: 'shield',
    links: [
      { to: '/production/filings', label: 'State filings' },
      { to: '/production/expiring', label: 'Expiring soon' },
      { to: '/production/education', label: 'Education' },
      { to: '/production/documents', label: 'Documents' },
    ],
  },
  { links: [{ to: '/production/policies', label: 'Policies', icon: 'file' }] },
  {
    title: 'Compensation',
    icon: 'money',
    links: [
      { to: '/production/runs', label: 'Payment runs' },
      { to: '/production/held', label: 'Held commission' },
      { to: '/production/debt', label: 'Debt' },
      { to: '/production/payees', label: 'Payees' },
      { to: '/production/questions', label: 'Pay questions' },
      { to: '/production/ledger', label: 'Ledger' },
    ],
  },
  {
    title: 'Insights',
    icon: 'chart',
    links: [
      { to: '/production/insights', label: 'Overview' },
      { to: '/production/dashboards', label: 'Dashboards' },
      { to: '/production/reports', label: 'Reports' },
      { to: '/production/scenarios', label: 'Scenarios' },
    ],
  },
  {
    title: 'Data',
    icon: 'data',
    links: [
      { to: '/production/import', label: 'Import a file' },
      { to: '/production/unmatched', label: 'Unmatched events' },
      { to: '/production/daily', label: 'Daily checks' },
    ],
  },
];

/** Search offers every page of both views, whichever one you are in. */
const PAGES = [...production(0), ...CONFIGURATION].flatMap((group) => group.links);
/** Things to start straight from search. */
const DO = [
  { to: '/production/onboarding?invite=1', label: 'Invite a producer' },
  { to: '/production/policies?new=1', label: 'Record a sale' },
  { to: '/production/runs?new=1', label: 'Prepare a payment run' },
  { to: '/production/hierarchy', label: 'Move a producer' },
  { to: '/production/reports/build', label: 'Build a report' },
  { to: '/production/import', label: 'Import policies or payments' },
];
const FOUND: Record<string, (id: string) => string> = {
  PRODUCER: (id) => `/production/producers/${id}`,
  POLICY: (id) => `/production/policies/${id}`,
  APPLICATION: (id) => `/production/onboarding/${id}`,
  PLAN: (id) => `/configuration/plans/${encodeURIComponent(id)}`,
};

const Operations = () => {
  const session = useSession();
  const configuring = useLocation().pathname.startsWith('/configuration');
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<HelperMode>('ASK');
  // The task being worked on, and a count so picking the same one again starts it afresh.
  const [task, setTask] = useState<{ key: string; round: number } | null>(null);
  const workOn = (key: string): void => {
    setTask((before) => ({ key, round: (before?.round ?? 0) + 1 }));
    setMode('WORK');
    setOpen(true);
  };
  const tasks = useQuery({
    queryKey: ['/work-items'],
    queryFn: () => get<WorkItem[]>('/work-items'),
  }).data;
  return (
    <DraftProvider>
      <HelperProvider value={workOn}>
        {session.tenant.usesSampleData ? (
          <p className="sample">
            Demo with fictional carriers and people. Nothing is sent or paid.
          </p>
        ) : null}
        <Frame
          name={session.tenant.name}
          logo={session.tenant.logo}
          place="Operations"
          search={
            <SearchBox
              pages={PAGES}
              actions={DO}
              toPath={(found) => FOUND[found.kind]?.(found.id) ?? '/production/home'}
            />
          }
          groups={configuring ? CONFIGURATION : production(tasks?.length ?? 0)}
          way={
            configuring
              ? { to: '/production/home', label: 'Back to daily work', icon: 'back', first: true }
              : { to: '/configuration', label: 'Setup', icon: 'gear', first: false }
          }
          tools={
            <>
              <button
                type="button"
                className="button text"
                aria-expanded={open}
                onClick={() => setOpen(!open)}
              >
                <Icon name="spark" />
                Ask AI
              </button>
              <a className="button text" href="/portal/">
                <Icon name="people" />
                Producer portal
              </a>
            </>
          }
          panel={
            open ? (
              <Panel title="Ask AI" close={() => setOpen(false)}>
                <div className="panel-modes">
                  <Pills
                    label="What to do"
                    value={mode}
                    choose={setMode}
                    options={[
                      { key: 'ASK', label: 'Ask' },
                      { key: 'WORK', label: 'Do a task' },
                      { key: 'SET', label: 'Settings' },
                    ]}
                  />
                </div>
                {session.aiModel ? null : (
                  <p className="quiet small panel-note">
                    Using built-in rules. <Link to="/configuration/ai">Connect an AI service</Link>
                  </p>
                )}
                {mode === 'ASK' ? (
                  <Questions
                    intro={
                      session.aiModel
                        ? 'Ask anything about producers, policies, pay or the work that waits.'
                        : 'Ask about your work, or name a producer in full and ask about their pay, advances or where they can sell.'
                    }
                    ideas={[
                      'What should I do first?',
                      'What is the hardest task?',
                      ...(session.aiModel
                        ? [
                            'Which producers sold more this year than last year?',
                            'Why is commission held, and what would release it?',
                          ]
                        : []),
                    ]}
                    work={workOn}
                  />
                ) : mode === 'WORK' ? (
                  <TaskHelper key={task?.round ?? 0} task={task?.key ?? null} choose={workOn} />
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
              <Route path="levels" element={<LevelsPage />} />
              <Route path="rules" element={<RulesPage />} />
              <Route path="limits" element={<LimitsPage />} />
              <Route path="courses" element={<CoursesPage />} />
              <Route path="workflows" element={<WorkflowsPage />} />
              <Route path="workflows/:id" element={<WorkflowPage />} />
              <Route path="holds" element={<HoldsPage />} />
              <Route path="changes" element={<ChangesPage />} />
              <Route path="changes/:id" element={<ChangePage />} />
              <Route path="history" element={<HistoryPage />} />
              <Route path="access" element={<AccessPage />} />
              <Route path="sign-in" element={<SignInSettingsPage />} />
              <Route path="ai" element={<AiPage />} />
              <Route path="connections" element={<ConnectionsPage />} />
            </Route>
            <Route path="production">
              <Route index element={<Navigate to="home" replace />} />
              <Route path="home" element={<HomePage />} />
              <Route path="tasks" element={<TasksPage />} />
              <Route path="priorities" element={<PrioritiesPage />} />
              <Route path="inactive" element={<InactivePage />} />
              <Route path="producers" element={<ProducersPage />} />
              <Route path="producers/:id/:tab?/:sub?" element={<ProducerPage />} />
              <Route path="onboarding" element={<OnboardingPage />} />
              <Route path="onboarding/:id" element={<ApplicationPage />} />
              <Route path="hierarchy" element={<HierarchyPage />} />
              <Route path="filings" element={<FilingsPage />} />
              <Route path="expiring" element={<ExpiringPage />} />
              <Route path="education" element={<EducationPage />} />
              <Route path="documents" element={<DocumentsPage />} />
              <Route path="policies" element={<PoliciesPage />} />
              <Route path="policies/:id/:tab?" element={<PolicyPage />} />
              <Route path="runs" element={<RunsPage />} />
              <Route path="runs/:id" element={<RunPage />} />
              <Route path="held" element={<HeldPage />} />
              <Route path="debt" element={<DebtPage />} />
              <Route path="payees" element={<PayeesPage />} />
              <Route path="ledger" element={<LedgerPage />} />
              <Route path="questions" element={<DisputesPage />} />
              <Route path="questions/:id" element={<DisputePage />} />
              <Route path="insights" element={<InsightsPage />} />
              <Route path="reports" element={<ReportsPage />} />
              <Route path="reports/build" element={<ReportBuilderPage />} />
              <Route path="dashboards" element={<DashboardsPage />} />
              <Route path="dashboards/:id" element={<DashboardPage />} />
              <Route path="reports/:name" element={<ReportPage />} />
              <Route path="scenarios" element={<ScenariosPage />} />
              <Route path="scenarios/:id" element={<ScenarioPage />} />
              <Route path="import" element={<ImportPage />} />
              <Route path="unmatched" element={<UnmatchedPage />} />
              <Route path="daily" element={<DailyPage />} />
            </Route>
            <Route path="*" element={<Navigate to="/production/home" replace />} />
          </Routes>
        </Frame>
      </HelperProvider>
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
          <SessionGate app="operations">
            <Operations />
          </SessionGate>
        </ToastProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
