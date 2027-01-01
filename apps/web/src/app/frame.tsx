import { SecureAccount, useAuth, useSession } from '@hk/client/auth';
import {
  ActionMenu,
  Avatar,
  Banner,
  Button,
  PlainLayout,
} from '@hk/client/design-system';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, type ReactNode } from 'react';
import { useIntl } from 'react-intl';
import { RouterProvider as AriaRouterProvider } from 'react-aria-components';
import {
  Navigate,
  Outlet,
  useHref,
  useLocation,
  useNavigate,
  type NavigateOptions,
} from 'react-router';
import { useServices } from './services';

/** What a redirect to sign-in carries, to come back and to say why. */
export interface SignInState {
  readonly from?: string;
  readonly notice?: string;
}

/**
 * The root of every route: links of the design system (SideNav, Link,
 * BusinessList) move through the router, without a page load; and when
 * the session ends, whatever was cached for it goes.
 */
export function Root() {
  const navigate = useNavigate();
  return (
    <AriaRouterProvider
      navigate={(path, options) =>
        void navigate(path, options as NavigateOptions | undefined)
      }
      useHref={useHref}
    >
      <ForgetOnSignOut />
      <Outlet />
    </AriaRouterProvider>
  );
}

function ForgetOnSignOut() {
  const session = useSession();
  const queries = useQueryClient();
  const user = session.status === 'signed_in' ? session.userId : null;
  const previous = useRef(user);
  useEffect(() => {
    // Another person, or nobody: nothing of the last one may show.
    if (previous.current !== null && previous.current !== user) queries.clear();
    previous.current = user;
  }, [user, queries]);
  return null;
}

/** While the session starts: a page with nothing in it to act on. */
export function Starting({
  retrying = false,
}: {
  readonly retrying?: boolean;
}) {
  const intl = useIntl();
  return (
    <PlainLayout
      title={intl.formatMessage({
        id: retrying ? 'web.starting.retrying' : 'web.starting',
      })}
    />
  );
}

/** The sign-in, sign-up and reset pages: only for someone signed out. */
export function SignedOutOnly() {
  const session = useSession();
  const location = useLocation();
  if (session.status === 'starting')
    return <Starting retrying={session.retrying} />;
  if (session.status === 'signed_in') {
    const from = (location.state as SignInState | null)?.from;
    return <Navigate to={from ?? '/'} replace />;
  }
  return <Outlet />;
}

/**
 * Every other page: for someone signed in. A session that may only set up
 * a strong factor (ADR 0094) goes no further than saying so.
 */
export function SignedInOnly() {
  const intl = useIntl();
  const session = useSession();
  const location = useLocation();
  if (session.status === 'starting')
    return <Starting retrying={session.retrying} />;
  if (session.status === 'signed_out') {
    const state: SignInState = {
      from: `${location.pathname}${location.search}`,
      notice:
        session.reason === 'ended'
          ? intl.formatMessage({ id: 'web.signedOut.ended' })
          : undefined,
    };
    return <Navigate to="/sign-in" replace state={state} />;
  }
  if (session.setupRequired) return <SetupRequired />;
  return <Outlet />;
}

/**
 * A passkey or the authenticator app first (ADR 0094, ADR 0095): for a
 * session that may only set one up, and for an owner about to open their
 * first business. Once one is on, the session is a full one again, on the
 * next request: nothing to refresh, and whatever was refused is asked again.
 */
function SetupRequired() {
  const intl = useIntl();
  const auth = useAuth();
  const queries = useQueryClient();
  const { security, passkeys } = useServices();
  return (
    <PlainLayout
      title={intl.formatMessage({ id: 'web.setup.title' })}
      description={intl.formatMessage({ id: 'web.setup.body' })}
      topBarEnd={<AccountMenu />}
    >
      <SecureAccount
        security={security}
        passkeys={passkeys}
        onDone={() => {
          auth.setSetupRequired(false);
          void queries.invalidateQueries();
        }}
      />
    </PlainLayout>
  );
}

/**
 * The person's menu at the end of the top bar. Signing out ends the
 * session on the server; the routes then go to sign-in on their own.
 */
export function AccountMenu({
  showBusinesses = false,
}: {
  readonly showBusinesses?: boolean;
}) {
  const intl = useIntl();
  const auth = useAuth();
  const navigate = useNavigate();
  return (
    <ActionMenu
      label={intl.formatMessage({ id: 'web.account.label' })}
      trigger={<Avatar />}
      items={[
        ...(showBusinesses
          ? [
              {
                id: 'businesses',
                label: intl.formatMessage({ id: 'web.account.businesses' }),
              },
            ]
          : []),
        {
          id: 'sign-out',
          label: intl.formatMessage({ id: 'web.account.signOut' }),
        },
      ]}
      onAction={(id) => {
        if (id === 'businesses') void navigate('/businesses');
        if (id === 'sign-out') void auth.signOut();
      }}
    />
  );
}

/** A load that failed: what to do, and the way to try again. */
export function LoadFailed({ onRetry }: { readonly onRetry: () => void }) {
  const intl = useIntl();
  return (
    <Banner
      tone="danger"
      title={intl.formatMessage({ id: 'web.loadFailed.title' })}
    >
      <p className="m-0">{intl.formatMessage({ id: 'web.loadFailed.body' })}</p>
      <div className="mt-3">
        <Button size="sm" onPress={onRetry}>
          {intl.formatMessage({ id: 'web.loadFailed.retry' })}
        </Button>
      </div>
    </Banner>
  );
}

/** A whole page that failed to load, outside a business. */
export function LoadFailedPage({ onRetry }: { readonly onRetry: () => void }) {
  const intl = useIntl();
  return (
    <PlainLayout
      title={intl.formatMessage({ id: 'web.loadFailed.title' })}
      description={intl.formatMessage({ id: 'web.loadFailed.body' })}
      topBarEnd={<AccountMenu />}
    >
      <div>
        <Button variant="primary" onPress={onRetry}>
          {intl.formatMessage({ id: 'web.loadFailed.retry' })}
        </Button>
      </div>
    </PlainLayout>
  );
}

export function NotFound({ children }: { readonly children?: ReactNode }) {
  const intl = useIntl();
  const navigate = useNavigate();
  return (
    <PlainLayout
      title={intl.formatMessage({ id: 'web.notFound.title' })}
      description={intl.formatMessage({ id: 'web.notFound.body' })}
    >
      {children}
      <div>
        <Button variant="primary" onPress={() => void navigate('/')}>
          {intl.formatMessage({ id: 'web.notFound.back' })}
        </Button>
      </div>
    </PlainLayout>
  );
}
