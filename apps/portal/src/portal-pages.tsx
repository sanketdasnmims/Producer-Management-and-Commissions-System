import {
  Frame,
  Icon,
  type IconName,
  Panel,
  type PortalSettings,
  Questions,
  useSession,
} from '@pmc/ui';
import { type ReactNode, useState } from 'react';
import { Navigate, Route, Routes } from 'react-router';
import { ContractPage } from './live/contract.js';
import { ProducerHome } from './live/home.js';
import {
  BusinessPage,
  CredentialsPage,
  DetailsPage,
  DocumentsPage,
  TeamPage,
} from './live/pages.js';
import { EarningsPage, ProgressPage } from './live/progress.js';
import { PayPage } from './live/pay.js';
import { QuestionPage, QuestionsPage } from './live/questions.js';
import { SettingsProvider } from './settings.js';

const PAGES: Record<string, ReactNode> = {
  pay: <PayPage />,
  business: <BusinessPage />,
  credentials: <CredentialsPage />,
  contract: <ContractPage />,
  team: <TeamPage />,
  progress: <ProgressPage />,
  earnings: <EarningsPage />,
  questions: <QuestionsPage />,
  documents: <DocumentsPage />,
  details: <DetailsPage />,
};
const ICONS: Record<string, IconName> = {
  home: 'home',
  pay: 'money',
  business: 'file',
  credentials: 'shield',
  contract: 'plan',
  documents: 'note',
  team: 'people',
  progress: 'chart',
  earnings: 'scale',
  questions: 'mail',
  details: 'gear',
};

/** Once a contract has ended, a producer keeps what is about their money and papers. */
const AFTER_ENDING = new Set(['home', 'pay', 'documents', 'questions', 'details']);

/** The producer portal itself. Live and preview both render this, so they cannot drift apart. */
export const PortalPages = ({
  settings,
  preview = false,
}: {
  readonly settings: PortalSettings;
  readonly preview?: boolean;
}) => {
  const [asking, setAsking] = useState(false);
  const { partyStatus } = useSession();
  const ended = partyStatus === 'TERMINATED';
  const pages = settings.pages.filter((page) =>
    ended ? AFTER_ENDING.has(page.key) : page.visible,
  );
  const { email, phone } = settings.support;
  return (
    <SettingsProvider value={settings}>
      <Frame
        name={settings.brand.displayName}
        logo={settings.brand.logo}
        place="Producer portal"
        color={settings.brand.color}
        bare={preview}
        groups={[
          {
            links: pages
              .filter((page) => !(ended && page.key === 'home'))
              .map((page) => ({
                to: page.key === 'home' ? '/' : `/${page.key}`,
                label: page.label,
                ...(ICONS[page.key] ? { icon: ICONS[page.key] as IconName } : {}),
              })),
          },
        ]}
        tools={
          settings.assistant.enabled ? (
            <button
              type="button"
              className="button text"
              aria-expanded={asking}
              onClick={() => setAsking(!asking)}
            >
              <Icon name="spark" />
              Ask AI
            </button>
          ) : null
        }
        panel={
          asking && settings.assistant.enabled ? (
            <Panel title="Assistant" close={() => setAsking(false)}>
              <Questions
                intro="Ask about your pay, advances, bonus or where you can sell."
                ideas={settings.assistant.suggestions}
              />
            </Panel>
          ) : null
        }
      >
        <Routes>
          <Route index element={ended ? <Navigate to="/pay" replace /> : <ProducerHome />} />
          {pages
            .filter((page) => page.key !== 'home')
            .map((page) => (
              <Route key={page.key} path={page.key} element={PAGES[page.key]} />
            ))}
          <Route path="questions/:id" element={<QuestionPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        {email || phone ? (
          <p className="quiet small" style={{ marginTop: '3rem' }}>
            Need help? {[email, phone].filter(Boolean).join(' or ')}
          </p>
        ) : null}
      </Frame>
    </SettingsProvider>
  );
};
