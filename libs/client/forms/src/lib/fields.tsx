import {
  CodeField,
  DateField,
  PhoneField,
  SearchSelect,
  Select,
  TextField,
  type CodeFieldProps,
  type DateFieldProps,
  type PhoneFieldProps,
  type SearchSelectItem,
  type SearchSelectProps,
  type SelectProps,
  type TextFieldProps,
} from '@hk/client/design-system';
import { useEffect, useRef, useState } from 'react';
import {
  useController,
  type Control,
  type FieldError,
  type FieldPathByValue,
  type FieldValues,
} from 'react-hook-form';
import { useIntl, type IntlShape } from 'react-intl';
import { formatDecimalInput, parseDecimalInput } from './decimal-input';

/**
 * What ties a field to its form. `control` comes from useZodForm, and
 * `name` can only be a field whose value fits: a text box cannot be put on
 * a number.
 */
export interface Bound<Values extends FieldValues, Output, Value> {
  readonly control: Control<Values, unknown, Output>;
  readonly name: FieldPathByValue<Values, Value>;
}

type Unbound = 'value' | 'defaultValue' | 'onChange' | 'error' | 'name';

const errorText = (
  intl: IntlShape,
  error: FieldError | undefined,
): string | undefined =>
  error === undefined
    ? undefined
    : error.message || intl.formatMessage({ id: 'forms.error.invalid' });

export type FormDateFieldProps<Values extends FieldValues, Output> = Bound<
  Values,
  Output,
  string | null
> &
  Omit<DateFieldProps, Unbound | 'inputRef'>;

/** A DateField whose day ("2027-01-02") and error live in the form. Pair it with day(). */
export function FormDateField<Values extends FieldValues, Output>({
  control,
  name,
  ...props
}: FormDateFieldProps<Values, Output>) {
  const intl = useIntl();
  const { field, fieldState } = useController({ control, name });
  return (
    <DateField
      {...props}
      name={field.name}
      value={field.value}
      onChange={field.onChange}
      onBlur={field.onBlur}
      inputRef={field.ref}
      isDisabled={field.disabled ?? props.isDisabled}
      error={errorText(intl, fieldState.error)}
    />
  );
}

export type FormTextFieldProps<Values extends FieldValues, Output> = Bound<
  Values,
  Output,
  string
> &
  Omit<TextFieldProps, Unbound | 'inputRef'>;

/** A TextField whose value and error live in the form. */
export function FormTextField<Values extends FieldValues, Output>({
  control,
  name,
  ...props
}: FormTextFieldProps<Values, Output>) {
  const intl = useIntl();
  const { field, fieldState } = useController({ control, name });
  return (
    <TextField
      {...props}
      name={field.name}
      value={field.value}
      onChange={field.onChange}
      onBlur={field.onBlur}
      inputRef={field.ref}
      isDisabled={field.disabled ?? props.isDisabled}
      error={errorText(intl, fieldState.error)}
    />
  );
}

export type FormDecimalFieldProps<Values extends FieldValues, Output> = Bound<
  Values,
  Output,
  string
> &
  Omit<TextFieldProps, Unbound | 'inputRef' | 'inputMode' | 'align'>;

/**
 * A number typed the locale's way ("1 500,50" in French) and kept in the
 * form as a decimal string ("1500.50"), never a JS number. The box shows
 * the groups again when the person leaves it. Pair it with decimal() or
 * amount() in the schema.
 */
export function FormDecimalField<Values extends FieldValues, Output>({
  control,
  name,
  ...props
}: FormDecimalFieldProps<Values, Output>) {
  const intl = useIntl();
  const { field, fieldState } = useController({ control, name });
  const value: string = field.value;
  const [text, setText] = useState(() =>
    formatDecimalInput(value, intl.locale),
  );
  // The value this box last gave the form. A different one came from
  // elsewhere (a reset, a total worked out), and the box shows it.
  const sent = useRef(value);
  useEffect(() => {
    if (value !== sent.current) {
      sent.current = value;
      setText(formatDecimalInput(value, intl.locale));
    }
  }, [value, intl.locale]);

  return (
    <TextField
      {...props}
      name={field.name}
      value={text}
      inputMode="decimal"
      align="end"
      onChange={(typed) => {
        setText(typed);
        // Text that is not a number goes to the form as it is, so the
        // schema says "Enter a number" rather than nothing.
        const next = parseDecimalInput(typed, intl.locale) ?? typed.trim();
        sent.current = next;
        field.onChange(next);
      }}
      onBlur={() => {
        const parsed = parseDecimalInput(text, intl.locale);
        if (parsed !== null) setText(formatDecimalInput(parsed, intl.locale));
        field.onBlur();
      }}
      inputRef={field.ref}
      isDisabled={field.disabled ?? props.isDisabled}
      error={errorText(intl, fieldState.error)}
    />
  );
}

export type FormSearchSelectProps<
  Values extends FieldValues,
  Output,
  Item extends SearchSelectItem,
> = Bound<Values, Output, string | null> &
  Omit<
    SearchSelectProps<Item>,
    'selectedId' | 'onSelect' | 'onBlur' | 'inputRef' | 'error'
  >;

/** A SearchSelect whose chosen id lives in the form; null until a pick. */
export function FormSearchSelect<
  Values extends FieldValues,
  Output,
  Item extends SearchSelectItem,
>({ control, name, ...props }: FormSearchSelectProps<Values, Output, Item>) {
  const intl = useIntl();
  const { field, fieldState } = useController({ control, name });
  return (
    <SearchSelect<Item>
      {...props}
      selectedId={field.value}
      onSelect={field.onChange}
      onBlur={field.onBlur}
      inputRef={field.ref}
      isDisabled={field.disabled ?? props.isDisabled}
      error={errorText(intl, fieldState.error)}
    />
  );
}

export type FormSelectProps<Values extends FieldValues, Output> = Bound<
  Values,
  Output,
  string | null
> &
  Omit<
    SelectProps,
    'selectedId' | 'onSelect' | 'onBlur' | 'triggerRef' | 'error'
  >;

/** A Select whose chosen id lives in the form; null until a pick. */
export function FormSelect<Values extends FieldValues, Output>({
  control,
  name,
  ...props
}: FormSelectProps<Values, Output>) {
  const intl = useIntl();
  const { field, fieldState } = useController({ control, name });
  return (
    <Select
      {...props}
      selectedId={field.value}
      onSelect={field.onChange}
      onBlur={field.onBlur}
      triggerRef={field.ref}
      isDisabled={field.disabled ?? props.isDisabled}
      error={errorText(intl, fieldState.error)}
    />
  );
}

export type FormPhoneFieldProps<Values extends FieldValues, Output> = Bound<
  Values,
  Output,
  string
> &
  Omit<PhoneFieldProps, Unbound | 'inputRef' | 'onBlur'>;

/**
 * A PhoneField whose number lives in the form as E.164. Pair it with
 * phone() in the schema, which says what is wrong: no country, too short,
 * too long, or not a number of that country.
 */
export function FormPhoneField<Values extends FieldValues, Output>({
  control,
  name,
  ...props
}: FormPhoneFieldProps<Values, Output>) {
  const intl = useIntl();
  const { field, fieldState } = useController({ control, name });
  return (
    <PhoneField
      {...props}
      name={field.name}
      value={field.value}
      onChange={field.onChange}
      onBlur={field.onBlur}
      inputRef={field.ref}
      isDisabled={field.disabled ?? props.isDisabled}
      error={errorText(intl, fieldState.error)}
    />
  );
}

export type FormCodeFieldProps<Values extends FieldValues, Output> = Bound<
  Values,
  Output,
  string
> &
  Omit<CodeFieldProps, Unbound | 'inputRef' | 'onBlur'>;

/**
 * A CodeField whose digits live in the form, for a code that is one field
 * among others, as when a password is reset. Pair it with code() in the
 * schema.
 */
export function FormCodeField<Values extends FieldValues, Output>({
  control,
  name,
  ...props
}: FormCodeFieldProps<Values, Output>) {
  const intl = useIntl();
  const { field, fieldState } = useController({ control, name });
  return (
    <CodeField
      {...props}
      name={field.name}
      value={field.value}
      onChange={field.onChange}
      onBlur={field.onBlur}
      inputRef={field.ref}
      isDisabled={field.disabled ?? props.isDisabled}
      error={errorText(intl, fieldState.error)}
    />
  );
}
