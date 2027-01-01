import {
  findPasswordProblems,
  type PasswordContext,
} from '@hk/contracts/core-api';
import { DomainError, err, ok, type Result } from '@hk/platform/universal';
import { IDENTITY_ERRORS } from './errors';

// The rule itself lives in the contracts, where the clients read it too
// (ADR 0134). Core's code keeps importing it from here.
export {
  PASSWORD_PROBLEMS,
  PASSWORD_RULES,
  findPasswordProblems,
  type PasswordContext,
  type PasswordProblem,
} from '@hk/contracts/core-api';

/**
 * Checks a new password. The error lists which rules were broken, by name,
 * so a form can say exactly what to fix. It never contains the password.
 */
export const checkPassword = (
  password: unknown,
  context: PasswordContext = {},
): Result<string> => {
  const problems = findPasswordProblems(password, context);
  if (problems.length > 0) {
    return err(
      new DomainError(
        IDENTITY_ERRORS.PASSWORD_WEAK,
        'The password does not meet the rules.',
        { details: { problems: problems.join(',') } },
      ),
    );
  }
  return ok(password as string);
};
