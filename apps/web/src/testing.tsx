import { FakeAuth, SessionStore, type FakeAccount } from '@hk/client/auth';
import {
  FakeBilling,
  FakeChart,
  FakeLedger,
  FakeCore,
  FakeOnboarding,
  fakeChartFromTemplate,
  FakeSecurity,
  type FakeBusiness,
  type FakeOnboardingOptions,
  type FakeSecurityOptions,
} from '@hk/client/data-client';
import type {
  BranchView,
  EntitlementView,
  MyBusiness,
  OfferView,
} from '@hk/contracts/core-api';
import { aePack } from '@hk/country-packs/ae';
import { cmPack } from '@hk/country-packs/cm';
import type { CountryPack } from '@hk/country-packs/kernel';
import { render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter } from 'react-router';
import { App, ROUTES } from './app/app';
import type { ChoiceStorage } from './app/services';
import { createQueryClient } from './business/queries';

// Every value is made up; the numbers are in ranges Cameroon uses.
export const PASSWORD = 'Harbour73-green'; // gitleaks:allow (made up for the tests)

export const ADA: FakeAccount = {
  name: 'Ada Example',
  identifier: '+237671234567',
  password: PASSWORD,
};

export const SETUP_FIRST: FakeAccount = {
  name: 'Bea Example',
  identifier: '+237671234568',
  password: PASSWORD,
  setupRequired: true,
};

export const PORT_ID = '01940000-0000-7000-8000-000000000001';
export const ATELIER_ID = '01940000-0000-7000-8000-000000000002';
export const MAIN_ID = '01940000-0000-7000-8000-00000000000a';
export const SECOND_ID = '01940000-0000-7000-8000-00000000000b';

export const branch = (id: string, name: string): BranchView => ({
  id,
  name,
  code: name.slice(0, 3).toUpperCase(),
  isMain: id === MAIN_ID,
  status: 'active',
  createdAt: '2027-01-01T08:00:00.000Z',
});

export const entitlement = (
  product: EntitlementView['product'],
  standing: EntitlementView['standing'] = 'ACTIVE',
): EntitlementView => ({
  product,
  standing,
  endsAt: product === 'core' ? null : '2027-01-31T00:00:00.000Z',
  nextChangeAt: null,
  included: {},
});

/** A business in the country of `pack`, with its currency. */
const business = (
  businessId: string,
  name: string,
  pack: CountryPack,
): MyBusiness => ({
  businessId,
  tenantId: '01940000-0000-7000-8000-000000000009',
  name,
  country: pack.code,
  currency: pack.currencies.functional[0] ?? '',
  status: 'ACTIVE',
  isOwner: true,
  roleKey: 'owner',
});

/** Ada owns it: every section, branches Douala and Yaoundé, Accounting on. */
export const PORT: FakeBusiness = {
  business: business(PORT_ID, 'Boutique du Port', cmPack),
  access: {
    isOwner: true,
    roleKey: 'owner',
    permissions: [],
    branchIds: null,
    homeFocus: 'owner',
  },
  entitlements: [entitlement('core'), entitlement('accounting', 'TRIAL')],
  branches: [branch(MAIN_ID, 'Douala'), branch(SECOND_ID, 'Yaoundé')],
};

/** Ada is its cashier in one branch: contacts only. */
export const ATELIER: FakeBusiness = {
  business: {
    ...business(ATELIER_ID, 'Atelier Example', aePack),
    isOwner: false,
    roleKey: 'cashier',
  },
  access: {
    isOwner: false,
    roleKey: 'cashier',
    permissions: ['contacts:view'],
    branchIds: [MAIN_ID],
    homeFocus: null,
  },
  entitlements: [entitlement('core')],
  branches: [branch(MAIN_ID, 'Dubai')],
};

/**
 * What each country's businesses are offered, with invented prices: the
 * tests' own, as core's test price books are.
 */
export const OFFERS: ReadonlyMap<string, OfferView> = new Map<
  string,
  OfferView
>([
  [
    cmPack.code,
    {
      currency: 'XAF',
      base: { monthly: '5000', included: { users: 2, branches: 1 } },
      products: [
        { key: 'sales', status: 'AVAILABLE', monthly: '10000', included: {} },
        {
          key: 'purchases',
          status: 'AVAILABLE',
          monthly: '6000',
          included: {},
        },
        {
          key: 'inventory',
          status: 'AVAILABLE',
          monthly: '8000',
          included: { warehouses: 1 },
        },
        {
          key: 'pos',
          status: 'AVAILABLE',
          monthly: '7000',
          included: { users: 1 },
        },
        { key: 'hr', status: 'AVAILABLE', monthly: '6000', included: {} },
      ],
      bundles: [
        {
          key: 'retail',
          products: ['sales', 'inventory', 'pos'],
          discountPercent: '10',
        },
      ],
      meters: {},
      yearlyMonthsCharged: 10,
      trialDays: 30,
    },
  ],
  [
    aePack.code,
    {
      currency: 'AED',
      base: { monthly: '49.00', included: { users: 2 } },
      products: [
        {
          key: 'accounting',
          status: 'AVAILABLE',
          monthly: '79.99',
          included: {},
        },
        { key: 'sales', status: 'AVAILABLE', monthly: '99.50', included: {} },
      ],
      bundles: [
        {
          key: 'books',
          products: ['sales', 'accounting'],
          discountPercent: '12.5',
        },
      ],
      meters: {},
      yearlyMonthsCharged: 10,
      trialDays: 14,
    },
  ],
]);

export function memoryStorage(
  start: Record<string, string> = {},
): ChoiceStorage & { readonly items: Record<string, string> } {
  const items: Record<string, string> = { ...start };
  return {
    items,
    getItem: (key) => items[key] ?? null,
    setItem: (key, value) => {
      items[key] = value;
    },
    removeItem: (key) => {
      delete items[key];
    },
  };
}

export interface RenderAppOptions {
  readonly path?: string;
  readonly businesses?: readonly FakeBusiness[];
  /** Signed in as this account before the first screen. */
  readonly signedInAs?: FakeAccount;
  readonly storage?: ReturnType<typeof memoryStorage>;
  readonly locale?: string;
  /** How core answers the person's security calls: a step-up, passkeys off. */
  readonly security?: FakeSecurityOptions;
  /** How core answers starting a business: a number another one has. */
  readonly onboarding?: FakeOnboardingOptions;
  /** The person has a passkey already: onboarding goes straight on. */
  readonly secured?: boolean;
}

/**
 * The whole app on fakes: FakeAuth behind the real session store, FakeCore,
 * a memory router at `path`.
 */
export async function renderApp(options: RenderAppOptions = {}) {
  const auth = new FakeAuth({ accounts: [ADA, SETUP_FIRST] });
  const store = new SessionStore({ port: auth, askMs: 1 });
  await store.start();
  if (options.signedInAs !== undefined)
    await store.signInWithPassword({
      identifier: options.signedInAs.identifier,
      password: PASSWORD,
    });
  const core = new FakeCore(options.businesses ?? [PORT]);
  const security = new FakeSecurity(options.security);
  if (options.secured === true)
    security.passkeyList.push({
      id: '01940000-0000-7000-8000-0000000000aa',
      name: 'Laptop',
      createdAt: '2027-01-01T08:00:00.000Z',
      lastUsedAt: null,
      multiDevice: true,
      backedUp: true,
    });
  const onboarding = new FakeOnboarding(core, options.onboarding);
  // A business's chart is its country's first template, as core makes it.
  const packs = [cmPack, aePack];
  const chart = new FakeChart({
    chartFor: (businessId) => {
      const country = core.held(businessId)?.business.country;
      const pack = packs.find((one) => one.code === country);
      return pack === undefined
        ? undefined
        : fakeChartFromTemplate(pack.chart.templates[0]?.accounts ?? []);
    },
  });
  const ledger = new FakeLedger();
  const billing = new FakeBilling((businessId) => {
    const country = core.held(businessId)?.business.country;
    return country === undefined ? undefined : OFFERS.get(country);
  });
  const storage = options.storage ?? memoryStorage();
  const router = createMemoryRouter(ROUTES, {
    initialEntries: [options.path ?? '/'],
  });
  const user = userEvent.setup();
  render(
    <App
      services={{
        auth: store,
        core,
        security,
        onboarding,
        chart,
        ledger,
        billing,
        storage,
      }}
      queryClient={createQueryClient()}
      router={router}
      locale={options.locale ?? 'en'}
    />,
  );
  return {
    auth,
    store,
    core,
    security,
    onboarding,
    chart,
    ledger,
    billing,
    storage,
    router,
    user,
  };
}
