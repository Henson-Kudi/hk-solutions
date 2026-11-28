import type {
  AccountType,
  BranchPolicy,
  SystemRole,
} from '@hk/country-packs/kernel';
import type { LocalizedText } from '@hk/platform/universal';

/**
 * The chart of accounts of a business.
 *
 * There is one chart per business, and branches never get a copy. An
 * account is a line of the chart; accounts nest to any depth, and only the
 * ones with no sub-accounts ("leaves") can be posted to.
 *
 * Products never name an account by its code. They name a system role
 * ("ar.trade"), and the chart says which account holds it. So a business
 * can renumber or rename its accounts, or bring its own chart, without
 * breaking a single posting.
 */
export const ACCOUNT_RULES = {
  codeMaxLength: 20,
  subtypeMaxLength: 40,
  /** How deep sub-accounts may nest. The same limit as a pack's template. */
  maxDepth: 12,
  /** The most accounts one chart may hold. */
  maxAccounts: 5000,
  /** The most branches an account can be restricted to. */
  maxAllowedBranches: 200,
} as const;

export const ACCOUNT_STATUSES = ['ACTIVE', 'ARCHIVED'] as const;

export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

export interface Account {
  id: string;
  /** Unique in the business. "411100" in a SYSCOHADA chart, "1210" in an IFRS one. */
  code: string;
  name: LocalizedText;
  type: AccountType;
  /** Defined by the country's pack: "BANK", "CASH", "AR", "VAT_OUTPUT". */
  subtype: string;
  /** For statutory reports: the SYSCOHADA class, for example. */
  frameworkClass: string | null;
  parentId: string | null;
  /**
   * Whether journals can be posted to it. True exactly when it has no
   * active sub-account: a parent is never posted to.
   */
  isPostable: boolean;
  /** The role posting rules find this account by, when it holds one. */
  systemRole: SystemRole | null;
  /** System and control accounts: code, role and subtype are fixed, and it cannot be removed. */
  locked: boolean;
  branchPolicy: BranchPolicy;
  /** The branches a BRANCH_RESTRICTED account is for. Null for every other policy. */
  allowedBranchIds: readonly string[] | null;
  /** The branch that added this sub-account for itself, or null. */
  ownerBranchId: string | null;
  /** Restricts the account to one currency: a bank account, for example. */
  currency: string | null;
  status: AccountStatus;
  version: number;
}

/** A whole chart: every account of one business. */
export type Chart = readonly Account[];

export const accountById = (chart: Chart, id: string): Account | undefined =>
  chart.find((account) => account.id === id);

/** The direct sub-accounts of an account. */
export const childrenOf = (chart: Chart, id: string): Account[] =>
  chart.filter((account) => account.parentId === id);

/** The direct sub-accounts that are still active. */
export const activeChildrenOf = (chart: Chart, id: string): Account[] =>
  childrenOf(chart, id).filter((account) => account.status === 'ACTIVE');

/**
 * The accounts above one, nearest first. Stops at a missing parent or when
 * it meets an account twice, so a broken chart cannot hang it.
 */
export const ancestorsOf = (chart: Chart, account: Account): Account[] => {
  const ancestors: Account[] = [];
  const seen = new Set<string>([account.id]);
  let parentId = account.parentId;
  while (parentId !== null) {
    const parent = accountById(chart, parentId);
    if (!parent || seen.has(parent.id)) break;
    ancestors.push(parent);
    seen.add(parent.id);
    parentId = parent.parentId;
  }
  return ancestors;
};

/** How many accounts are above one: 0 for a top-level account. */
export const depthOf = (chart: Chart, account: Account): number =>
  ancestorsOf(chart, account).length;

/** Every account beneath one, at any depth. */
export const descendantsOf = (chart: Chart, id: string): Account[] => {
  const found: Account[] = [];
  const seen = new Set<string>([id]);
  let frontier = [id];
  while (frontier.length > 0) {
    const next: string[] = [];
    for (const account of chart) {
      if (
        account.parentId !== null &&
        frontier.includes(account.parentId) &&
        !seen.has(account.id)
      ) {
        found.push(account);
        seen.add(account.id);
        next.push(account.id);
      }
    }
    frontier = next;
  }
  return found;
};

/** The account holding a role, or undefined when none does. */
export const accountWithRole = (
  chart: Chart,
  role: SystemRole,
): Account | undefined => chart.find((account) => account.systemRole === role);
