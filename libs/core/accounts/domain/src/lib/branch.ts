import { accountById, ancestorsOf, type Account, type Chart } from './account';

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

/** The account and everything above it, the account first. */
const lineOf = (chart: Chart, account: Account): Account[] => [
  account,
  ...ancestorsOf(chart, account),
];

/**
 * Whether a branch may post to an account, as far as branches go.
 *
 * A restricted account takes postings only from the branches it lists, and
 * a branch's own sub-account only from that branch. HIDDEN_IN_BRANCHES does
 * not stop a posting: a branch's sale still posts its VAT to the tax
 * control account. It only keeps the account out of what branch staff see
 * and choose from (isVisibleInBranch).
 */
export const branchMayPostTo = (
  chart: Chart,
  account: Account,
  branchId: string,
): boolean =>
  lineOf(chart, account).every(
    (item) =>
      (item.ownerBranchId === null || item.ownerBranchId === branchId) &&
      (item.branchPolicy !== 'BRANCH_RESTRICTED' ||
        (item.allowedBranchIds ?? []).includes(branchId)),
  );

/**
 * Whether an account appears in a branch's own view of the chart: its
 * lists, its pickers, its branch reports' account choosers.
 */
export const isVisibleInBranch = (
  chart: Chart,
  account: Account,
  branchId: string,
): boolean =>
  branchMayPostTo(chart, account, branchId) &&
  lineOf(chart, account).every(
    (item) => item.branchPolicy !== 'HIDDEN_IN_BRANCHES',
  );

/**
 * Whether a branch may add a sub-account of its own beneath an account:
 * the account, or something above it, is open to branch sub-accounts, and
 * the branch can see it.
 */
export const branchMayExtend = (
  chart: Chart,
  parent: Account,
  branchId: string,
): boolean =>
  isVisibleInBranch(chart, parent, branchId) &&
  lineOf(chart, parent).some(
    (item) => item.branchPolicy === 'BRANCH_EXTENDABLE',
  );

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
export const judgePosting = (
  chart: Chart,
  accountId: string,
  line: { branchId: string; currency?: string | null },
): PostingVerdict => {
  const account = accountById(chart, accountId);
  if (!account) return { allowed: false, reason: 'not_found' };
  if (account.status !== 'ACTIVE')
    return { allowed: false, reason: 'archived' };
  if (!account.isPostable) return { allowed: false, reason: 'not_postable' };
  if (!branchMayPostTo(chart, account, line.branchId)) {
    return { allowed: false, reason: 'branch' };
  }
  if (
    account.currency !== null &&
    line.currency !== undefined &&
    line.currency !== null &&
    line.currency !== account.currency
  ) {
    return { allowed: false, reason: 'currency' };
  }
  return { allowed: true };
};
