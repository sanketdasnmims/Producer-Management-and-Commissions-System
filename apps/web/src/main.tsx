import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { ApplyPage } from './apply/apply.js';
import { ApiError } from './api.js';
import { HierarchyPage } from './operations/hierarchy.js';
import { DisputePage, DisputesPage, PoliciesPage, RunPage, RunsPage } from './operations/money.js';
import { ProducerPage, ProducersPage } from './operations/producers.js';
import { WorkPage } from './operations/work.js';
import { ProducerHome } from './producer/home.js';
import { BusinessPage, CredentialsPage, TeamPage } from './producer/pages.js';
import { PayPage } from './producer/pay.js';
import { QuestionPage, QuestionsPage } from './producer/questions.js';
import { SessionGate, useSession } from './session/session.js';
import { Shell, StudioLayout } from './shell.js';
import './styles.css';
import { DraftProvider } from './studio/draft.js';
import {
  ChangePage,
  ChangesPage,
  HistoryPage,
  LimitsPage,
  ProgramsPage,
  RatesPage,
  RulesPage,
} from './studio/pages.js';
import { ToastProvider } from './ui/ui.js';

const InsightsPage = lazy(async () => ({
  default: (await import('./operations/insights.js')).InsightsPage,
}));

const client = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      // Only a lost connection is worth trying again. A refusal stays a refusal.
      retry: (count, error) => error instanceof ApiError && error.status === 0 && count < 2,
    },
  },
});

const ProducerApp = () => (
  <Routes>
    <Route element={<Shell />}>
      <Route index element={<ProducerHome />} />
      <Route path="pay" element={<PayPage />} />
      <Route path="business" element={<BusinessPage />} />
      <Route path="credentials" element={<CredentialsPage />} />
      <Route path="team" element={<TeamPage />} />
      <Route path="questions" element={<QuestionsPage />} />
      <Route path="questions/:id" element={<QuestionPage />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Route>
  </Routes>
);

const CarrierApp = () => (
  <DraftProvider>
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<WorkPage />} />
        <Route path="producers" element={<ProducersPage />} />
        <Route path="producers/:id" element={<ProducerPage />} />
        <Route path="hierarchy" element={<HierarchyPage />} />
        <Route path="policies" element={<PoliciesPage />} />
        <Route path="runs" element={<RunsPage />} />
        <Route path="runs/:id" element={<RunPage />} />
        <Route path="disputes" element={<DisputesPage />} />
        <Route path="disputes/:id" element={<DisputePage />} />
        <Route
          path="insights"
          element={
            <Suspense>
              <InsightsPage />
            </Suspense>
          }
        />
        <Route path="studio" element={<StudioLayout />}>
          <Route index element={<Navigate to="rates" replace />} />
          <Route path="rates" element={<RatesPage />} />
          <Route path="rules" element={<RulesPage />} />
          <Route path="limits" element={<LimitsPage />} />
          <Route path="programs" element={<ProgramsPage />} />
          <Route path="changes" element={<ChangesPage />} />
          <Route path="changes/:id" element={<ChangePage />} />
          <Route path="history" element={<HistoryPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  </DraftProvider>
);

const Portal = () => (useSession().partyId ? <ProducerApp /> : <CarrierApp />);

const root = document.getElementById('root');
if (!root) throw new Error('The page has no root element.');
createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <BrowserRouter>
        <ToastProvider>
          <Routes>
            <Route path="/apply/:slug" element={<ApplyPage />} />
            <Route
              path="*"
              element={
                <SessionGate>
                  <Portal />
                </SessionGate>
              }
            />
          </Routes>
        </ToastProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
