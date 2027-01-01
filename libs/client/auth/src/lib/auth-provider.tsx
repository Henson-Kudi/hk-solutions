import {
  createContext,
  useContext,
  useEffect,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import type { SessionState, SessionStore } from './session-store';

const AuthContext = createContext<SessionStore | null>(null);

export interface AuthProviderProps {
  /** Made once by the app, with its port: the real one, or the fake. */
  readonly store: SessionStore;
  readonly children: ReactNode;
}

/** Gives the screens below it the session, and starts it. */
export function AuthProvider({ store, children }: AuthProviderProps) {
  useEffect(() => {
    // Once per store: a second call, as StrictMode makes, does nothing.
    void store.start();
  }, [store]);
  return <AuthContext.Provider value={store}>{children}</AuthContext.Provider>;
}

/** The session store: to sign in and out, and the port for the rest. */
export function useAuth(): SessionStore {
  const store = useContext(AuthContext);
  if (!store) throw new Error('useAuth needs an AuthProvider above it');
  return store;
}

/** The session's state, drawn again whenever it changes. */
export function useSession(): SessionState {
  const store = useAuth();
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}
