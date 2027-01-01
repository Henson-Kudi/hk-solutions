import { SecureAccount, type PasskeyDevice } from '@hk/client/auth';
import { ApiProblem, type SecurityPort } from '@hk/client/data-client';
import { Banner, Button } from '@hk/client/design-system';
import { useEffect, useState, type ReactNode } from 'react';
import { useIntl } from 'react-intl';
import { OnboardingFrame } from './frame';

export interface SecurityGateProps {
  readonly security: SecurityPort;
  readonly passkeys?: PasskeyDevice;
  readonly topEnd?: ReactNode;
  readonly newKey?: () => string;
  /** What comes once the account has a passkey or the authenticator. */
  readonly children: ReactNode;
}

type Standing = 'checking' | 'needed' | 'secured' | 'failed';

/** True when the person has a passkey or the authenticator app on. */
async function hasStrongFactor(
  security: SecurityPort,
  signal: AbortSignal,
): Promise<boolean> {
  const [passkeys, authenticator] = await Promise.all([
    security.passkeys(signal).catch((error: unknown) => {
      // Passkeys turned off here: the authenticator decides.
      if (
        error instanceof ApiProblem &&
        error.problem.code === 'IDENTITY_PASSKEYS_OFF'
      )
        return { passkeys: [] };
      throw error;
    }),
    security.authenticatorStatus(signal),
  ]);
  return passkeys.passkeys.length > 0 || authenticator.on;
}

/**
 * The owner of a business signs in with more than a password (ADR 0095),
 * so the account is secured before the first question: core would refuse
 * the business after the form was filled in, and what was typed would be
 * lost.
 */
export function SecurityGate({
  security,
  passkeys,
  topEnd,
  newKey,
  children,
}: SecurityGateProps) {
  const intl = useIntl();
  const t = (id: string) => intl.formatMessage({ id });
  const [standing, setStanding] = useState<Standing>('checking');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const stop = new AbortController();
    setStanding('checking');
    hasStrongFactor(security, stop.signal).then(
      (secured) => setStanding(secured ? 'secured' : 'needed'),
      () => {
        if (!stop.signal.aborted) setStanding('failed');
      },
    );
    return () => stop.abort();
  }, [security, attempt]);

  if (standing === 'secured') return children;
  if (standing === 'checking') return null;
  return (
    <OnboardingFrame
      step="company"
      title={t('onboarding.security.title')}
      description={t('onboarding.security.body')}
      topEnd={topEnd}
    >
      {standing === 'failed' ? (
        <Banner tone="danger" title={t('onboarding.security.failed')} announce>
          <div className="mt-3">
            <Button onPress={() => setAttempt((n) => n + 1)}>
              {t('onboarding.retry')}
            </Button>
          </div>
        </Banner>
      ) : (
        <SecureAccount
          security={security}
          passkeys={passkeys}
          onDone={() => setStanding('secured')}
          {...(newKey === undefined ? {} : { newKey })}
        />
      )}
    </OnboardingFrame>
  );
}
