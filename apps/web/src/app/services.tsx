import {
  SessionStore,
  browserPasskeyDevice,
  browserSessionSync,
  httpAuthPort,
  type PasskeyDevice,
} from '@hk/client/auth';
import {
  createApiClient,
  createTransport,
  httpChart,
  httpBilling,
  httpLedger,
  httpCore,
  httpOnboarding,
  httpSecurity,
  type ChartPort,
  type BillingPort,
  type LedgerPort,
  type CorePort,
  type OnboardingPort,
  type SecurityPort,
} from '@hk/client/data-client';
import { createContext, useContext, type ReactNode } from 'react';

/** Where the app keeps small choices: the last business, a branch. */
export interface ChoiceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/**
 * What the screens talk to. The browser gets the real ones over the
 * gateway; the tests give fakes (FakeAuth, FakeCore, FakeSecurity,
 * FakeOnboarding, FakeChart), so every screen runs
 * without a server.
 */
export interface Services {
  readonly auth: SessionStore;
  readonly core: CorePort;
  /** The person's passkeys, authenticator and step-ups. */
  readonly security: SecurityPort;
  /** Starting a business and setting it up. */
  readonly onboarding: OnboardingPort;
  /** The business's chart of accounts: its tills, banks and wallets. */
  readonly chart: ChartPort;
  /** The business's ledger, for its starting money. */
  readonly ledger: LedgerPort;
  /** What the business may choose of HK's products, and their price. */
  readonly billing: BillingPort;
  readonly passkeys?: PasskeyDevice;
  readonly storage: ChoiceStorage | null;
}

const ServicesContext = createContext<Services | null>(null);

export function ServicesProvider({
  services,
  children,
}: {
  readonly services: Services;
  readonly children: ReactNode;
}) {
  return (
    <ServicesContext.Provider value={services}>
      {children}
    </ServicesContext.Provider>
  );
}

export function useServices(): Services {
  const services = useContext(ServicesContext);
  if (services === null)
    throw new Error('useServices needs a ServicesProvider above it');
  return services;
}

function browserStorage(): ChoiceStorage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    // Storage turned off: the app still works, it just forgets.
    return null;
  }
}

/**
 * The browser's services: one transport to the gateway on the page's own
 * origin (the dev server sends /v1 on to it), the session shared between
 * tabs, and core as the signed-in person.
 */
export function browserServices(): Services {
  const transport = createTransport({ baseUrl: '' });
  const auth = new SessionStore({
    port: httpAuthPort(transport),
    sync: browserSessionSync(),
  });
  const client = createApiClient({ transport, session: auth });
  return {
    auth,
    core: httpCore(client),
    security: httpSecurity(client),
    onboarding: httpOnboarding(client),
    chart: httpChart(client),
    ledger: httpLedger(client),
    billing: httpBilling(client),
    passkeys: browserPasskeyDevice(),
    storage: browserStorage(),
  };
}
