import type { FieldErrors, FieldValues } from 'react-hook-form';
import type { IntlShape } from 'react-intl';
import type { z } from 'zod';
import { FORM_RULE, type FormRule } from './schemas';

type Issue = z.core.$ZodRawIssue;

/** A decimal string or a number, written the locale's way. */
function figure(intl: IntlShape, value: string | number | bigint): string {
  return new Intl.NumberFormat(intl.locale, {
    maximumFractionDigits: 20,
  }).format(value as Intl.StringNumericLiteral);
}

const isEmpty = (input: unknown): boolean =>
  input === undefined || input === null || input === '';

const PHONE_MESSAGES = {
  no_country: 'forms.error.phoneNoCountry',
  too_short: 'forms.error.phoneTooShort',
  too_long: 'forms.error.phoneTooLong',
  invalid: 'forms.error.phoneInvalid',
} as const;

function ruleMessage(intl: IntlShape, rule: FormRule): string {
  const t = intl.formatMessage;
  switch (rule[FORM_RULE]) {
    case 'number':
      return t({ id: 'forms.error.number' });
    case 'decimals':
      return t({ id: 'forms.error.decimals' }, { scale: rule.scale });
    case 'atLeast':
      return t(
        { id: 'forms.error.atLeast' },
        { minimum: figure(intl, rule.minimum) },
      );
    case 'moreThan':
      return t(
        { id: 'forms.error.moreThan' },
        { minimum: figure(intl, rule.minimum) },
      );
    case 'atMost':
      return t(
        { id: 'forms.error.atMost' },
        { maximum: figure(intl, rule.maximum) },
      );
    case 'phone':
      return t({ id: PHONE_MESSAGES[rule.problem] });
    case 'dayNotBefore':
      return t(
        { id: 'forms.error.dayNotBefore' },
        { day: dayText(intl, rule.first) },
      );
    case 'dayNotAfter':
      return t(
        { id: 'forms.error.dayNotAfter' },
        { day: dayText(intl, rule.last) },
      );
  }
}

/** "2 Jan 2027", the locale's way: the ISO day read at noon UTC stays that day. */
function dayText(intl: IntlShape, isoDay: string): string {
  return new Intl.DateTimeFormat(intl.locale, {
    dateStyle: 'medium',
    timeZone: 'UTC',
  }).format(new Date(`${isoDay}T12:00:00Z`));
}

const isFormRule = (params: unknown): params is FormRule =>
  typeof params === 'object' && params !== null && FORM_RULE in params;

/**
 * The message for an issue whose schema gave none, in the person's
 * language and with the values that tell them how to fix it.
 */
export function issueMessage(intl: IntlShape, issue: Issue): string {
  const t = intl.formatMessage;
  switch (issue.code) {
    case 'invalid_type':
      if (isEmpty(issue.input)) return t({ id: 'forms.error.required' });
      if (issue.expected === 'number' || issue.expected === 'int')
        return t({ id: 'forms.error.number' });
      return t({ id: 'forms.error.invalid' });
    case 'too_small': {
      const minimum = issue.minimum;
      if (issue.origin === 'string') {
        if (issue.exact)
          return t({ id: 'forms.error.exactLength' }, { length: minimum });
        if (Number(minimum) <= 1) return t({ id: 'forms.error.required' });
        return t({ id: 'forms.error.tooShort' }, { minimum });
      }
      if (issue.origin === 'array' || issue.origin === 'set')
        return t({ id: 'forms.error.tooFew' }, { minimum });
      return issue.inclusive === false
        ? t({ id: 'forms.error.moreThan' }, { minimum: figure(intl, minimum) })
        : t({ id: 'forms.error.atLeast' }, { minimum: figure(intl, minimum) });
    }
    case 'too_big': {
      const maximum = issue.maximum;
      if (issue.origin === 'string') {
        if (issue.exact)
          return t({ id: 'forms.error.exactLength' }, { length: maximum });
        return t({ id: 'forms.error.tooLong' }, { maximum });
      }
      if (issue.origin === 'array' || issue.origin === 'set')
        return t({ id: 'forms.error.tooMany' }, { maximum });
      return issue.inclusive === false
        ? t({ id: 'forms.error.lessThan' }, { maximum: figure(intl, maximum) })
        : t({ id: 'forms.error.atMost' }, { maximum: figure(intl, maximum) });
    }
    case 'invalid_format':
      if (issue.format === 'email') return t({ id: 'forms.error.email' });
      if (issue.format === 'url') return t({ id: 'forms.error.url' });
      return t({ id: 'forms.error.format' });
    case 'invalid_value':
      return t({ id: 'forms.error.choice' });
    case 'custom':
      return isFormRule(issue.params)
        ? ruleMessage(intl, issue.params)
        : t({ id: 'forms.error.invalid' });
    default:
      return t({ id: 'forms.error.invalid' });
  }
}

/** True when the id is in the messages of the person's language. */
export const hasMessage = (intl: IntlShape, id: string): boolean =>
  Object.hasOwn(intl.messages, id);

/**
 * Puts every message of a validation result in the person's language.
 * `translated` holds what issueMessage wrote, kept as it is. A message that
 * is a catalog id is the feature's own rule ("sales.invoice.dueAfterIssue")
 * and is looked up. Anything else is English for developers, from a schema
 * the API shares, and becomes "Check this value."
 */
export function translateErrors<T extends FieldValues>(
  intl: IntlShape,
  errors: FieldErrors<T>,
  translated: ReadonlySet<string>,
): FieldErrors<T> {
  const walk = (node: unknown): unknown => {
    if (typeof node !== 'object' || node === null) return node;
    if (Array.isArray(node)) return node.map(walk);
    const record = node as Record<string, unknown>;
    if (typeof record['type'] === 'string') {
      const message = record['message'];
      if (typeof message !== 'string' || translated.has(message)) return node;
      return {
        ...record,
        message: hasMessage(intl, message)
          ? intl.formatMessage({ id: message })
          : intl.formatMessage({ id: 'forms.error.invalid' }),
      };
    }
    return Object.fromEntries(
      Object.entries(record).map(([key, value]) => [
        key,
        // A field's ref is its element: leave it alone.
        key === 'ref' ? value : walk(value),
      ]),
    );
  };
  return walk(errors) as FieldErrors<T>;
}
