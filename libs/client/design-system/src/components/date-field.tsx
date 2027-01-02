import { parseDate, type CalendarDate } from '@internationalized/date';
import type { Ref } from 'react';
import {
  DateInput,
  DateSegment,
  DateField as AriaDateField,
  type DateFieldProps as AriaDateFieldProps,
} from 'react-aria-components';
import { FieldHint, FieldLabel, FieldProblem } from './field';

/** "2027-01-02" as a calendar date, or null when it is not one. */
function dateOf(value: string | null | undefined): CalendarDate | null {
  if (value === null || value === undefined || value === '') return null;
  try {
    return parseDate(value);
  } catch {
    return null;
  }
}

export interface DateFieldProps extends Omit<
  AriaDateFieldProps<CalendarDate>,
  | 'className'
  | 'style'
  | 'children'
  | 'value'
  | 'defaultValue'
  | 'onChange'
  | 'minValue'
  | 'maxValue'
  | 'granularity'
> {
  readonly label: string;
  /** The day, as the API writes it: "2027-01-02". Null for none yet. */
  readonly value: string | null;
  /** Gets the day as the API writes it, or null while it is incomplete. */
  readonly onChange: (value: string | null) => void;
  /** The first day allowed, "2026-01-01". */
  readonly min?: string;
  /** The last day allowed: today, for something that has happened. */
  readonly max?: string;
  /** A hint under the box, linked to it for screen readers. */
  readonly description?: string;
  /** What is wrong and how to fix it. Marks the field invalid. */
  readonly error?: string;
  /** The first part of the box, for a form that moves focus to a wrong field. */
  readonly inputRef?: Ref<HTMLDivElement>;
}

/**
 * A labelled day, typed in parts (day, month, year) in the locale's order:
 * 02/01/2027 in French, 1/2/2027 in US English. It reads and gives the
 * ISO day the API uses, never a Date, so no time zone can move it.
 */
export function DateField({
  label,
  value,
  onChange,
  min,
  max,
  description,
  error,
  inputRef,
  ...props
}: DateFieldProps) {
  const minValue = dateOf(min);
  const maxValue = dateOf(max);
  return (
    <AriaDateField
      {...props}
      value={dateOf(value)}
      onChange={(day) => onChange(day === null ? null : day.toString())}
      {...(minValue === null ? {} : { minValue })}
      {...(maxValue === null ? {} : { maxValue })}
      granularity="day"
      isInvalid={error !== undefined || props.isInvalid}
      className="flex min-w-0 flex-col gap-1.5"
    >
      <FieldLabel isRequired={props.isRequired}>{label}</FieldLabel>
      <DateInput
        ref={inputRef}
        className={
          'flex h-9 w-full min-w-0 items-center rounded-sm border border-border-control bg-surface px-3 font-sans text-body text-ink tabular-nums ' +
          'data-hovered:border-ink-muted data-focus-within:border-focus-ring data-focus-within:outline-2 data-focus-within:outline-focus-ring ' +
          'data-invalid:border-danger data-disabled:opacity-45'
        }
      >
        {(segment) => (
          <DateSegment
            segment={segment}
            className="rounded-xs px-0.5 outline-none data-focused:bg-brand data-focused:text-on-brand data-placeholder:text-ink-subtle data-[type=literal]:px-0"
          />
        )}
      </DateInput>
      <FieldHint>{description}</FieldHint>
      <FieldProblem>{error}</FieldProblem>
    </AriaDateField>
  );
}
