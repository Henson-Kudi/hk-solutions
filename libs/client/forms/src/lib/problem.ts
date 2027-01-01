import {
  isProblemBody,
  type ProblemBody,
  type ProblemFieldIssue,
} from '@hk/client/data-client';
import type { IntlShape } from 'react-intl';
import { hasMessage } from './error-map';

// The shape is the data client's, which throws it (ADR 0130).
export { isProblemBody, type ProblemBody, type ProblemFieldIssue };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/**
 * The problem a submit handler threw: the body itself, or an error that
 * carries it as `problem`, as an API client would throw.
 */
export function problemOf(thrown: unknown): ProblemBody | undefined {
  if (isProblemBody(thrown)) return thrown;
  if (isRecord(thrown) && isProblemBody(thrown['problem']))
    return thrown['problem'];
  return undefined;
}

type MessageValues = Record<string, string | number | boolean>;

function messageValues(details: ProblemBody['details']): MessageValues {
  const values: MessageValues = {};
  for (const [key, value] of Object.entries(details ?? {})) {
    if (['string', 'number', 'boolean'].includes(typeof value))
      values[key] = value as string | number | boolean;
  }
  return values;
}

/**
 * The words for the whole problem. A feature that knows a code names it in
 * its catalog as "problem.<code>"; otherwise the status decides.
 */
export function problemMessage(intl: IntlShape, problem: ProblemBody): string {
  const id = `problem.${problem.code}`;
  if (hasMessage(intl, id))
    return intl.formatMessage({ id }, messageValues(problem.details));
  if (problem.status >= 500)
    return intl.formatMessage({ id: 'forms.problem.server' });
  if ((problem.errors ?? []).length > 0)
    return intl.formatMessage({ id: 'forms.problem.fields' });
  return intl.formatMessage({ id: 'forms.problem.rejected' });
}
