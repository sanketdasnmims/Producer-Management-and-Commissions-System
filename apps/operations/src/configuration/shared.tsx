import { addMonths } from '@pmc/domain';
import { Load, Page, useSession, type Change, type Configuration } from '@pmc/ui';
import type { ReactNode } from 'react';
import { Tray, useDraft } from './draft.js';

export const useNextMonth = (): string => addMonths(`${useSession().today.slice(0, 7)}-01`, 1);

/** A configuration page: the current setup, and the tray of changes that are not live yet. */
export const Setup = ({
  title,
  lead,
  actions,
  children,
}: {
  /** Left out when the page inside writes its own heading. */
  readonly title?: string;
  readonly lead?: string;
  readonly actions?: ReactNode;
  readonly children: (config: Configuration) => ReactNode;
}) => (
  <Load<Configuration> path="/configuration">
    {(config) => (
      <>
        {title ? (
          <Page title={title} lead={lead} actions={actions}>
            {children(config)}
          </Page>
        ) : (
          children(config)
        )}
        <Tray />
      </>
    )}
  </Load>
);

export const EditButton = ({
  anchor,
  change,
  children,
}: {
  readonly anchor: string;
  readonly change: Change;
  readonly children: ReactNode;
}) => {
  const { edit } = useDraft();
  return (
    <button type="button" className="button" data-agent={anchor} onClick={() => edit(change)}>
      {children}
    </button>
  );
};
