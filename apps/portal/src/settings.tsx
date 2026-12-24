import type { PortalSettings } from '@pmc/ui';
import { createContext, useContext } from 'react';

const SettingsContext = createContext<PortalSettings | null>(null);
export const SettingsProvider = SettingsContext;

/** What the carrier configured. The same pages run live and in the preview, with other settings. */
export const useSettings = (): PortalSettings => {
  const settings = useContext(SettingsContext);
  if (!settings) throw new Error('The portal settings are not loaded.');
  return settings;
};

export const usePageLabel = (key: string): string =>
  useSettings().pages.find((page) => page.key === key)?.label ?? '';
