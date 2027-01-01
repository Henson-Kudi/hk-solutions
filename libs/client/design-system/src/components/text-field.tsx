import {
  Input,
  TextField as AriaTextField,
  type TextFieldProps as AriaTextFieldProps,
} from 'react-aria-components';
import type { Ref } from 'react';
import { cx } from '../lib/cx';
import { FieldHint, FieldLabel, FieldProblem, INPUT_CLASS } from './field';

export interface TextFieldProps extends Omit<
  AriaTextFieldProps,
  'className' | 'style' | 'children'
> {
  readonly label: string;
  /** A hint under the box, linked to it for screen readers. */
  readonly description?: string;
  /** What is wrong and how to fix it. Marks the field invalid. */
  readonly error?: string;
  readonly placeholder?: string;
  /** "end" with tabular figures, for amounts and quantities. */
  readonly align?: 'start' | 'end';
  /** The text box itself, for a form that moves focus to a wrong field. */
  readonly inputRef?: Ref<HTMLInputElement>;
  /**
   * "ltr" for a phone number, an email or a code: they read left to right
   * in every language, or "+237 6…" shows as "…6 237+" in Arabic.
   */
  readonly dir?: 'ltr';
}

/** A labelled text box. The label, hint and error are read with it. */
export function TextField({
  label,
  description,
  error,
  placeholder,
  align = 'start',
  inputRef,
  dir,
  ...props
}: TextFieldProps) {
  return (
    <AriaTextField
      {...props}
      isInvalid={error !== undefined || props.isInvalid}
      className="flex min-w-0 flex-col gap-1.5"
    >
      <FieldLabel isRequired={props.isRequired}>{label}</FieldLabel>
      <Input
        ref={inputRef}
        dir={dir}
        placeholder={placeholder}
        className={cx(INPUT_CLASS, align === 'end' && 'text-end tabular-nums')}
      />
      <FieldHint>{description}</FieldHint>
      <FieldProblem>{error}</FieldProblem>
    </AriaTextField>
  );
}
