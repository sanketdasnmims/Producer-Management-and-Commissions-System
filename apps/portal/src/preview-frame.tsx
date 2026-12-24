import type { PortalSettings, PortalState } from '@pmc/ui';
import { Page, Tag, get } from '@pmc/ui';
import { useQuery } from '@tanstack/react-query';
import { type CSSProperties, useEffect, useState } from 'react';
import { PortalPages } from './portal-pages.js';

export const SETTINGS_MESSAGE = 'portal-settings';

/** What an applicant would see, laid out from the settings. Nothing here can be sent. */
const ApplicationPreview = ({ settings }: { readonly settings: PortalSettings }) => {
  const steps = settings.onboarding.steps.filter((step) => step.visible);
  return (
    <div style={{ '--accent': settings.brand.color } as CSSProperties}>
      <main className="narrow">
        <Page title={`Sell for ${settings.brand.displayName}`} lead={settings.onboarding.intro}>
          <ol className="stack">
            {steps.map((step, index) => (
              <li key={step.key} className="note stack tight">
                <div className="row between">
                  <h2>{step.label}</h2>
                  <Tag tone={index === 0 ? 'good' : 'plain'}>{index === 0 ? 'Done' : 'To do'}</Tag>
                </div>
                {step.help ? <p className="quiet">{step.help}</p> : null}
                {step.input ? (
                  <div className="field">
                    {step.input === 'YES_NO' ? (
                      <select disabled aria-label={step.label}>
                        <option>Choose</option>
                      </select>
                    ) : (
                      <input
                        disabled
                        aria-label={step.label}
                        type={step.input === 'DATE' ? 'date' : 'text'}
                      />
                    )}
                  </div>
                ) : null}
              </li>
            ))}
          </ol>
        </Page>
      </main>
    </div>
  );
};

/**
 * Runs inside the preview window. It starts from the saved draft or the live version, then follows
 * the editor as it types, so a change shows before it is even saved.
 */
export const PreviewFrame = ({
  source,
  application,
}: {
  readonly source: 'draft' | 'live';
  readonly application: boolean;
}) => {
  const [edited, setEdited] = useState<PortalSettings | null>(null);
  const { data, error } = useQuery({
    queryKey: ['/portal'],
    queryFn: () => get<PortalState>('/portal'),
  });
  useEffect(() => {
    const listen = (event: MessageEvent<{ type?: string; settings?: PortalSettings }>): void => {
      if (event.origin !== window.location.origin || event.source !== window.parent) return;
      if (event.data.type === SETTINGS_MESSAGE && event.data.settings)
        setEdited(event.data.settings);
    };
    window.addEventListener('message', listen);
    return () => window.removeEventListener('message', listen);
  }, []);
  if (error) return <p>{error.message}</p>;
  const settings = edited ?? data?.[source];
  if (!settings) return null;
  return application ? (
    <ApplicationPreview settings={settings} />
  ) : (
    <PortalPages settings={settings} preview />
  );
};
