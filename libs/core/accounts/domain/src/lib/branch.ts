import { type Account, type Chart } from './account';
import { notImplemented } from './not-implemented';

/**
 * Branches and the chart (plan section 8.3).
 *
 * There is one chart per business. A branch does not get a copy: each
 * account says, by its branch policy, how branches may use it.
 *
 *   INHERIT             every branch uses the account as it is
 *   BRANCH_EXTENDABLE   a branch may add its own sub-accounts beneath it
 *   BRANCH_RESTRICTED   only the branches it lists may use it
 *   HIDDEN_IN_BRANCHES  for the business as a whole: equity, tax control
 *
 * A policy covers everything beneath the account too. A sub-account a
 * branch added for itself belongs to that branch alone.
 */

/**
 * Whether a branch may post to an account, as far as branches go.
 *
 * A restricted account takes postings only from the branches it lists, and
 * a branch's own sub-account only from that branch. HIDDEN_IN_BRANCHES does
 * not stop a posting: a branch's sale still posts its VAT to the tax
 * control account. It only keeps the account out of what branch staff see
 * and choose from (isVisibleInBranch).
 */
export const branchMayPostTo: (
  chart: Chart,
  account: Account,
  branchId: string,
) => boolean = () => notImplemented();

/**
 * Whether an account appears in a branch's own view of the chart: its
 * lists, its pickers, its branch reports' account choosers.
 */
export const isVisibleInBranch: (
  chart: Chart,
  account: Account,
  branchId: string,
) => boolean = () => notImplemented();

/**
 * Whether a branch may add a sub-account of its own beneath an account:
 * the account, or something above it, is open to branch sub-accounts, and
 * the branch can see it.
 */
export const branchMayExtend: (
  chart: Chart,
  parent: Account,
  branchId: string,
) => boolean = () => notImplemented();

export type PostingVerdict =
  | { allowed: true }
  | {
      allowed: false;
      reason:
        | 'not_found'
        /** Archived accounts take no new postings. */
        | 'archived'
        /** It has sub-accounts: post to one of them. */
        | 'not_postable'
        /** The branch may not use this account. */
        | 'branch'
        /** The account is kept in another currency. */
        | 'currency';
    };

/**
 * Whether a journal line may be posted to an account: it exists, is
 * active, has no sub-accounts, is one the line's branch may use, and is in
 * the line's currency when the account is kept in one.
 */
export const judgePosting: (
  chart: Chart,
  accountId: string,
  line: { branchId: string; currency?: string | null },
) => PostingVerdict = () => notImplemented();
