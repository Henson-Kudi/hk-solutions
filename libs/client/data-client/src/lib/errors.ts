import type { ProblemBody } from './problem';

/**
 * The gateway or a service refused: the problem body it answered with. A
 * form reads it with problemOf, by its `problem`.
 */
export class ApiProblem extends Error {
  constructor(readonly problem: ProblemBody) {
    super(problem.code);
    this.name = 'ApiProblem';
  }
}

/**
 * No answer came: the network or the gateway is down, or the answer took
 * too long. For a write, what happened is unknown: send it again with the
 * same Idempotency-Key, and it is done once.
 */
export class ApiUnreachable extends Error {
  constructor() {
    super('HK Solutions could not be reached');
    this.name = 'ApiUnreachable';
  }
}

/**
 * An answer came that its contract does not describe: the client and the
 * server are of different versions. Which fields, never their values.
 */
export class ApiAnswerInvalid extends Error {
  constructor(
    readonly path: string,
    readonly fields: readonly string[],
  ) {
    super('An answer did not match its contract');
    this.name = 'ApiAnswerInvalid';
  }
}
