import {
  AuthLayout,
  BackIcon,
  Destination,
  TextLink,
  type CountryCode,
} from '@hk/client/design-system';
import type { CodeSent } from '@hk/contracts/core-api';
import { useState } from 'react';
import { useIntl } from 'react-intl';
import type { PasskeyDevice } from '../passkey-device';
import type { SecondStep, SignInStep } from '../session-store';
import { CodeStep } from './code-step';
import { SecondStepForm } from './second-step';
import type { IdentifierKind } from '../identifier-field';
import { useAuth } from '../auth-provider';
import { StartStep } from './start-step';

/** Where the last choice of phone or email is kept on this device. */
export const SIGN_IN_KIND_KEY = 'hk.sign-in.kind';

/** The part of Storage the screen uses: localStorage, or a stand-in. */
export type KindStorage = Pick<Storage, 'getItem' | 'setItem'>;

export interface SignInScreenProps {
  /** Where the phone field's picker starts: the app's choice, from its packs. */
  readonly defaultCountry?: CountryCode;
  /** Shown first in the picker: the countries the app serves. */
  readonly preferredCountries?: readonly CountryCode[];
  /** The device's passkeys. Left out, or unavailable, the button is hidden. */
  readonly passkeyDevice?: PasskeyDevice;
  /** What the person calls this device, as sessions list it. */
  readonly deviceName?: string | null;
  /** "Forgot it?": gets what the person typed, to start the reset with. */
  readonly onForgotPassword: (identifier: string) => void;
  readonly onCreateAccount: () => void;
  /**
   * Signed in. The session has changed already, so an app that routes on
   * useSession needs nothing here.
   */
  readonly onSignedIn?: (outcome: 'signed_in' | 'setup_required') => void;
  /** Where phone or email is remembered; localStorage when left out. */
  readonly storage?: KindStorage | null;
  /** Shown above the form when the screen opens: "Your password is changed." */
  readonly notice?: string;
}

type Step =
  | { readonly at: 'start'; readonly notice?: string }
  | {
      readonly at: 'code';
      readonly identifier: string;
      readonly sent: CodeSent;
    }
  | { readonly at: 'second'; readonly secondStep: SecondStep };

const browserStorage = (): KindStorage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    // Storage can be refused (a private window, a policy): nothing is kept.
    return null;
  }
};

function rememberedKind(storage: KindStorage | null): IdentifierKind {
  try {
    return storage?.getItem(SIGN_IN_KIND_KEY) === 'email' ? 'email' : 'phone';
  } catch {
    return 'phone';
  }
}

/**
 * Signing in (ADR 0132): with a passkey, a password, or a code sent to the
 * phone or email, then the authenticator's code for a person who has one.
 * It talks to the session store from useAuth, under an AuthProvider.
 *
 * Phone or email is remembered on this device; the phone number or email
 * itself is not.
 */
export function SignInScreen({
  defaultCountry,
  preferredCountries,
  passkeyDevice,
  deviceName = null,
  onForgotPassword,
  onCreateAccount,
  onSignedIn,
  storage,
  notice,
}: SignInScreenProps) {
  const intl = useIntl();
  const auth = useAuth();
  const t = (id: string) => intl.formatMessage({ id });
  const [store] = useState(() =>
    storage === undefined ? browserStorage() : storage,
  );
  const [kind, setKind] = useState<IdentifierKind>(() => rememberedKind(store));
  const [step, setStep] = useState<Step>({ at: 'start', notice });

  const chooseKind = (next: IdentifierKind) => {
    setKind(next);
    try {
      store?.setItem(SIGN_IN_KIND_KEY, next);
    } catch {
      // Not kept: the choice still holds until the page closes.
    }
  };

  const advance = (next: SignInStep) => {
    if (next.outcome === 'second_step')
      setStep({ at: 'second', secondStep: next.secondStep });
    else onSignedIn?.(next.outcome);
  };

  const backToStart = (notice?: string) => setStep({ at: 'start', notice });
  const back = (label: string) => (
    <TextLink onPress={() => backToStart()}>
      <span className="inline-flex items-center gap-1.5">
        <BackIcon className="size-4" />
        {label}
      </span>
    </TextLink>
  );

  const layout = {
    panelTitle: t('auth.panel.title'),
    panelText: t('auth.panel.text'),
    panelFoot: (
      <p className="m-0 max-w-sm text-body text-ink-inverse-muted">
        {t('auth.panel.offline')}
      </p>
    ),
  };

  if (step.at === 'code') {
    const sentBy =
      step.sent.kind === 'email'
        ? 'auth.code.sentEmail'
        : step.sent.channel === 'whatsapp'
          ? 'auth.code.sentWhatsapp'
          : 'auth.code.sentSms';
    return (
      <AuthLayout
        {...layout}
        title={t('auth.code.title')}
        description={intl.formatMessage(
          { id: sentBy },
          { destination: <Destination>{step.sent.destination}</Destination> },
        )}
        back={back(t('auth.code.back'))}
      >
        <CodeStep
          verify={async (code) =>
            advance(
              await auth.signInWithCode({
                identifier: step.identifier,
                code,
                deviceName,
              }),
            )
          }
          resend={() =>
            auth.port.requestSignInCode({
              identifier: step.identifier,
              channel: null,
            })
          }
          onSent={(sent) => setStep({ ...step, sent })}
        />
      </AuthLayout>
    );
  }

  if (step.at === 'second')
    return (
      <AuthLayout
        {...layout}
        title={t('auth.second.title')}
        back={back(t('auth.second.back'))}
      >
        <SecondStepForm
          secondStep={step.secondStep}
          onStep={advance}
          onExpired={() =>
            backToStart(t('problem.IDENTITY_SECOND_STEP_EXPIRED'))
          }
        />
      </AuthLayout>
    );

  return (
    <AuthLayout {...layout} title={t('auth.signIn.title')}>
      <StartStep
        kind={kind}
        onKind={chooseKind}
        defaultCountry={defaultCountry}
        preferredCountries={preferredCountries}
        passkeyDevice={passkeyDevice}
        deviceName={deviceName}
        notice={step.notice}
        onForgotPassword={onForgotPassword}
        onCreateAccount={onCreateAccount}
        onCodeSent={(identifier, sent) =>
          setStep({ at: 'code', identifier, sent })
        }
        onStep={advance}
      />
    </AuthLayout>
  );
}
