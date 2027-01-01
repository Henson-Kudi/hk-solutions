import { Button, CodeField, TextLink } from '@hk/client/design-system';
import type { CodeSent } from '@hk/contracts/core-api';
import { useEffect, useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import { useAuth } from '../auth-provider';
import type { SignInStep } from '../session-store';
import { codeOf, detailNumber, thrownMessage } from './problems';

export interface CodeStepProps {
  readonly identifier: string;
  readonly deviceName: string | null;
  readonly onSent: (sent: CodeSent) => void;
  readonly onStep: (step: SignInStep) => void;
}

const CODE_LENGTH = 6;

/** The code that was sent: typed, pasted or filled from the SMS. */
export function CodeStep({
  identifier,
  deviceName,
  onSent,
  onStep,
}: CodeStepProps) {
  const intl = useIntl();
  const store = useAuth();
  const t = (id: string, values?: Record<string, number>) =>
    intl.formatMessage({ id }, values);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [resent, setResent] = useState(false);
  const [waitSeconds, setWaitSeconds] = useState(0);
  const sending = useRef(false);

  useEffect(() => {
    if (waitSeconds <= 0) return;
    const timer = setTimeout(() => setWaitSeconds((left) => left - 1), 1000);
    return () => clearTimeout(timer);
  }, [waitSeconds]);

  const submit = async (typed: string) => {
    if (sending.current) return;
    if (typed.length < CODE_LENGTH) {
      setError(t('auth.code.required'));
      return;
    }
    sending.current = true;
    setBusy(true);
    setError(undefined);
    try {
      onStep(
        await store.signInWithCode({ identifier, code: typed, deviceName }),
      );
    } catch (thrown) {
      const attemptsLeft = detailNumber(thrown, 'attemptsLeft');
      setError(
        codeOf(thrown) === 'IDENTITY_OTP_INVALID' && attemptsLeft !== undefined
          ? t('auth.code.wrong', { attemptsLeft })
          : thrownMessage(intl, thrown),
      );
      setCode('');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  const resend = async () => {
    setResending(true);
    setResent(false);
    setError(undefined);
    try {
      onSent(await store.port.requestSignInCode({ identifier, channel: null }));
      setResent(true);
      setCode('');
    } catch (thrown) {
      const retryAfter = detailNumber(thrown, 'retryAfterSeconds');
      if (retryAfter !== undefined) setWaitSeconds(Math.ceil(retryAfter));
      else setError(thrownMessage(intl, thrown));
    } finally {
      setResending(false);
    }
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(code);
      }}
    >
      <CodeField
        label={t('auth.code.label')}
        length={CODE_LENGTH}
        value={code}
        onChange={(next) => {
          setCode(next);
          if (error !== undefined) setError(undefined);
        }}
        onComplete={(full) => void submit(full)}
        description={t('auth.code.hint')}
        error={error}
        autoFocus
      />
      <Button type="submit" variant="primary" block isPending={busy}>
        {t('auth.code.submit')}
      </Button>
      <p className="m-0 text-body text-ink-muted" aria-live="polite">
        {waitSeconds > 0 ? (
          t('auth.code.wait', { seconds: waitSeconds })
        ) : resent ? (
          t('auth.code.resent')
        ) : (
          <TextLink onPress={() => void resend()} isDisabled={resending}>
            {t('auth.code.resend')}
          </TextLink>
        )}
      </p>
    </form>
  );
}
