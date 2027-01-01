import {
  ResetPasswordScreen,
  SignInScreen,
  SignUpScreen,
} from '@hk/client/auth';
import { useIntl } from 'react-intl';
import { useLocation, useNavigate } from 'react-router';
import { SERVED_COUNTRIES, defaultCountry } from '../app/countries';
import type { SignInState } from '../app/frame';
import { useServices } from '../app/services';

/**
 * Where the terms and the privacy notice will be. The marketing site
 * (row 4.5) publishes them; until then these lead to "not found".
 */
export const LEGAL = { terms: '/legal/terms', privacy: '/legal/privacy' };

interface ResetState {
  readonly identifier?: string;
}

/**
 * The auth screens of @hk/client/auth, put on routes. Each changes the
 * session itself; the routes follow it (SignedOutOnly), so a screen only
 * says where to go for the links between them.
 */
export function SignInPage() {
  const { passkeys } = useServices();
  const navigate = useNavigate();
  const location = useLocation();
  const state = location.state as SignInState | null;
  return (
    <SignInScreen
      defaultCountry={defaultCountry()}
      preferredCountries={SERVED_COUNTRIES}
      passkeyDevice={passkeys}
      notice={state?.notice}
      onForgotPassword={(identifier) =>
        void navigate('/reset-password', {
          state: { identifier } satisfies ResetState,
        })
      }
      onCreateAccount={() => void navigate('/sign-up')}
    />
  );
}

export function SignUpPage() {
  const navigate = useNavigate();
  return (
    <SignUpScreen
      defaultCountry={defaultCountry()}
      preferredCountries={SERVED_COUNTRIES}
      termsHref={LEGAL.terms}
      privacyHref={LEGAL.privacy}
      onSignIn={() => void navigate('/sign-in')}
    />
  );
}

export function ResetPasswordPage() {
  const intl = useIntl();
  const navigate = useNavigate();
  const location = useLocation();
  const state = location.state as ResetState | null;
  return (
    <ResetPasswordScreen
      identifier={state?.identifier}
      defaultCountry={defaultCountry()}
      preferredCountries={SERVED_COUNTRIES}
      onBack={() => void navigate('/sign-in')}
      onReset={() =>
        void navigate('/sign-in', {
          replace: true,
          state: {
            notice: intl.formatMessage({ id: 'auth.reset.done' }),
          } satisfies SignInState,
        })
      }
    />
  );
}
