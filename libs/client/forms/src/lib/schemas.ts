import { phoneProblem, type PhoneProblem } from '@hk/client/design-system';
import { Decimal, currencyCode, minorUnitsOf } from '@hk/platform/universal';
import { z } from 'zod';
import { DECIMAL_PATTERN } from './decimal-input';

/**
 * The marker on the issues these schemas raise, so the error map can name
 * the rule ("at most 2 decimal places") in the person's language.
 */
export const FORM_RULE = 'hkFormRule';

export type FormRule =
  | { readonly [FORM_RULE]: 'number' }
  | { readonly [FORM_RULE]: 'decimals'; readonly scale: number }
  | { readonly [FORM_RULE]: 'atLeast'; readonly minimum: string }
  | { readonly [FORM_RULE]: 'moreThan'; readonly minimum: string }
  | { readonly [FORM_RULE]: 'atMost'; readonly maximum: string }
  | { readonly [FORM_RULE]: 'phone'; readonly problem: PhoneProblem }
  | { readonly [FORM_RULE]: 'dayNotBefore'; readonly first: string }
  | { readonly [FORM_RULE]: 'dayNotAfter'; readonly last: string };

export interface DecimalOptions {
  /** The most decimal places allowed; trailing zeros do not count. */
  readonly scale?: number;
  /** The smallest value allowed, as a decimal string. */
  readonly min?: string;
  /** Like min, but the value itself is refused: "0" for a positive amount. */
  readonly moreThan?: string;
  /** The largest value allowed, as a decimal string. */
  readonly max?: string;
}

/**
 * A number the person types, kept as a decimal string and compared with
 * Decimal, never a JS number. Required: an empty box is refused. Use it
 * with FormDecimalField, which turns "1 500,50" into "1500.50".
 */
export function decimal(options: DecimalOptions = {}) {
  return z
    .string()
    .trim()
    .min(1, { abort: true })
    .superRefine((value, context) => checkDecimal(value, options, context));
}

/**
 * Like decimal, but an empty box is allowed and kept as "": a figure the
 * person may leave out, such as a balance of nothing.
 */
export function optionalDecimal(options: DecimalOptions = {}) {
  return z
    .string()
    .trim()
    .superRefine((value, context) => {
      if (value !== '') checkDecimal(value, options, context);
    });
}

function checkDecimal(
  value: string,
  options: DecimalOptions,
  context: z.core.$RefinementCtx<string>,
): void {
  const fail = (params: FormRule) =>
    context.addIssue({ code: 'custom', input: value, params });
  if (!DECIMAL_PATTERN.test(value)) {
    fail({ [FORM_RULE]: 'number' });
    return;
  }
  const amount = Decimal.from(value);
  if (options.scale !== undefined && amount.decimalPlaces() > options.scale)
    fail({ [FORM_RULE]: 'decimals', scale: options.scale });
  if (options.min !== undefined && amount.lessThan(options.min))
    fail({ [FORM_RULE]: 'atLeast', minimum: options.min });
  if (
    options.moreThan !== undefined &&
    amount.lessThanOrEqual(options.moreThan)
  )
    fail({ [FORM_RULE]: 'moreThan', minimum: options.moreThan });
  if (options.max !== undefined && amount.greaterThan(options.max))
    fail({ [FORM_RULE]: 'atMost', maximum: options.max });
}

/**
 * Money in a currency: at most its minor units (XAF none, AED two), as
 * Money keeps them. Pass moreThan: "0" for an amount that must be positive.
 */
export function amount(
  currency: string,
  options: Omit<DecimalOptions, 'scale'> = {},
) {
  return decimal({ ...options, scale: minorUnitsOf(currencyCode(currency)) });
}

/** Money in a currency that may be left out: "" for none. */
export function optionalAmount(
  currency: string,
  options: Omit<DecimalOptions, 'scale'> = {},
) {
  return optionalDecimal({
    ...options,
    scale: minorUnitsOf(currencyCode(currency)),
  });
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A day from a DateField, kept as the API writes it ("2027-01-02").
 * Required: an incomplete or empty field is refused. ISO days compare as
 * text, so no Date and no time zone are involved.
 */
export function day(
  options: { readonly min?: string; readonly max?: string } = {},
) {
  return z
    .string()
    .nullable()
    .pipe(z.string().regex(ISO_DAY))
    .superRefine((value, context) => {
      const fail = (params: FormRule) =>
        context.addIssue({ code: 'custom', input: value, params });
      if (options.min !== undefined && value < options.min)
        fail({ [FORM_RULE]: 'dayNotBefore', first: options.min });
      if (options.max !== undefined && value > options.max)
        fail({ [FORM_RULE]: 'dayNotAfter', last: options.max });
    });
}

/**
 * The id of an item picked in a Select or SearchSelect. The field holds
 * null until something is chosen; the form's values hold the id.
 */
export function choice() {
  return z.string().nullable().pipe(z.string());
}

/** Like choice, for a pick that may be left empty. */
export function optionalChoice() {
  return z.string().nullable();
}

/**
 * A phone number from a PhoneField, kept as E.164 ("+237671234567") and
 * checked as core checks it: the country's length and leading digits
 * (libphonenumber-js, its small data set). Required: an empty field is
 * refused. Use it with FormPhoneField.
 */
export function phone() {
  return z
    .string()
    .trim()
    .min(1, { abort: true })
    .superRefine((value, context) => {
      const problem = phoneProblem(value);
      if (problem !== null)
        context.addIssue({
          code: 'custom',
          input: value,
          params: { [FORM_RULE]: 'phone', problem } satisfies FormRule,
        });
    });
}

/**
 * A code that was sent: all its digits, no more. CodeField keeps only
 * digits, so anything else here means the code is not finished.
 */
export function code(length = 6) {
  return z
    .string()
    .refine(
      (value) =>
        value.length === length &&
        [...value].every((digit) => digit >= '0' && digit <= '9'),
      { message: 'forms.error.code' },
    );
}
