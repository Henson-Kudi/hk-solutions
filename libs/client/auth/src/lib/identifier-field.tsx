import { SegmentedControl, type CountryCode } from '@hk/client/design-system';
import {
  FormPhoneField,
  FormTextField,
  phone,
  type Bound,
} from '@hk/client/forms';
import { useIntl } from 'react-intl';
import type { FieldValues } from 'react-hook-form';
import { z } from 'zod';

export type IdentifierKind = 'phone' | 'email';

/** What the field checks: a phone number of its country, or an email. */
export const identifierSchema = (kind: IdentifierKind) =>
  kind === 'phone' ? phone() : z.email();

export type IdentifierFieldProps<Values extends FieldValues, Output> = Bound<
  Values,
  Output,
  string
> & {
  readonly kind: IdentifierKind;
  readonly onKind: (kind: IdentifierKind) => void;
  /** What the switch chooses for: "Sign in with", "Sign up with". */
  readonly switchLabel: string;
  readonly defaultCountry?: CountryCode;
  readonly preferredCountries?: readonly CountryCode[];
  /** Said under the field: where the code will go. */
  readonly description?: string;
  /** "username" where a password manager should offer the account. */
  readonly autoComplete?: string;
};

/**
 * Phone or email: the switch, and the field for the one chosen. A form
 * gives it a new key for each kind, since a phone number is not an email.
 */
export function IdentifierField<Values extends FieldValues, Output>({
  control,
  name,
  kind,
  onKind,
  switchLabel,
  defaultCountry,
  preferredCountries,
  description,
  autoComplete = 'username',
}: IdentifierFieldProps<Values, Output>) {
  const intl = useIntl();
  const t = (id: string) => intl.formatMessage({ id });
  return (
    <>
      <SegmentedControl
        label={switchLabel}
        options={[
          { id: 'phone', label: t('auth.identifier.phone') },
          { id: 'email', label: t('auth.identifier.email') },
        ]}
        selectedId={kind}
        onSelect={(id) => onKind(id === 'email' ? 'email' : 'phone')}
      />
      {kind === 'phone' ? (
        <FormPhoneField
          control={control}
          name={name}
          label={t('auth.identifier.phoneLabel')}
          defaultCountry={defaultCountry}
          preferredCountries={preferredCountries}
          description={description}
          isRequired
        />
      ) : (
        <FormTextField
          control={control}
          name={name}
          label={t('auth.identifier.emailLabel')}
          type="email"
          inputMode="email"
          autoComplete={autoComplete}
          description={description}
          dir="ltr"
          isRequired
        />
      )}
    </>
  );
}
