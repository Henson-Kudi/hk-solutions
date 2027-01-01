import { problemMessage, problemOf } from '@hk/client/forms';
import type { IntlShape } from 'react-intl';
import { AuthUnreachable } from '../auth-errors';

/** The number a refusal carries in its details, such as retryAfterSeconds. */
export function detailNumber(thrown: unknown, key: string): number | undefined {
  const value = problemOf(thrown)?.details?.[key];
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}

export const codeOf = (thrown: unknown): string | undefined =>
  problemOf(thrown)?.code;

/**
 * The words for anything a sign-in call threw: core's refusal in the
 * catalog's words, no answer at all, or a general message. The thrown value
 * itself is never shown or logged: it may hold what the person typed.
 */
export function thrownMessage(intl: IntlShape, thrown: unknown): string {
  if (thrown instanceof AuthUnreachable)
    return intl.formatMessage({ id: 'auth.unreachable' });
  const problem = problemOf(thrown);
  return problem === undefined
    ? intl.formatMessage({ id: 'forms.problem.unexpected' })
    : problemMessage(intl, problem);
}
