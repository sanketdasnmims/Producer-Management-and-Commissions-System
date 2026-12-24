import { useQuery } from '@tanstack/react-query';
import { type ReactNode, createContext, useContext } from 'react';
import { ApiError, get } from '../api.js';
import type { Session } from '../types.js';
import { SignIn } from './sign-in.js';

const SessionContext = createContext<Session | null>(null);

export const useSession = (): Session => {
  const session = useContext(SessionContext);
  if (!session) throw new Error('This screen needs a signed-in person.');
  return session;
};

export const useCan = (): ((permission: string) => boolean) => {
  const { permissions } = useSession();
  return (permission) => permissions.includes(permission);
};

export const SessionGate = ({ children }: { readonly children: ReactNode }) => {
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
  if (error) return <main>{error.message}</main>;
  if (data === undefined) return null;
  return data ? <SessionContext value={data}>{children}</SessionContext> : <SignIn />;
};
