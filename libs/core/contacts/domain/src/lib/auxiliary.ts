import { DomainError, err, ok, type Result } from '@hk/platform/universal';
import { CONTACT_ERRORS } from './errors';
import type { ContactRole } from './roles';

/**
 * Auxiliary accounts: the account each customer and each supplier has.
 *
 * The chart of accounts keeps one collective account for customers (411 in
 * SYSCOHADA) and one for suppliers (401). What each customer owes is kept
 * apart from the chart, in the auxiliary ledger: the lines of the
 * collective account that name that customer. The collective account
 * always equals the sum of its auxiliary accounts.
 *
 * A contact who is both a customer and a supplier has two auxiliary
 * accounts, one under each collective account. SYSCOHADA says so in so
 * many words: only the sales go to the customers' account, the other
 * operations to the accounts they concern (Acte uniforme, comptes 40 and
 * 41, commentaires). They are never netted silently.
 *
 * An auxiliary account has a number: a prefix and a sequence, one sequence
 * per role and business. The prefix is the merchant's choice; by default
 * it is the code of the collective account. A new prefix applies to the
 * next number given, and never renumbers an account.
 *
 * Each auxiliary account also names its collective account: by default the
 * account that holds the role's posting role, but a group company may be
 * kept under 4112 rather than 4111, a ministry under 4114.
 */

/** The roles that carry an auxiliary account. */
export const ACCOUNT_ROLES = ['customer', 'supplier'] as const;
export type AccountRole = (typeof ACCOUNT_ROLES)[number];

export const isAccountRole = (role: ContactRole): role is AccountRole =>
  (ACCOUNT_ROLES as readonly string[]).includes(role);

export interface AuxiliaryAccount {
  role: AccountRole;
  /**
   * "4111-00042". Null until the server gives it: a contact created on a
   * device that is offline waits for its number.
   */
  number: string | null;
  /** The collective account. Null: the one that holds the role's posting role. */
  collectiveAccountId: string | null;
}

export const AUXILIARY_RULES = {
  prefixMaxLength: 12,
  /** The sequence is written with at least this many digits. */
  sequenceWidth: 5,
} as const;

const PREFIX = /^[A-Za-z0-9]+$/;

/** A prefix the merchant chose: letters and digits, kept as typed, in capitals. */
export const parseAuxiliaryPrefix = (input: unknown): Result<string> => {
  const invalid = err(
    new DomainError(CONTACT_ERRORS.FIELD_INVALID, 'A field is not valid.', {
      details: { field: 'prefix', reason: 'invalid' },
    }),
  );
  if (typeof input !== 'string') return invalid;
  const prefix = input.trim().toUpperCase();
  if (
    prefix === '' ||
    prefix.length > AUXILIARY_RULES.prefixMaxLength ||
    !PREFIX.test(prefix)
  ) {
    return invalid;
  }
  return ok(prefix);
};

/**
 * The number of the `sequence`th account, under a prefix. The separator
 * keeps two prefixes from ever giving the same number: "C" and 100001 is
 * "C-100001", "C1" and 1 is "C1-00001".
 */
export const formatAuxiliaryNumber = (
  prefix: string,
  sequence: number,
): string =>
  `${prefix}-${String(sequence).padStart(AUXILIARY_RULES.sequenceWidth, '0')}`;

/**
 * The auxiliary accounts a contact must have for its roles: the ones it
 * has, and a new one, waiting for its number, for each role that has none.
 * An account whose role was taken away is kept, with its number, so the
 * role coming back finds it again and no number is used twice.
 */
export const accountsFor = (
  roles: readonly ContactRole[],
  accounts: readonly AuxiliaryAccount[],
): AuxiliaryAccount[] => {
  const next = [...accounts];
  for (const role of ACCOUNT_ROLES) {
    if (
      roles.includes(role) &&
      !next.some((account) => account.role === role)
    ) {
      next.push({ role, number: null, collectiveAccountId: null });
    }
  }
  return ACCOUNT_ROLES.flatMap((role) =>
    next.filter((account) => account.role === role),
  );
};
