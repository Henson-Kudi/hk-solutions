import { Checklist } from '@hk/client/design-system';
import {
  PASSWORD_RULES,
  findPasswordProblems,
  type PasswordProblem,
} from '@hk/contracts/core-api';
import { useIntl } from 'react-intl';
import { z } from 'zod';

/** The rules the checklist shows as the person types, in its order. */
const SHOWN = ['length', 'upper', 'lower', 'digit'] as const;

const brokenBy: Record<(typeof SHOWN)[number], readonly PasswordProblem[]> = {
  length: ['too_short', 'too_long'],
  upper: ['no_uppercase'],
  lower: ['no_lowercase'],
  digit: ['no_digit'],
};

/**
 * A new password, checked by core's own rule (ADR 0134). The message names
 * the first rule broken; the two the checklist cannot show, a password
 * everybody tries and one built from the person's own name or number, are
 * said only here. Core checks again, and its word is final.
 */
export const newPassword = (identity: readonly string[] = []) =>
  z.string().superRefine((value, context) => {
    const [first] = findPasswordProblems(value, { identity });
    if (first !== undefined)
      context.addIssue({ code: 'custom', message: `auth.password.${first}` });
  });

export interface PasswordRulesProps {
  readonly password: string;
}

/** The rules of a new password, each ticked once it is met. */
export function PasswordRules({ password }: PasswordRulesProps) {
  const intl = useIntl();
  const problems = findPasswordProblems(password);
  return (
    <Checklist
      label={intl.formatMessage({ id: 'auth.password.rules' })}
      items={SHOWN.map((rule) => ({
        id: rule,
        label: intl.formatMessage(
          { id: `auth.password.rule.${rule}` },
          { min: PASSWORD_RULES.minLength },
        ),
        met: !brokenBy[rule].some((problem) => problems.includes(problem)),
      }))}
    />
  );
}
