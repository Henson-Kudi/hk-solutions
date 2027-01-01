import type { ProblemBody } from '@hk/client/forms';

/**
 * Core or the gateway refused: the problem body it answered with. A form
 * reads it with problemOf (ADR 0130).
 */
export class AuthProblem extends Error {
  constructor(readonly problem: ProblemBody) {
    super(problem.code);
    this.name = 'AuthProblem';
  }
}

/** No answer came: the network, or the gateway, is down. */
export class AuthUnreachable extends Error {
  constructor() {
    super('The sign-in service could not be reached');
    this.name = 'AuthUnreachable';
  }
}

/**
 * Whether a refusal of a refresh means the session is over: the cookie is
 * missing, or core no longer knows the token (IDENTITY_SESSION_INVALID).
 * A 429 or a 5xx is a moment's trouble, to try again.
 */
export function endsSession(thrown: unknown): boolean {
  return (
    thrown instanceof AuthProblem &&
    (thrown.problem.status === 401 || thrown.problem.status === 403)
  );
}
