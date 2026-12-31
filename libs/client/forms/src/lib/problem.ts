import type { IntlShape } from 'react-intl';
import { hasMessage } from './error-map';

/**
 * What a form reads from an error response: the problem body every API
 * route answers with (RFC 9457, @hk/platform/errors). Read by its shape, as
 * server code is not for the client.
 */
export interface ProblemBody {
  readonly status: number;
  /** Stable UPPER_SNAKE id; the client's words for it are "problem.<code>". */
  readonly code: string;
  /** Values for the message, such as the two currencies of a mismatch. */
  readonly details?: Readonly<Record<string, unknown>>;
  /** On a REQUEST_INVALID: which fields, by dotted path ("lines.0.qty"). */
  readonly errors?: readonly ProblemFieldIssue[];
}

export interface ProblemFieldIssue {
  readonly path: string;
  readonly code: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

export function isProblemBody(value: unknown): value is ProblemBody {
  return (
    isRecord(value) &&
    typeof value['status'] === 'number' &&
    typeof value['code'] === 'string'
  );
}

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
