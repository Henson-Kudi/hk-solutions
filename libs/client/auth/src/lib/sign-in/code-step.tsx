import { Button, CodeField } from '@hk/client/design-system';
import type { CodeSent } from '@hk/contracts/core-api';
import { useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import { ResendLink } from '../resend-link';
import { codeOf, detailNumber, thrownMessage } from './problems';

export interface CodeStepProps {
  /** Tries the code: signs in, or verifies a sign-up. Throws core's refusal. */
  readonly verify: (code: string) => Promise<void>;
  /** Asks for a new code to the same place. */
  readonly resend: () => Promise<CodeSent>;
  readonly onSent: (sent: CodeSent) => void;
  /** The button's words; "Continue" when left out. */
  readonly submitLabel?: string;
}

const CODE_LENGTH = 6;

/** The code that was sent: typed, pasted or filled from the SMS. */
export function CodeStep({
  verify,
  resend,
  onSent,
  submitLabel,
}: CodeStepProps) {
  const intl = useIntl();
  const t = (id: string, values?: Record<string, number>) =>
    intl.formatMessage({ id }, values);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);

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
      await verify(typed);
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
        {submitLabel ?? t('auth.code.submit')}
      </Button>
      <ResendLink
        resend={resend}
        onSent={(sent) => {
          setCode('');
          setError(undefined);
          onSent(sent);
        }}
        onProblem={setError}
      />
    </form>
  );
}
