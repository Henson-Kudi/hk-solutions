import { DomainError, err, ok, type Result } from '@hk/platform/universal';
import type { AccountRole } from './auxiliary';
import type { Contact } from './contact';
import { CONTACT_ERRORS } from './errors';

/** Changes to the auxiliary accounts of one contact. See auxiliary.ts. */

/** The accounts still waiting for a number, in the order numbers are given. */
export const accountsAwaitingNumbers = (contact: Contact): AccountRole[] =>
  contact.accounts
    .filter((account) => account.number === null)
    .map((account) => account.role);

/** Gives an account its number. One that already has one keeps it. */
export const numberAccount = (
  contact: Contact,
  role: AccountRole,
  number: string,
): Contact => ({
  ...contact,
  accounts: contact.accounts.map((account) =>
    account.role === role && account.number === null
      ? { ...account, number }
      : account,
  ),
});

/** What the chart says about an account a contact's account may sit under. */
export interface CollectiveCandidate {
  exists: boolean;
  /** Active, with no sub-accounts. */
  postable: boolean;
  /** Of the type the role's own account has: an asset for customers, a liability for suppliers. */
  sameTypeAsRole: boolean;
  /** A branch's own account. */
  branchOwned: boolean;
}

/**
 * Puts one auxiliary account under another collective account, or back
 * under the role's own with null. The chart's facts come from core/accounts.
 */
export const planCollectiveAccount = (
  contact: Contact,
  role: AccountRole,
  collectiveAccountId: string | null,
  candidate: CollectiveCandidate | null,
): Result<Contact> => {
  const invalid = (reason: string) =>
    err(
      new DomainError(CONTACT_ERRORS.FIELD_INVALID, 'A field is not valid.', {
        details: { field: 'collectiveAccountId', reason },
      }),
    );
  if (!contact.accounts.some((account) => account.role === role)) {
    return invalid('role_missing');
  }
  if (collectiveAccountId !== null) {
    if (!candidate || !candidate.exists) return invalid('account_missing');
    if (!candidate.postable) return invalid('account_not_postable');
    if (!candidate.sameTypeAsRole) return invalid('account_type');
    if (candidate.branchOwned) return invalid('account_branch_owned');
  }
  return ok({
    ...contact,
    accounts: contact.accounts.map((account) =>
      account.role === role ? { ...account, collectiveAccountId } : account,
    ),
  });
};
