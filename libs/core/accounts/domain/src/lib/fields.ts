import {
  ACCOUNT_TYPES,
  BRANCH_POLICIES,
  type AccountType,
  type BranchPolicy,
} from '@hk/country-packs/kernel';
import {
  DomainError,
  err,
  ok,
  parseLocalizedText,
  type DomainErrorKind,
  type LocalizedText,
  type Result,
} from '@hk/platform/universal';
import { ACCOUNT_RULES } from './account';
import { ACCOUNT_ERRORS } from './errors';

/**
 * What kind of refusal each code is, whoever gives it. A code not listed
 * says that a value is wrong. These say that the request is sound and the
 * chart, as it stands, does not allow it.
 */
const KINDS: Readonly<Record<string, DomainErrorKind>> = {
  [ACCOUNT_ERRORS.ACCOUNT_NOT_FOUND]: 'not-found',
  [ACCOUNT_ERRORS.BRANCH_NOT_ALLOWED]: 'forbidden',
  [ACCOUNT_ERRORS.CODE_TAKEN]: 'conflict',
  [ACCOUNT_ERRORS.CURRENCY_FIXED]: 'conflict',
  [ACCOUNT_ERRORS.PARENT_ARCHIVED]: 'conflict',
  [ACCOUNT_ERRORS.PARENT_NEEDS_HEIR]: 'conflict',
  [ACCOUNT_ERRORS.HEIR_NOT_NEEDED]: 'conflict',
  [ACCOUNT_ERRORS.LOCKED]: 'conflict',
  [ACCOUNT_ERRORS.BRANCH_POLICY_IN_USE]: 'conflict',
  [ACCOUNT_ERRORS.ROLE_NEEDS_POSTABLE]: 'conflict',
  [ACCOUNT_ERRORS.ROLE_LOCKED]: 'conflict',
  [ACCOUNT_ERRORS.ROLE_REQUIRED]: 'conflict',
  [ACCOUNT_ERRORS.HOLDS_ROLE]: 'conflict',
  [ACCOUNT_ERRORS.HAS_CHILDREN]: 'conflict',
  [ACCOUNT_ERRORS.HAS_POSTINGS]: 'conflict',
  [ACCOUNT_ERRORS.BALANCE_NOT_ZERO]: 'conflict',
  [ACCOUNT_ERRORS.ARCHIVED]: 'conflict',
  [ACCOUNT_ERRORS.CHANGED_MEANWHILE]: 'conflict',
};

/**
 * The checks on one field of an account. Used when an account is added or
 * changed, when a template is turned into a chart, and when a chart is
 * imported, so a value is judged the same way wherever it comes from.
 */

export const accountFailure = (
  code: string,
  message: string,
  details?: Record<string, string | number | boolean | null>,
): DomainError =>
  new DomainError(code, message, { kind: KINDS[code], details });

const CODE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * An account's code: letters, digits, ".", "-" and "_", starting with a
 * letter or a digit, at most 20 characters. Otherwise free: a business
 * numbers its accounts as it likes, unless its country's framework imposes
 * a pattern (SYSCOHADA codes start with their class digit).
 */
export const parseAccountCode = (
  input: unknown,
  pattern?: RegExp | null,
): Result<string> => {
  const code = typeof input === 'string' ? input.trim() : '';
  if (code.length > ACCOUNT_RULES.codeMaxLength || !CODE.test(code)) {
    return err(
      accountFailure(
        ACCOUNT_ERRORS.CODE_INVALID,
        'An account code is up to 20 letters and digits.',
      ),
    );
  }
  // A pattern made with the "g" flag remembers where it stopped; a fresh
  // copy without it gives the same answer every time.
  if (
    pattern &&
    !new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, '')).test(code)
  ) {
    return err(
      accountFailure(
        ACCOUNT_ERRORS.CODE_PATTERN,
        'The code does not follow the numbering your country’s chart requires.',
      ),
    );
  }
  return ok(code);
};

/** An account's name: English and French are both needed. */
export const parseAccountName = (input: unknown): Result<LocalizedText> => {
  const parsed = parseLocalizedText(input);
  return parsed.ok
    ? parsed
    : err(
        accountFailure(
          ACCOUNT_ERRORS.NAME_INVALID,
          'An account needs a name in English and in French.',
        ),
      );
};

export const isAccountType = (value: unknown): value is AccountType =>
  typeof value === 'string' &&
  (ACCOUNT_TYPES as readonly string[]).includes(value);

export const isBranchPolicy = (value: unknown): value is BranchPolicy =>
  typeof value === 'string' &&
  (BRANCH_POLICIES as readonly string[]).includes(value);

const SUBTYPE = /^[A-Z][A-Z0-9_]*$/;

/** A subtype as the packs write them: "BANK", "VAT_OUTPUT". */
export const parseSubtype = (input: unknown): Result<string> => {
  const subtype = typeof input === 'string' ? input.trim() : '';
  return subtype.length <= ACCOUNT_RULES.subtypeMaxLength &&
    SUBTYPE.test(subtype)
    ? ok(subtype)
    : err(
        accountFailure(
          ACCOUNT_ERRORS.SUBTYPE_INVALID,
          'A subtype is capital letters, digits and underscores.',
        ),
      );
};

const CURRENCY = /^[A-Z]{3}$/;

/** A currency an account is restricted to, or null for none. */
export const parseAccountCurrency = (input: unknown): Result<string | null> => {
  if (input === null || input === undefined || input === '') return ok(null);
  return typeof input === 'string' && CURRENCY.test(input)
    ? ok(input)
    : err(
        accountFailure(
          ACCOUNT_ERRORS.CURRENCY_INVALID,
          'A currency is a three-letter code.',
        ),
      );
};

/**
 * Checks a branch policy with the list of branches that goes with it. Only
 * BRANCH_RESTRICTED has a list, and it must name at least one branch.
 */
export const parseBranchPolicy = (
  policy: unknown,
  allowedBranchIds: unknown,
): Result<{
  branchPolicy: BranchPolicy;
  allowedBranchIds: readonly string[] | null;
}> => {
  const invalid = () =>
    err(
      accountFailure(
        ACCOUNT_ERRORS.BRANCH_POLICY_INVALID,
        'The branch policy, or its list of branches, is not valid.',
      ),
    );
  if (!isBranchPolicy(policy)) return invalid();
  const given =
    allowedBranchIds === null || allowedBranchIds === undefined
      ? null
      : allowedBranchIds;
  if (policy !== 'BRANCH_RESTRICTED') {
    return given === null || (Array.isArray(given) && given.length === 0)
      ? ok({ branchPolicy: policy, allowedBranchIds: null })
      : invalid();
  }
  if (
    !Array.isArray(given) ||
    given.length === 0 ||
    given.length > ACCOUNT_RULES.maxAllowedBranches ||
    given.some((id) => typeof id !== 'string' || id.trim() === '') ||
    new Set(given).size !== given.length
  ) {
    return invalid();
  }
  return ok({
    branchPolicy: policy,
    allowedBranchIds: [...(given as string[])],
  });
};
