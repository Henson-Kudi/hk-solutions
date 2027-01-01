import { ApiProblem } from '@hk/client/data-client';

/**
 * Core or the gateway refused, or no answer came: the data client's errors,
 * under the names the screens and the session store have used since
 * ADR 0132. A form reads a refusal with problemOf (ADR 0130).
 */
export {
  ApiProblem as AuthProblem,
  ApiUnreachable as AuthUnreachable,
} from '@hk/client/data-client';

/**
 * Whether a refusal of a refresh means the session is over: the cookie is
 * missing, or core no longer knows the token (IDENTITY_SESSION_INVALID).
 * A 429 or a 5xx is a moment's trouble, to try again.
 */
export function endsSession(thrown: unknown): boolean {
  return (
    thrown instanceof ApiProblem &&
    (thrown.problem.status === 401 || thrown.problem.status === 403)
  );
}

/**
 * Whether a refused refresh ends the session: a 401 or 403 as above, and
 * any other 4xx but 408 and 429, which asking again would not change (an
 * old gateway's 400, a 404). A 408, a 429, a 5xx or no answer is a
 * moment's trouble (ADR 0138, in place of ADR 0132's 401 or 403 only).
 */
export function refreshRefused(thrown: unknown): boolean {
  if (endsSession(thrown)) return true;
  if (!(thrown instanceof ApiProblem)) return false;
  const { status } = thrown.problem;
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}
