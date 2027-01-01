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
