import {
  AuthLayout,
  BackIcon,
  Destination,
  Steps,
  TextLink,
  type CountryCode,
} from '@hk/client/design-system';
import {
  Form,
  FormProblem,
  FormTextField,
  SubmitButton,
  useZodForm,
} from '@hk/client/forms';
import type { CodeSent } from '@hk/contracts/core-api';
import { useMemo, useState } from 'react';
import { useIntl } from 'react-intl';
import { z } from 'zod';
import { useAuth } from '../auth-provider';
import {
  IdentifierField,
  identifierSchema,
  type IdentifierKind,
} from '../identifier-field';
import type { SignUpStep } from '../session-store';
import { CodeStep } from '../sign-in/code-step';

export interface SignUpScreenProps {
  /** Where the phone field's picker starts: the app's choice, from its packs. */
  readonly defaultCountry?: CountryCode;
  /** Shown first in the picker: the countries the app serves. */
  readonly preferredCountries?: readonly CountryCode[];
  /** What the person calls this device, as sessions list it. */
  readonly deviceName?: string | null;
  readonly termsHref: string;
  readonly privacyHref: string;
  /**
   * To the sign-in screen: asked for, or after a code that proved the
   * number without starting a session.
   */
  readonly onSignIn: () => void;
  /**
   * Signed in by the last code (ADR 0133). The session has changed already,
   * so an app that routes on useSession needs nothing here.
   */
  readonly onSignedUp?: (outcome: 'signed_in' | 'setup_required') => void;
}

interface Draft {
  readonly kind: IdentifierKind;
  readonly name: string;
  readonly identifier: string;
}

type Step =
  { readonly at: 'details' } | { readonly at: 'code'; readonly sent: CodeSent };

const NAME_MAX = 200;

const schemaFor = (kind: IdentifierKind) =>
  z.object({
    name: z
      .string()
      .trim()
      .min(1, { message: 'auth.signUp.nameRequired' })
      .max(NAME_MAX, { message: 'auth.signUp.nameTooLong' }),
    identifier: identifierSchema(kind),
  });

/**
 * Signing up (ADR 0133): a name and a phone number or email, then the code
 * sent to it, which signs the person in. A passkey or a password comes
 * next, on the strong-factor screens, then the business.
 */
export function SignUpScreen({
  defaultCountry,
  preferredCountries,
  deviceName = null,
  termsHref,
  privacyHref,
  onSignIn,
  onSignedUp,
}: SignUpScreenProps) {
  const intl = useIntl();
  const auth = useAuth();
  const t = (id: string) => intl.formatMessage({ id });
  const [draft, setDraft] = useState<Draft>({
    kind: 'phone',
    name: '',
    identifier: '',
  });
  const [step, setStep] = useState<Step>({ at: 'details' });

  const steps = (current: number) => (
    <Steps
      label={t('auth.signUp.steps')}
      current={current}
      steps={[
        t('auth.signUp.step.details'),
        t('auth.signUp.step.verify'),
        t('auth.signUp.step.secure'),
        t('auth.signUp.step.business'),
      ]}
    />
  );

  const advance = (next: SignUpStep) => {
    // This screen signs up with one phone number or email, so no second
    // code comes; an account proved without a session signs in.
    if (next.outcome === 'next_code' || next.outcome === 'verified') onSignIn();
    else onSignedUp?.(next.outcome);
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
        panelTitle={t('auth.signUp.verifyPanelTitle')}
        panelText={t('auth.signUp.verifyPanelText')}
        title={t('auth.code.title')}
        description={intl.formatMessage(
          { id: sentBy },
          { destination: <Destination>{step.sent.destination}</Destination> },
        )}
        back={
          <TextLink onPress={() => setStep({ at: 'details' })}>
            <span className="inline-flex items-center gap-1.5">
              <BackIcon className="size-4" />
              {t(
                draft.kind === 'email'
                  ? 'auth.signUp.changeEmail'
                  : 'auth.signUp.changePhone',
              )}
            </span>
          </TextLink>
        }
      >
        <div className="flex flex-col gap-6">
          {steps(1)}
          <CodeStep
            submitLabel={t('auth.signUp.verify')}
            verify={async (code) =>
              advance(
                await auth.verifySignUp({
                  identifier: draft.identifier,
                  code,
                  deviceName,
                }),
              )
            }
            resend={() =>
              auth.port.resendCode({
                identifier: draft.identifier,
                channel: null,
              })
            }
            onSent={(sent) => setStep({ at: 'code', sent })}
          />
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      panelTitle={t('auth.signUp.panelTitle')}
      panelText={t('auth.signUp.panelText')}
      title={t('auth.signUp.title')}
    >
      <div className="flex flex-col gap-6">
        {steps(0)}
        {/* A new form for each kind: a phone number is not an email. */}
        <DetailsForm
          key={draft.kind}
          draft={draft}
          defaultCountry={defaultCountry}
          preferredCountries={preferredCountries}
          termsHref={termsHref}
          privacyHref={privacyHref}
          onKind={(kind, name) => setDraft({ kind, name, identifier: '' })}
          onSent={(next, sent) => {
            setDraft(next);
            setStep({ at: 'code', sent });
          }}
        />
        <p className="m-0 text-center text-body text-ink-muted">
          {t('auth.signUp.have')}{' '}
          <TextLink onPress={onSignIn}>{t('auth.signUp.signIn')}</TextLink>
        </p>
      </div>
    </AuthLayout>
  );
}

interface DetailsFormProps {
  readonly draft: Draft;
  readonly defaultCountry?: CountryCode;
  readonly preferredCountries?: readonly CountryCode[];
  readonly termsHref: string;
  readonly privacyHref: string;
  /** Phone or email was switched: the name typed so far is kept. */
  readonly onKind: (kind: IdentifierKind, name: string) => void;
  readonly onSent: (draft: Draft, sent: CodeSent) => void;
}

function DetailsForm({
  draft,
  defaultCountry,
  preferredCountries,
  termsHref,
  privacyHref,
  onKind,
  onSent,
}: DetailsFormProps) {
  const intl = useIntl();
  const auth = useAuth();
  const t = (id: string) => intl.formatMessage({ id });
  const schema = useMemo(() => schemaFor(draft.kind), [draft.kind]);
  const form = useZodForm(schema, {
    defaultValues: { name: draft.name, identifier: draft.identifier },
  });

  // Core's refusal (a number already taken, say) is thrown to the form,
  // which shows it above the fields in the catalog's words.
  const signUp = async (values: z.output<typeof schema>) => {
    const signedUp = await auth.port.signUp({
      name: values.name,
      ...(draft.kind === 'phone'
        ? { phone: values.identifier }
        : { email: values.identifier }),
      locale: intl.locale,
    });
    onSent({ ...draft, ...values }, signedUp.codeSent);
  };

  return (
    <Form form={form} onSubmit={signUp} aria-label={t('auth.signUp.title')}>
      <FormProblem control={form.control} />
      <FormTextField
        control={form.control}
        name="name"
        label={t('auth.signUp.name')}
        autoComplete="name"
        maxLength={NAME_MAX}
        isRequired
      />
      <IdentifierField
        control={form.control}
        name="identifier"
        kind={draft.kind}
        onKind={(kind) => onKind(kind, form.getValues('name'))}
        switchLabel={t('auth.signUp.with')}
        defaultCountry={defaultCountry}
        preferredCountries={preferredCountries}
        description={t(
          draft.kind === 'email'
            ? 'auth.signUp.emailHint'
            : 'auth.signUp.phoneHint',
        )}
        autoComplete="email"
      />
      <SubmitButton control={form.control} size="lg" block>
        {t('auth.signUp.submit')}
      </SubmitButton>
      <p className="m-0 text-caption text-ink-muted">
        {intl.formatMessage(
          { id: 'auth.signUp.terms' },
          {
            terms: (
              <TextLink href={termsHref}>{t('auth.signUp.termsLink')}</TextLink>
            ),
            privacy: (
              <TextLink href={privacyHref}>
                {t('auth.signUp.privacyLink')}
              </TextLink>
            ),
          },
        )}
      </p>
    </Form>
  );
}
