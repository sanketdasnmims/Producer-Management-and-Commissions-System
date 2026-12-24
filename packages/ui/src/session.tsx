import { useQuery } from '@tanstack/react-query';
import { type ReactNode, createContext, useContext, useEffect } from 'react';
import { ApiError, get } from './api.js';
import type { Session } from './types.js';
import { words } from './format.js';
import { SignIn, rememberCarrier } from './sign-in.js';

const SessionContext = createContext<Session | null>(null);

export const useSession = (): Session => {
  const session = useContext(SessionContext);
  if (!session) throw new Error('This screen needs a signed-in person.');
  return session;
};

/** What the carrier calls each commission level. */
export const useLevelName = (): ((code: string | null | undefined) => string) => {
  const { levels } = useSession();
  return (code) => (code ? (levels[code] ?? words(code)) : '');
};

export const SessionGate = ({
  app,
  children,
}: {
  readonly app: 'portal' | 'operations';
  readonly children: ReactNode;
}) => {
  const { data, error } = useQuery({
    queryKey: ['/session'],
    queryFn: async () => {
      try {
        return await get<Session>('/session');
      } catch (failure) {
        if (failure instanceof ApiError && failure.status === 401) return null;
        throw failure;
      }
    },
  });
  const slug = data?.tenant.slug;
  useEffect(() => {
    if (slug) rememberCarrier(slug);
  }, [slug]);
  if (error) return <main>{error.message}</main>;
  if (data === undefined) return null;
  return data ? <SessionContext value={data}>{children}</SessionContext> : <SignIn app={app} />;
};
