import { Frame, Icon, type IconName, Panel, type PortalSettings, Questions } from '@pmc/ui';
import { type ReactNode, useState } from 'react';
import { Navigate, Route, Routes } from 'react-router';
import { ProducerHome } from './live/home.js';
import {
  BusinessPage,
  CredentialsPage,
  DetailsPage,
  DocumentsPage,
  TeamPage,
} from './live/pages.js';
import { PayPage } from './live/pay.js';
import { QuestionPage, QuestionsPage } from './live/questions.js';
import { SettingsProvider } from './settings.js';

const PAGES: Record<string, ReactNode> = {
  pay: <PayPage />,
  business: <BusinessPage />,
  credentials: <CredentialsPage />,
  team: <TeamPage />,
  questions: <QuestionsPage />,
  documents: <DocumentsPage />,
  details: <DetailsPage />,
};
const ICONS: Record<string, IconName> = {
  home: 'home',
  pay: 'money',
  business: 'file',
  credentials: 'shield',
  documents: 'note',
  team: 'people',
  questions: 'mail',
  details: 'gear',
};

/** The producer portal itself. Live and preview both render this, so they cannot drift apart. */
export const PortalPages = ({
  settings,
  preview = false,
}: {
  readonly settings: PortalSettings;
  readonly preview?: boolean;
}) => {
  const [asking, setAsking] = useState(false);
  const pages = settings.pages.filter((page) => page.visible);
  const { email, phone } = settings.support;
  return (
    <SettingsProvider value={settings}>
      <Frame
        name={settings.brand.displayName}
        place="Producer portal"
        color={settings.brand.color}
        bare={preview}
        groups={[
          {
            links: pages.map((page) => ({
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
              className="button"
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
          <Route index element={<ProducerHome />} />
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
