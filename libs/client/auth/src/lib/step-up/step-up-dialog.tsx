import {
  Button,
  CodeField,
  Dialog,
  TextField,
  TextLink,
} from '@hk/client/design-system';
import type { SecurityPort } from '@hk/client/data-client';
import type {
  StepUpStarted,
  VerifyStepUpRequest,
} from '@hk/contracts/core-api';
import { useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import { PasskeyCancelled, type PasskeyDevice } from '../passkey-device';
import { codeOf, detailNumber, thrownMessage } from '../sign-in/problems';

type PasskeyProof = Extract<VerifyStepUpRequest, { factor: 'passkey' }>;

export interface StepUpDialogProps {
  /** What core answered when the step-up was started. */
  readonly started: StepUpStarted;
  readonly security: Pick<SecurityPort, 'verifyStepUp'>;
  /** Needed when core asks for a passkey. */
  readonly passkeys?: PasskeyDevice;
  /** Proved: the token the request is sent again with. */
  readonly onGranted: (token: string) => void;
  /** Closed, or its time ran out: the action is not done. */
  readonly onCancel: () => void;
}

/**
 * "Confirm it's you", before an action that needs it (ADR 0086): the
 * factor core chose, strongest first. It shows core's own summary of what
 * will happen, never words of its own. A wrong answer says how many are
 * left; too many, or too late, and the person starts the action again.
 */
export function StepUpDialog({
  started,
  security,
  passkeys,
  onGranted,
  onCancel,
}: StepUpDialogProps) {
  const intl = useIntl();
  const t = (id: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id }, values);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  /** For the authenticator: a backup code instead of the app's. */
  const [backup, setBackup] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const sending = useRef(false);
  const { factor } = started;

  const prove = async (request: VerifyStepUpRequest) => {
    if (sending.current || over) return;
    sending.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const granted = await security.verifyStepUp(started.stepUpId, request);
      onGranted(granted.token);
    } catch (thrown) {
      const refusal = codeOf(thrown);
      if (refusal === 'IDENTITY_STEP_UP_PROOF_INVALID') {
        const left = detailNumber(thrown, 'answersLeft');
        setError(
          left === undefined
            ? t('auth.stepUp.wrong')
            : t('auth.stepUp.wrongLeft', { left }),
        );
      } else if (
        refusal === 'IDENTITY_STEP_UP_EXPIRED' ||
        refusal === 'IDENTITY_STEP_UP_LOCKED'
      ) {
        setOver(true);
        setError(thrownMessage(intl, thrown));
      } else {
        setError(thrownMessage(intl, thrown));
      }
      setCode('');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  const withPasskey = async () => {
    if (passkeys === undefined || started.passkey === null) return;
    try {
      const response = await passkeys.sign(started.passkey);
      await prove({
        factor: 'passkey',
        response: response as PasskeyProof['response'],
      });
    } catch (thrown) {
      if (thrown instanceof PasskeyCancelled) {
        setError(t('auth.stepUp.passkeyClosed'));
        return;
      }
      setError(thrownMessage(intl, thrown));
    }
  };

  const submit = (typed = code) => {
    const trimmed = typed.trim();
    if (factor === 'password_and_code') {
      if (password === '' || trimmed === '') {
        setError(t('auth.stepUp.required'));
        return;
      }
      void prove({ factor, password, code: trimmed });
    } else if (factor === 'code' || factor === 'authenticator') {
      if (trimmed === '') {
        setError(t('auth.stepUp.required'));
        return;
      }
      void prove({ factor, code: trimmed });
    }
  };

  const codeField = (
    <CodeField
      label={t(
        factor === 'authenticator'
          ? 'auth.stepUp.appCode'
          : 'auth.stepUp.sentCode',
      )}
      value={code}
      onChange={(next) => {
        setCode(next);
        if (error !== undefined && !over) setError(undefined);
      }}
      onComplete={(full) => {
        // With a password to type too, the code alone does not send it.
        if (factor !== 'password_and_code') submit(full);
      }}
      error={error}
      autoFocus={factor !== 'password_and_code'}
    />
  );

  return (
    <Dialog
      isOpen
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      title={t('auth.stepUp.title')}
      actions={
        <>
          <Button onPress={onCancel}>{t('auth.stepUp.cancel')}</Button>
          {factor !== 'passkey' && !over && (
            <Button variant="primary" isPending={busy} onPress={() => submit()}>
              {t('auth.stepUp.confirm')}
            </Button>
          )}
        </>
      }
    >
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <p className="m-0 text-body text-ink">{started.summary}</p>
        {started.codeSent !== null && (
          <p className="m-0 text-body text-ink-muted">
            {t('auth.stepUp.codeSentTo', {
              destination: started.codeSent.destination,
            })}
          </p>
        )}
        {factor === 'passkey' && (
          <>
            <Button
              variant="primary"
              block
              isPending={busy}
              isDisabled={over || passkeys === undefined}
              onPress={() => void withPasskey()}
            >
              {t('auth.stepUp.usePasskey')}
            </Button>
            {error !== undefined && (
              <p role="alert" className="m-0 text-body text-danger">
                {error}
              </p>
            )}
          </>
        )}
        {factor === 'password_and_code' && (
          <TextField
            label={t('auth.stepUp.password')}
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(next) => {
              setPassword(next);
              if (error !== undefined && !over) setError(undefined);
            }}
            autoFocus
          />
        )}
        {(factor === 'password_and_code' || factor === 'code') && codeField}
        {factor === 'authenticator' &&
          (backup ? (
            <TextField
              label={t('auth.stepUp.backupCode')}
              value={code}
              onChange={(next) => {
                setCode(next);
                if (error !== undefined && !over) setError(undefined);
              }}
              error={error}
              dir="ltr"
              autoComplete="off"
              spellCheck="false"
              autoFocus
            />
          ) : (
            codeField
          ))}
        {factor === 'authenticator' && (
          <p className="m-0 text-body">
            <TextLink
              onPress={() => {
                setBackup(!backup);
                setCode('');
                setError(undefined);
              }}
            >
              {t(backup ? 'auth.stepUp.useApp' : 'auth.stepUp.useBackup')}
            </TextLink>
          </p>
        )}
        {/* Enter sends it, as in every other form. */}
        <button type="submit" hidden aria-hidden tabIndex={-1} />
      </form>
    </Dialog>
  );
}
