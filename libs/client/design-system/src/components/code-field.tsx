import type { Ref } from 'react';
import { Input, TextField as AriaTextField } from 'react-aria-components';
import { cx } from '../lib/cx';
import { FieldHint, FieldLabel, FieldProblem } from './field';

export interface CodeFieldProps {
  /** Read with the field; shown above it unless hideLabel. */
  readonly label: string;
  /** The heading above already says what to type: keep the label for screen readers only. */
  readonly hideLabel?: boolean;
  /** How many digits. */
  readonly length?: number;
  readonly value: string;
  /** Digits only, at most `length` of them. */
  readonly onChange: (value: string) => void;
  /** Called once the last digit is in: a screen may submit then. */
  readonly onComplete?: (code: string) => void;
  readonly description?: string;
  /** What is wrong and how to fix it. Marks the field invalid. */
  readonly error?: string;
  readonly isDisabled?: boolean;
  readonly autoFocus?: boolean;
  readonly name?: string;
  readonly onBlur?: () => void;
  readonly inputRef?: Ref<HTMLInputElement>;
}

/** Arabic-Indic and extended Arabic-Indic digits, as a phone set to Arabic types them. */
const ARABIC_DIGITS = /[\u0660-\u0669\u06f0-\u06f9]/g;

/**
 * The digits of what was typed or pasted: "123 456", "123-456" and "١٢٣٤٥٦"
 * are all 123456.
 */
export function codeDigits(text: string, length: number): string {
  return text
    .replace(ARABIC_DIGITS, (digit) => String(digit.charCodeAt(0) & 0xf))
    .replace(/\D/g, '')
    .slice(0, length);
}

/**
 * A one-time code, drawn as a box per digit (ADR 0129).
 *
 * It is one text box under the drawn boxes, not one box per digit: so a
 * paste, the phone's "fill from SMS" (autocomplete one-time-code) and a
 * screen reader all see one field. Digits run left to right in every
 * language.
 */
export function CodeField({
  label,
  hideLabel = false,
  length = 6,
  value,
  onChange,
  onComplete,
  description,
  error,
  isDisabled,
  autoFocus,
  name,
  onBlur,
  inputRef,
}: CodeFieldProps) {
  const cursor = Math.min(value.length, length - 1);
  return (
    <AriaTextField
      value={value}
      onChange={(typed) => {
        const digits = codeDigits(typed, length);
        onChange(digits);
        if (digits.length === length && digits !== value) onComplete?.(digits);
      }}
      onBlur={onBlur}
      isInvalid={error !== undefined}
      isDisabled={isDisabled}
      autoFocus={autoFocus}
      name={name}
      className="group flex min-w-0 flex-col gap-1.5"
    >
      <span className={cx(hideLabel && 'sr-only')}>
        <FieldLabel>{label}</FieldLabel>
      </span>
      <div dir="ltr" className="relative w-full max-w-[20.5rem]">
        <div aria-hidden="true" className="flex gap-2">
          {Array.from({ length }, (_, index) => (
            <span
              key={index}
              className={cx(
                'grid h-14 min-w-0 flex-1 place-items-center rounded-sm border bg-surface font-mono text-h1 leading-none font-medium text-ink tabular-nums',
                'border-border-control group-data-invalid:border-danger group-data-disabled:opacity-45',
                index === cursor &&
                  'group-has-data-focused:outline-2 group-has-data-focused:outline-offset-2 group-has-data-focused:outline-focus-ring',
              )}
            >
              {value[index] ?? ''}
            </span>
          ))}
        </div>
        <Input
          ref={inputRef}
          inputMode="numeric"
          autoComplete="one-time-code"
          spellCheck={false}
          className="absolute inset-0 size-full cursor-default bg-transparent text-body-lg text-transparent caret-transparent opacity-0 outline-none"
        />
      </div>
      <FieldHint>{description}</FieldHint>
      <FieldProblem>{error}</FieldProblem>
    </AriaTextField>
  );
}
