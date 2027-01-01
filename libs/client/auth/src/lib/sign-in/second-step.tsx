import {
  Button,
  CodeField,
  TextField,
  TextLink,
} from '@hk/client/design-system';
import type { SecondStepMethod } from '@hk/contracts/core-api';
import { useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import { useAuth } from '../auth-provider';
import type { SecondStep, SignInStep } from '../session-store';
import { codeOf, thrownMessage } from './problems';

export interface SecondStepFormProps {
  readonly secondStep: SecondStep;
  readonly onStep: (step: SignInStep) => void;
  /** The step's time ran out: the person starts again. */
  readonly onExpired: () => void;
}

/** The second step of a person with an authenticator (ADR 0088). */
export function SecondStepForm({
  secondStep,
  onStep,
  onExpired,
}: SecondStepFormProps) {
  const intl = useIntl();
  const store = useAuth();
  const t = (id: string) => intl.formatMessage({ id });
  const methods = secondStep.methods;
  const [method, setMethod] = useState<SecondStepMethod>(
    methods[0] ?? 'authenticator',
  );
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const other: SecondStepMethod | undefined = methods.find(
    (candidate) => candidate !== method,
  );

  const submit = async (typed: string) => {
    if (sending.current) return;
    if (typed.trim() === '') {
      setError(t('auth.second.required'));
      return;
    }
    sending.current = true;
    setBusy(true);
    setError(undefined);
    try {
      onStep(
        await store.finishSignIn({
          token: secondStep.token,
          code: typed.trim(),
        }),
      );
    } catch (thrown) {
      if (codeOf(thrown) === 'IDENTITY_SECOND_STEP_EXPIRED') {
        onExpired();
        return;
      }
      setError(thrownMessage(intl, thrown));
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
      <p className="m-0 text-body text-ink-muted">
        {t(
          method === 'authenticator'
            ? 'auth.second.authenticator'
            : 'auth.second.backup',
        )}
      </p>
      {method === 'authenticator' ? (
        <CodeField
          key="authenticator"
          label={t('auth.second.authenticatorLabel')}
          value={code}
          onChange={(next) => {
            setCode(next);
            if (error !== undefined) setError(undefined);
          }}
          onComplete={(full) => void submit(full)}
          error={error}
          autoFocus
        />
      ) : (
        <TextField
          key="backup"
          label={t('auth.second.backupLabel')}
          value={code}
          onChange={(next) => {
            setCode(next);
            if (error !== undefined) setError(undefined);
          }}
          error={error}
          dir="ltr"
          autoComplete="off"
          spellCheck="false"
          autoFocus
        />
      )}
      <Button type="submit" variant="primary" block isPending={busy}>
        {t('auth.second.submit')}
      </Button>
      {other !== undefined && (
        <p className="m-0 text-body">
          <TextLink
            onPress={() => {
              setMethod(other);
              setCode('');
              setError(undefined);
            }}
          >
            {t(
              other === 'backup_code'
                ? 'auth.second.useBackup'
                : 'auth.second.useApp',
            )}
          </TextLink>
        </p>
      )}
    </form>
  );
}
