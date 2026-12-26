import { createContext, useContext } from 'react';

export type HelperMode = 'ASK' | 'WORK' | 'SET';

/** Lets any page hand a piece of work to the panel. */
const HelperContext = createContext<(key: string) => void>(() => undefined);
export const HelperProvider = HelperContext.Provider;
export const useWorkOn = (): ((key: string) => void) => useContext(HelperContext);
