import { isSystemRole } from '@hk/country-packs/kernel';
import {
  ACCOUNT_RULES,
  ACCOUNT_STATUSES,
  accountById,
  activeChildrenOf,
  ancestorsOf,
  type Account,
  type Chart,
} from './account';
import {
  isAccountType,
  parseAccountCode,
  parseAccountCurrency,
  parseAccountName,
  parseBranchPolicy,
  parseSubtype,
} from './fields';

/**
 * The rules a whole chart must keep, checked together.
 *
 * Every change to a chart is planned by a function that keeps these rules
 * (see changes.ts). This check is for charts that arrive whole: one made
 * from a country's template, and one a business imports. It is also what a
 * test uses to show that a planned change left the chart sound.
 */
export const CHART_ISSUES = [
  /** The code is empty, too long or holds characters a code cannot. */
  'code_invalid',
  /** The code does not follow the pattern the country's framework imposes. */
  'code_pattern',
  /** Two accounts have the same code. */
  'code_duplicate',
  'name_invalid',
  'type_invalid',
  'subtype_invalid',
  'currency_invalid',
  'status_invalid',
  /** The account's parent is not in the chart. */
  'parent_missing',
  /** Following the parents leads back to the account itself. */
  'parent_cycle',
  'too_deep',
  /** A sub-account's type is not its parent's. */
  'type_differs_from_parent',
  /** An account with active sub-accounts is marked as one that can be posted to. */
  'parent_is_postable',
  /** An active account with no active sub-account is marked as one that cannot be posted to. */
  'leaf_not_postable',
  /** An active account sits beneath an archived one. */
  'active_under_archived',
  'role_unknown',
  /** Two accounts hold the same role. */
  'role_duplicate',
  /** A role is on an account that cannot be posted to. */
  'role_not_postable',
  /** A role is on an account a branch added for itself. */
  'role_on_branch_account',
  /** The policy is unknown, or its list of branches does not fit it. */
  'branch_policy_invalid',
  /** A branch's own account is not beneath an account open to branch sub-accounts. */
  'branch_account_misplaced',
  /** A branch's own account has a policy of its own. */
  'branch_account_has_policy',
  /** The chart holds more accounts than are allowed. */
  'too_many_accounts',
] as const;

export type ChartIssueKind = (typeof CHART_ISSUES)[number];

export interface ChartIssue {
  kind: ChartIssueKind;
  /** The account at fault, or null for a fault of the chart as a whole. */
  accountId: string | null;
}

export interface ChartRules {
  /** A pattern every code must match, where the country's framework imposes one. */
  codePattern?: RegExp | null;
}

/**
 * Whether following an account's parents leads round in a ring instead of
 * ending at a top-level account.
 */
const parentsNeverEnd = (chart: Chart, account: Account): boolean => {
  const seen = new Set<string>([account.id]);
  let parentId = account.parentId;
  while (parentId !== null) {
    if (seen.has(parentId)) return true;
    seen.add(parentId);
    parentId = accountById(chart, parentId)?.parentId ?? null;
  }
  return false;
};

/** Everything wrong with a chart. Empty means it is sound. */
export const findChartIssues = (
  chart: Chart,
  rules: ChartRules = {},
): ChartIssue[] => {
  const issues: ChartIssue[] = [];
  const report = (kind: ChartIssueKind, account: Account | null): void => {
    issues.push({ kind, accountId: account?.id ?? null });
  };

  if (chart.length > ACCOUNT_RULES.maxAccounts) {
    report('too_many_accounts', null);
  }

  const codes = new Map<string, number>();
  const roles = new Map<string, number>();
  for (const account of chart) {
    codes.set(account.code, (codes.get(account.code) ?? 0) + 1);
    if (account.systemRole !== null) {
      roles.set(account.systemRole, (roles.get(account.systemRole) ?? 0) + 1);
    }
  }

  for (const account of chart) {
    // ── its own fields ──
    const code = parseAccountCode(account.code);
    if (!code.ok || code.value !== account.code) {
      report('code_invalid', account);
    } else if (!parseAccountCode(account.code, rules.codePattern).ok) {
      report('code_pattern', account);
    }
    if ((codes.get(account.code) ?? 0) > 1) report('code_duplicate', account);
    if (!parseAccountName(account.name).ok) report('name_invalid', account);
    if (!isAccountType(account.type)) report('type_invalid', account);
    if (!parseSubtype(account.subtype).ok) report('subtype_invalid', account);
    if (!parseAccountCurrency(account.currency).ok) {
      report('currency_invalid', account);
    }
    if (!(ACCOUNT_STATUSES as readonly string[]).includes(account.status)) {
      report('status_invalid', account);
    }

    // ── its place in the tree ──
    const ancestors = ancestorsOf(chart, account);
    const parent =
      account.parentId === null ? null : accountById(chart, account.parentId);
    if (account.parentId !== null && !parent) {
      report('parent_missing', account);
    } else if (parent) {
      const ring = parentsNeverEnd(chart, account);
      if (ring) {
        report('parent_cycle', account);
      } else {
        if (ancestors.length >= ACCOUNT_RULES.maxDepth) {
          report('too_deep', account);
        }
        if (parent.type !== account.type) {
          report('type_differs_from_parent', account);
        }
        if (account.status === 'ACTIVE' && parent.status === 'ARCHIVED') {
          report('active_under_archived', account);
        }
      }
    }

    // ── whether it can be posted to ──
    const hasActiveChildren = activeChildrenOf(chart, account.id).length > 0;
    if (hasActiveChildren && account.isPostable) {
      report('parent_is_postable', account);
    }
    if (
      account.status === 'ACTIVE' &&
      !hasActiveChildren &&
      !account.isPostable
    ) {
      report('leaf_not_postable', account);
    }

    // ── its role ──
    if (account.systemRole !== null) {
      if (!isSystemRole(account.systemRole)) report('role_unknown', account);
      if ((roles.get(account.systemRole) ?? 0) > 1) {
        report('role_duplicate', account);
      }
      if (
        hasActiveChildren ||
        !account.isPostable ||
        account.status !== 'ACTIVE'
      ) {
        report('role_not_postable', account);
      }
      if (account.ownerBranchId !== null) {
        report('role_on_branch_account', account);
      }
    }

    // ── branches ──
    const policy = parseBranchPolicy(
      account.branchPolicy,
      account.allowedBranchIds,
    );
    if (
      !policy.ok ||
      // The stored form is exact: null, never an empty list.
      (account.branchPolicy !== 'BRANCH_RESTRICTED' &&
        account.allowedBranchIds !== null)
    ) {
      report('branch_policy_invalid', account);
    }
    if (account.ownerBranchId !== null) {
      if (account.branchPolicy !== 'INHERIT') {
        report('branch_account_has_policy', account);
      }
      if (
        !ancestors.some(
          (ancestor) => ancestor.branchPolicy === 'BRANCH_EXTENDABLE',
        )
      ) {
        report('branch_account_misplaced', account);
      }
    }
  }
  return issues;
};
