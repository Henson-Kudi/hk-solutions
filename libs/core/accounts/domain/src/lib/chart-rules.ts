import { type Chart } from './account';
import { notImplemented } from './not-implemented';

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

/** Everything wrong with a chart. Empty means it is sound. */
export const findChartIssues: (
  chart: Chart,
  rules?: ChartRules,
) => ChartIssue[] = () => notImplemented();
