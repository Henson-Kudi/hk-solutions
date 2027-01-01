import {
  Banner,
  Button,
  Divider,
  PasskeyIcon,
  SegmentedControl,
  TextLink,
  type CountryCode,
} from '@hk/client/design-system';
import {
  FORM_PROBLEM,
  Form,
  FormPhoneField,
  FormProblem,
  FormTextField,
  SubmitButton,
  phone,
  useZodForm,
} from '@hk/client/forms';
import { PASSKEYS_OFF, type CodeSent } from '@hk/contracts/core-api';
import { useMemo, useState } from 'react';
import { useIntl } from 'react-intl';
import { z } from 'zod';
import { AuthUnreachable } from '../auth-errors';
import { useAuth } from '../auth-provider';
import { PasskeyCancelled, type PasskeyDevice } from '../passkey-device';
import type { SignInStep } from '../session-store';
import { codeOf, detailNumber, thrownMessage } from './problems';

export type IdentifierKind = 'phone' | 'email';

export interface StartStepProps {
  readonly kind: IdentifierKind;
  readonly onKind: (kind: IdentifierKind) => void;
  readonly defaultCountry?: CountryCode;
  readonly preferredCountries?: readonly CountryCode[];
  readonly passkeyDevice?: PasskeyDevice;
  readonly deviceName: string | null;
  /** Shown above the form: why the person is back here. */
  readonly notice?: string;
  readonly onForgotPassword: (identifier: string) => void;
  readonly onCreateAccount: () => void;
  readonly onCodeSent: (identifier: string, sent: CodeSent) => void;
  readonly onStep: (step: SignInStep) => void;
}

const schemaFor = (kind: IdentifierKind) =>
  z.object({
    identifier: kind === 'phone' ? phone() : z.email(),
    password: z.string().min(1, { message: 'auth.signIn.passwordRequired' }),
  });

/** The first screen: a passkey, or a phone number or email with a password or a code. */
export function StartStep(props: StartStepProps) {
  const intl = useIntl();
  const t = (id: string) => intl.formatMessage({ id });
  return (
    <div className="flex flex-col gap-5">
      {props.notice !== undefined && (
        <Banner tone="info" title={props.notice} announce />
      )}
      {/* A new form for each kind: a phone number is not an email. */}
      <IdentifierForm key={props.kind} {...props} />
      <p className="m-0 text-center text-body text-ink-muted">
        {t('auth.signIn.new')}{' '}
        <TextLink onPress={props.onCreateAccount}>
          {t('auth.signIn.create')}
        </TextLink>
      </p>
    </div>
  );
}

function IdentifierForm({
  kind,
  onKind,
  defaultCountry,
  preferredCountries,
  passkeyDevice,
  deviceName,
  onForgotPassword,
  onCodeSent,
  onStep,
}: StartStepProps) {
  const intl = useIntl();
  const store = useAuth();
  const t = (id: string, values?: Record<string, number>) =>
    intl.formatMessage({ id }, values);
  const schema = useMemo(() => schemaFor(kind), [kind]);
  const form = useZodForm(schema, {
    defaultValues: { identifier: '', password: '' },
  });
  const [lockedMinutes, setLockedMinutes] = useState<number | null>(null);
  const [sendingCode, setSendingCode] = useState(false);
  const [passkeysOff, setPasskeysOff] = useState(false);
  const [signingWithPasskey, setSigningWithPasskey] = useState(false);
  const showPasskey = passkeyDevice?.available === true && !passkeysOff;

  const showProblem = (thrown: unknown) =>
    form.setError(FORM_PROBLEM, {
      type: 'server',
      message: thrownMessage(intl, thrown),
    });

  const signIn = async (values: z.output<typeof schema>) => {
    try {
      onStep(
        await store.signInWithPassword({
          identifier: values.identifier,
          password: values.password,
          deviceName,
        }),
      );
    } catch (thrown) {
      if (codeOf(thrown) === 'IDENTITY_ACCOUNT_LOCKED') {
        const seconds = detailNumber(thrown, 'retryAfterSeconds') ?? 60;
        setLockedMinutes(Math.max(1, Math.ceil(seconds / 60)));
        return;
      }
      if (thrown instanceof AuthUnreachable) {
        showProblem(thrown);
        return;
      }
      // The forms lib puts core's refusal above the form, in its words.
      throw thrown;
    }
  };

  const sendCode = async () => {
    form.clearErrors(FORM_PROBLEM);
    if (!(await form.trigger('identifier', { shouldFocus: true }))) return;
    const identifier = form.getValues('identifier').trim();
    setSendingCode(true);
    try {
      onCodeSent(
        identifier,
        await store.port.requestSignInCode({ identifier, channel: null }),
      );
    } catch (thrown) {
      showProblem(thrown);
    } finally {
      setSendingCode(false);
    }
  };

  const signInWithPasskey = async () => {
    if (passkeyDevice === undefined) return;
    form.clearErrors(FORM_PROBLEM);
    setSigningWithPasskey(true);
    try {
      const ceremony = await store.port.passkeySignInOptions();
      const response = await passkeyDevice.sign(ceremony.options);
      onStep(
        await store.signInWithPasskey({
          challengeId: ceremony.challengeId,
          response,
          deviceName,
        }),
      );
    } catch (thrown) {
      if (thrown instanceof PasskeyCancelled) return;
      if (codeOf(thrown) === PASSKEYS_OFF) {
        setPasskeysOff(true);
        form.setError(FORM_PROBLEM, {
          type: 'server',
          message: t('auth.passkeysOff'),
        });
        return;
      }
      showProblem(thrown);
    } finally {
      setSigningWithPasskey(false);
    }
  };

  return (
    <Form form={form} onSubmit={signIn} aria-label={t('auth.signIn.title')}>
      {lockedMinutes !== null && (
        <Banner
          tone="warning"
          title={t('auth.locked.title', { minutes: lockedMinutes })}
          announce
        >
          {t('auth.locked.text')}
        </Banner>
      )}
      <FormProblem control={form.control} />
      {showPasskey && (
        <>
          <Button
            variant="secondary"
            size="lg"
            block
            isPending={signingWithPasskey}
            onPress={() => void signInWithPasskey()}
          >
            <PasskeyIcon className="size-5" />
            {t('auth.signIn.passkey')}
          </Button>
          <Divider>{t('auth.signIn.or')}</Divider>
        </>
      )}
      <SegmentedControl
        label={t('auth.signIn.with')}
        options={[
          { id: 'phone', label: t('auth.signIn.phone') },
          { id: 'email', label: t('auth.signIn.email') },
        ]}
        selectedId={kind}
        onSelect={(id) => onKind(id === 'email' ? 'email' : 'phone')}
      />
      {kind === 'phone' ? (
        <FormPhoneField
          control={form.control}
          name="identifier"
          label={t('auth.signIn.phoneLabel')}
          defaultCountry={defaultCountry}
          preferredCountries={preferredCountries}
          isRequired
        />
      ) : (
        <FormTextField
          control={form.control}
          name="identifier"
          label={t('auth.signIn.emailLabel')}
          type="email"
          inputMode="email"
          autoComplete="username"
          dir="ltr"
          isRequired
        />
      )}
      <div className="flex flex-col gap-1.5">
        <FormTextField
          control={form.control}
          name="password"
          label={t('auth.signIn.password')}
          type="password"
          autoComplete="current-password"
          isRequired
        />
        <p className="m-0 text-end text-body">
          <TextLink
            onPress={() => onForgotPassword(form.getValues('identifier'))}
          >
            {t('auth.signIn.forgot')}
          </TextLink>
        </p>
      </div>
      <SubmitButton control={form.control} size="lg" block>
        {t('auth.signIn.submit')}
      </SubmitButton>
      <Button
        variant="ghost"
        size="lg"
        block
        isPending={sendingCode}
        onPress={() => void sendCode()}
      >
        {t('auth.signIn.sendCode')}
      </Button>
    </Form>
  );
}
