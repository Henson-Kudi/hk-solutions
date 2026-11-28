/**
 * Error codes of the chart of accounts. Each is a stable identifier clients
 * branch on and translate.
 */
export const ACCOUNT_ERRORS = {
  /** The person may not do this to the chart. */
  ACCESS_DENIED: 'ACCOUNTS_ACCESS_DENIED',
  ACCOUNT_NOT_FOUND: 'ACCOUNTS_ACCOUNT_NOT_FOUND',
  /** An account's code is empty, too long, or holds characters a code cannot. */
  CODE_INVALID: 'ACCOUNTS_CODE_INVALID',
  /** The code does not follow the pattern the country's framework imposes. */
  CODE_PATTERN: 'ACCOUNTS_CODE_PATTERN',
  /** The business already has an account with this code. */
  CODE_TAKEN: 'ACCOUNTS_CODE_TAKEN',
  /** An account needs a name in English and in French. */
  NAME_INVALID: 'ACCOUNTS_NAME_INVALID',
  /** The type is not one of the five, or a top-level account was given none. */
  TYPE_INVALID: 'ACCOUNTS_TYPE_INVALID',
  /** A sub-account has the type of its parent. */
  TYPE_DIFFERS_FROM_PARENT: 'ACCOUNTS_TYPE_DIFFERS_FROM_PARENT',
  /** An account's type never changes once it exists. */
  TYPE_FIXED: 'ACCOUNTS_TYPE_FIXED',
  SUBTYPE_INVALID: 'ACCOUNTS_SUBTYPE_INVALID',
  /** The currency is not a three-letter code. */
  CURRENCY_INVALID: 'ACCOUNTS_CURRENCY_INVALID',
  /** The currency of an account with postings cannot change. */
  CURRENCY_FIXED: 'ACCOUNTS_CURRENCY_FIXED',
  /** The parent does not exist. */
  PARENT_NOT_FOUND: 'ACCOUNTS_PARENT_NOT_FOUND',
  /** A sub-account cannot be added under an archived account. */
  PARENT_ARCHIVED: 'ACCOUNTS_PARENT_ARCHIVED',
  /** The chart cannot be nested deeper. */
  TOO_DEEP: 'ACCOUNTS_TOO_DEEP',
  /**
   * The parent has postings, or holds a role. Its first sub-account must be
   * the one that takes them over, so nothing is left on an account that can
   * no longer be posted to.
   */
  PARENT_NEEDS_HEIR: 'ACCOUNTS_PARENT_NEEDS_HEIR',
  /** Only a parent's first sub-account can take over its balance and role. */
  HEIR_NOT_NEEDED: 'ACCOUNTS_HEIR_NOT_NEEDED',
  /** A locked account's code, role and subtype cannot change, and it cannot be removed. */
  LOCKED: 'ACCOUNTS_LOCKED',
  /** The branch policy is not one of the four, or its branch list does not fit it. */
  BRANCH_POLICY_INVALID: 'ACCOUNTS_BRANCH_POLICY_INVALID',
  /**
   * A branch may add accounts only beneath an account that is open to
   * branch sub-accounts, and may change only its own.
   */
  BRANCH_NOT_ALLOWED: 'ACCOUNTS_BRANCH_NOT_ALLOWED',
  /** The policy cannot change while branches have sub-accounts beneath the account. */
  BRANCH_POLICY_IN_USE: 'ACCOUNTS_BRANCH_POLICY_IN_USE',
  /** Not a registered system role. */
  ROLE_UNKNOWN: 'ACCOUNTS_ROLE_UNKNOWN',
  /** A role sits on an account that can be posted to: active, with no sub-accounts. */
  ROLE_NEEDS_POSTABLE: 'ACCOUNTS_ROLE_NEEDS_POSTABLE',
  /** The role is on a locked account and cannot be moved by hand. */
  ROLE_LOCKED: 'ACCOUNTS_ROLE_LOCKED',
  /** A role the business's products need cannot be left without an account. */
  ROLE_REQUIRED: 'ACCOUNTS_ROLE_REQUIRED',
  /** The account holds a role. Move the role to another account first. */
  HOLDS_ROLE: 'ACCOUNTS_HOLDS_ROLE',
  /** The account has sub-accounts that are still active. */
  HAS_CHILDREN: 'ACCOUNTS_HAS_CHILDREN',
  /** An account with postings is never deleted, only archived. */
  HAS_POSTINGS: 'ACCOUNTS_HAS_POSTINGS',
  /** An account is archived only when its balance is zero. */
  BALANCE_NOT_ZERO: 'ACCOUNTS_BALANCE_NOT_ZERO',
  /** The account is archived. */
  ARCHIVED: 'ACCOUNTS_ARCHIVED',
  /** A chart being created or imported breaks a rule. Details say how many. */
  CHART_INVALID: 'ACCOUNTS_CHART_INVALID',
  /** The business already has a chart of accounts. */
  CHART_EXISTS: 'ACCOUNTS_CHART_EXISTS',
  /** The file is not a chart of accounts this can read. Details carry the line. */
  IMPORT_INVALID: 'ACCOUNTS_IMPORT_INVALID',
  /** Roles the business's products need are not mapped to an account. */
  IMPORT_ROLES_UNMAPPED: 'ACCOUNTS_IMPORT_ROLES_UNMAPPED',
  /** Someone else changed it first. Read it again and retry. */
  CHANGED_MEANWHILE: 'ACCOUNTS_CHANGED_MEANWHILE',
} as const;

export type AccountErrorCode =
  (typeof ACCOUNT_ERRORS)[keyof typeof ACCOUNT_ERRORS];
