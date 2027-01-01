import {
  AuthLayout,
  BackIcon,
  Banner,
  Destination,
  TextLink,
  type CountryCode,
} from '@hk/client/design-system';
import {
  FORM_PROBLEM,
  Form,
  FormCodeField,
  FormProblem,
  FormTextField,
  SubmitButton,
  code,
  useZodForm,
} from '@hk/client/forms';
import { PASSWORD_RULES, type CodeSent } from '@hk/contracts/core-api';
import { useMemo, useState, type ReactNode } from 'react';
import { useWatch } from 'react-hook-form';
import { useIntl } from 'react-intl';
import { z } from 'zod';
import { useAuth } from '../auth-provider';
import {
  IdentifierField,
  identifierSchema,
  type IdentifierKind,
} from '../identifier-field';
import { PasswordRules, newPassword } from '../password-rules';
import { ResendLink } from '../resend-link';
import { codeOf, detailNumber, thrownMessage } from '../sign-in/problems';

export interface ResetPasswordScreenProps {
  /** What the person had typed on the sign-in screen, to start from. */
  readonly identifier?: string;
  readonly defaultCountry?: CountryCode;
  readonly preferredCountries?: readonly CountryCode[];
  /** Back to the sign-in screen. */
  readonly onBack: () => void;
  /**
   * The password is changed and every session of the person has ended.
   * The app goes back to sign in, where the new password works.
   */
  readonly onReset: () => void;
}

type Step =
  | { readonly at: 'ask' }
  | {
      readonly at: 'reset';
      readonly identifier: string;
      readonly sent: CodeSent;
    };

const kindOf = (identifier: string | undefined): IdentifierKind =>
  identifier?.includes('@') ? 'email' : 'phone';

/**
 * A forgotten password (ADR 0016, 0088): a code to the phone or email, then the
 * code and a new password together, with the authenticator's code for a
 * person who has one. Resetting ends every session and lifts a pause on
 * password sign-in.
 */
export function ResetPasswordScreen({
  identifier: given,
  defaultCountry,
  preferredCountries,
  onBack,
  onReset,
}: ResetPasswordScreenProps) {
  const intl = useIntl();
  const t = (id: string) => intl.formatMessage({ id });
  const [kind, setKind] = useState<IdentifierKind>(() => kindOf(given));
  const [step, setStep] = useState<Step>({ at: 'ask' });

  const back = (label: string, onPress: () => void): ReactNode => (
    <TextLink onPress={onPress}>
      <span className="inline-flex items-center gap-1.5">
        <BackIcon className="size-4" />
        {label}
      </span>
    </TextLink>
  );
  const layout = {
    panelTitle: t('auth.reset.panelTitle'),
    panelText: t('auth.reset.panelText'),
  };

  if (step.at === 'reset')
    return (
      <AuthLayout
        {...layout}
        title={t('auth.reset.title')}
        back={back(t('auth.reset.change'), () => setStep({ at: 'ask' }))}
      >
        <ResetForm
          identifier={step.identifier}
          sent={step.sent}
          onSent={(sent) => setStep({ ...step, sent })}
          onReset={onReset}
        />
      </AuthLayout>
    );

  return (
    <AuthLayout
      {...layout}
      title={t('auth.reset.title')}
      description={t('auth.reset.intro')}
      back={back(t('auth.reset.back'), onBack)}
    >
      <AskForm
        key={kind}
        kind={kind}
        onKind={setKind}
        start={kindOf(given) === kind ? (given ?? '') : ''}
        defaultCountry={defaultCountry}
        preferredCountries={preferredCountries}
        onSent={(identifier, sent) =>
          setStep({ at: 'reset', identifier, sent })
        }
      />
    </AuthLayout>
  );
}

interface AskFormProps {
  readonly kind: IdentifierKind;
  readonly onKind: (kind: IdentifierKind) => void;
  readonly start: string;
  readonly defaultCountry?: CountryCode;
  readonly preferredCountries?: readonly CountryCode[];
  readonly onSent: (identifier: string, sent: CodeSent) => void;
}

function AskForm({
  kind,
  onKind,
  start,
  defaultCountry,
  preferredCountries,
  onSent,
}: AskFormProps) {
  const intl = useIntl();
  const auth = useAuth();
  const t = (id: string) => intl.formatMessage({ id });
  const schema = useMemo(
    () => z.object({ identifier: identifierSchema(kind) }),
    [kind],
  );
  const form = useZodForm(schema, { defaultValues: { identifier: start } });

  // Core says the same whether or not an account has the number or email.
  const ask = async ({ identifier }: z.output<typeof schema>) =>
    onSent(
      identifier,
      await auth.port.requestPasswordReset({ identifier, channel: null }),
    );

  return (
    <Form form={form} onSubmit={ask} aria-label={t('auth.reset.title')}>
      <FormProblem control={form.control} />
      <IdentifierField
        control={form.control}
        name="identifier"
        kind={kind}
        onKind={onKind}
        switchLabel={t('auth.reset.with')}
        defaultCountry={defaultCountry}
        preferredCountries={preferredCountries}
      />
      <SubmitButton control={form.control} size="lg" block>
        {t('auth.reset.send')}
      </SubmitButton>
    </Form>
  );
}

interface ResetFormProps {
  readonly identifier: string;
  readonly sent: CodeSent;
  readonly onSent: (sent: CodeSent) => void;
  readonly onReset: () => void;
}

function ResetForm({ identifier, sent, onSent, onReset }: ResetFormProps) {
  const intl = useIntl();
  const auth = useAuth();
  const t = (id: string, values?: Record<string, number>) =>
    intl.formatMessage({ id }, values);
  const schema = useMemo(
    () =>
      z.object({
        code: code(),
        newPassword: newPassword([identifier]),
        secondStepCode: z.string().trim(),
      }),
    [identifier],
  );
  const form = useZodForm(schema, {
    defaultValues: { code: '', newPassword: '', secondStepCode: '' },
  });
  const typed = useWatch({ control: form.control, name: 'newPassword' });
  // Asked for once core says the account has an authenticator.
  const [needsSecondStep, setNeedsSecondStep] = useState(false);

  const reset = async (values: z.output<typeof schema>) => {
    if (needsSecondStep && values.secondStepCode === '') {
      form.setError('secondStepCode', {
        message: t('auth.reset.secondStepRequired'),
      });
      return;
    }
    try {
      await auth.port.resetPassword({
        identifier,
        code: values.code,
        newPassword: values.newPassword,
        ...(needsSecondStep ? { secondStepCode: values.secondStepCode } : {}),
      });
    } catch (thrown) {
      const refused = codeOf(thrown);
      if (refused === 'IDENTITY_SECOND_STEP_REQUIRED') {
        setNeedsSecondStep(true);
        form.setError(
          'secondStepCode',
          { message: t('auth.reset.secondStepRequired') },
          { shouldFocus: true },
        );
        return;
      }
      if (refused === 'IDENTITY_SECOND_STEP_INVALID') {
        form.setError(
          'secondStepCode',
          { message: thrownMessage(intl, thrown) },
          { shouldFocus: true },
        );
        return;
      }
      const attemptsLeft = detailNumber(thrown, 'attemptsLeft');
      if (refused === 'IDENTITY_OTP_INVALID' && attemptsLeft !== undefined) {
        form.setValue('code', '');
        form.setError(
          'code',
          { message: t('auth.code.wrong', { attemptsLeft }) },
          { shouldFocus: true },
        );
        return;
      }
      if (refused === 'IDENTITY_PASSWORD_WEAK') {
        form.setError(
          'newPassword',
          { message: thrownMessage(intl, thrown) },
          { shouldFocus: true },
        );
        return;
      }
      // Anything else goes above the form, in the catalog's words.
      throw thrown;
    }
    onReset();
  };

  return (
    <Form form={form} onSubmit={reset} aria-label={t('auth.reset.title')}>
      <Banner tone="positive" title={t('auth.reset.sentTitle')} announce>
        {intl.formatMessage(
          { id: 'auth.reset.sent' },
          { destination: <Destination>{sent.destination}</Destination> },
        )}
      </Banner>
      <FormProblem control={form.control} />
      <FormCodeField
        control={form.control}
        name="code"
        label={t('auth.code.label')}
        description={t('auth.code.hint')}
        autoFocus
      />
      <div className="flex flex-col gap-2">
        <FormTextField
          control={form.control}
          name="newPassword"
          label={t('auth.reset.newPassword')}
          type="password"
          autoComplete="new-password"
          maxLength={PASSWORD_RULES.maxLength}
          isRequired
        />
        <PasswordRules password={typed} />
      </div>
      {needsSecondStep && (
        <FormTextField
          control={form.control}
          name="secondStepCode"
          label={t('auth.reset.secondStep')}
          description={t('auth.reset.secondStepHint')}
          autoComplete="one-time-code"
          dir="ltr"
          isRequired
        />
      )}
      <p className="m-0 text-caption text-ink-muted">{t('auth.reset.note')}</p>
      <SubmitButton control={form.control} size="lg" block>
        {t('auth.reset.submit')}
      </SubmitButton>
      <ResendLink
        resend={() =>
          auth.port.requestPasswordReset({ identifier, channel: null })
        }
        onSent={(next) => {
          form.setValue('code', '');
          form.clearErrors();
          onSent(next);
        }}
        onProblem={(message) =>
          form.setError(FORM_PROBLEM, { type: 'server', message })
        }
      />
    </Form>
  );
}
