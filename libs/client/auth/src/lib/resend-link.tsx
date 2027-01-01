import { TextLink } from '@hk/client/design-system';
import type { CodeSent } from '@hk/contracts/core-api';
import { useEffect, useState } from 'react';
import { useIntl } from 'react-intl';
import { detailNumber, thrownMessage } from './sign-in/problems';

export interface ResendLinkProps {
  /** Asks core for a new code: to sign in, to finish signing up, to reset. */
  readonly resend: () => Promise<CodeSent>;
  readonly onSent: (sent: CodeSent) => void;
  /** Anything else that went wrong, for the screen to show. */
  readonly onProblem: (message: string) => void;
}

/**
 * "Send a new code", then "a new code is on its way". When core says it is
 * too soon, a countdown until it can be asked again.
 */
export function ResendLink({ resend, onSent, onProblem }: ResendLinkProps) {
  const intl = useIntl();
  const [resending, setResending] = useState(false);
  const [resent, setResent] = useState(false);
  const [waitSeconds, setWaitSeconds] = useState(0);

  useEffect(() => {
    if (waitSeconds <= 0) return;
    const timer = setTimeout(() => setWaitSeconds((left) => left - 1), 1000);
    return () => clearTimeout(timer);
  }, [waitSeconds]);

  const ask = async () => {
    setResending(true);
    setResent(false);
    try {
      onSent(await resend());
      setResent(true);
    } catch (thrown) {
      const retryAfter = detailNumber(thrown, 'retryAfterSeconds');
      if (retryAfter !== undefined) setWaitSeconds(Math.ceil(retryAfter));
      else onProblem(thrownMessage(intl, thrown));
    } finally {
      setResending(false);
    }
  };

  return (
    <p className="m-0 text-body text-ink-muted" aria-live="polite">
      {waitSeconds > 0 ? (
        intl.formatMessage({ id: 'auth.code.wait' }, { seconds: waitSeconds })
      ) : resent ? (
        intl.formatMessage({ id: 'auth.code.resent' })
      ) : (
        <TextLink onPress={() => void ask()} isDisabled={resending}>
          {intl.formatMessage({ id: 'auth.code.resend' })}
        </TextLink>
      )}
    </p>
  );
}
