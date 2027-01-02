import { AUTH_MESSAGES, AuthProvider } from '@hk/client/auth';
import {
  ClientProvider,
  DESIGN_SYSTEM_MESSAGES,
} from '@hk/client/design-system';
import { FORMS_MESSAGES } from '@hk/client/forms';
import { ONBOARDING_MESSAGES } from '@hk/client/onboarding';
import { SETTINGS_MESSAGES } from '@hk/client/settings';
import { COMMON_MESSAGES, mergeCatalogs } from '@hk/client/i18n';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { RouterProvider, type RouteObject } from 'react-router';
import { ResetPasswordPage, SignInPage, SignUpPage } from '../auth/auth-pages';
import { SettingsLayout, SettingsPage } from '../settings/settings-pages';
import { BusinessLayout } from '../business/business-layout';
import { HomePage, SectionPage } from '../business/business-pages';
import { ChooseBusinessPage, StartPage } from '../business/choose-business';
import {
  MoneyPage,
  NewBusinessPage,
  OpeningBalancesPage,
  SetupPage,
  ProductsPage,
  StartingMoneyPage,
  StartingPointPage,
} from '../onboarding/onboarding-pages';
import { NotFound, Root, SignedInOnly, SignedOutOnly } from './frame';
import { WEB_MESSAGES } from './messages';
import { ServicesProvider, type Services } from './services';

export const CATALOGS = mergeCatalogs(
  COMMON_MESSAGES,
  DESIGN_SYSTEM_MESSAGES,
  FORMS_MESSAGES,
  AUTH_MESSAGES,
  ONBOARDING_MESSAGES,
  SETTINGS_MESSAGES,
  WEB_MESSAGES,
);

/**
 * The web app's addresses (row 4.2). Signed out: sign in, sign up, reset.
 * Signed in: "/" picks a business, /businesses lists them, /new-business
 * starts one, and a business lives under /b/:businessId, one address per
 * menu section, with /b/:businessId/setup while it is being set up.
 */
export const ROUTES: RouteObject[] = [
  {
    element: <Root />,
    children: [
      {
        element: <SignedOutOnly />,
        children: [
          { path: 'sign-in', element: <SignInPage /> },
          { path: 'sign-up', element: <SignUpPage /> },
          { path: 'reset-password', element: <ResetPasswordPage /> },
        ],
      },
      {
        element: <SignedInOnly />,
        children: [
          { index: true, element: <StartPage /> },
          { path: 'businesses', element: <ChooseBusinessPage /> },
          { path: 'new-business', element: <NewBusinessPage /> },
          { path: 'b/:businessId/setup', element: <SetupPage /> },
          {
            path: 'b/:businessId/setup/start',
            element: <StartingPointPage />,
          },
          { path: 'b/:businessId/setup/money', element: <MoneyPage /> },
          {
            path: 'b/:businessId/setup/opening-balances',
            element: <OpeningBalancesPage />,
          },
          {
            path: 'b/:businessId/setup/starting-money',
            element: <StartingMoneyPage />,
          },
          {
            path: 'b/:businessId/setup/products',
            element: <ProductsPage />,
          },
          {
            path: 'b/:businessId/settings',
            element: <SettingsLayout />,
            children: [
              { index: true, element: null },
              { path: ':page', element: <SettingsPage /> },
            ],
          },
          {
            path: 'b/:businessId',
            element: <BusinessLayout />,
            children: [
              { index: true, element: <HomePage /> },
              { path: ':section', element: <SectionPage /> },
            ],
          },
        ],
      },
      { path: '*', element: <NotFound /> },
    ],
  },
];

const darkQuery = '(prefers-color-scheme: dark)';

/** The device's light or dark setting, followed as it changes. */
function useSystemTheme(): 'light' | 'dark' {
  return useSyncExternalStore(
    (changed) => {
      const media = globalThis.matchMedia?.(darkQuery);
      media?.addEventListener('change', changed);
      return () => media?.removeEventListener('change', changed);
    },
    () => (globalThis.matchMedia?.(darkQuery).matches ? 'dark' : 'light'),
    () => 'light',
  );
}

export interface AppProps {
  readonly services: Services;
  readonly queryClient: QueryClient;
  /** Made from ROUTES: a browser router, or a memory router in tests. */
  readonly router: Parameters<typeof RouterProvider>[0]['router'];
  /** The whole locale tag: "fr-CM". */
  readonly locale: string;
}

export function App({ services, queryClient, router, locale }: AppProps) {
  const theme = useSystemTheme();
  return (
    <ServicesProvider services={services}>
      <QueryClientProvider client={queryClient}>
        <AuthProvider store={services.auth}>
          <ClientProvider locale={locale} catalogs={CATALOGS} theme={theme}>
            <RouterProvider router={router} />
          </ClientProvider>
        </AuthProvider>
      </QueryClientProvider>
    </ServicesProvider>
  );
}
