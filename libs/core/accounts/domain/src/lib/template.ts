import type {
  ChartTemplate,
  ChartTemplateAccount,
  SystemRole,
} from '@hk/country-packs/kernel';
import { err, ok, type Result } from '@hk/platform/universal';
import { activeChildrenOf, type Account, type Chart } from './account';
import { findChartIssues, type ChartRules } from './chart-rules';
import { ACCOUNT_ERRORS } from './errors';
import { accountFailure } from './fields';

/**
 * Charts from a country's template.
 *
 * A pack's template names accounts by code and links them by parent code.
 * A business's chart is its own copy: every account gets an id, and from
 * then on the business may rename, renumber and extend it. The template is
 * not looked at again, except to propose accounts for roles the business
 * comes to need later.
 */

const fromTemplate = (
  item: ChartTemplateAccount,
  id: string,
  parentId: string | null,
  isPostable: boolean,
): Account => ({
  id,
  code: item.code,
  name: item.name,
  type: item.type,
  subtype: item.subtype,
  frameworkClass: item.frameworkClass ?? null,
  parentId,
  isPostable,
  systemRole: item.systemRole ?? null,
  locked: item.locked ?? false,
  branchPolicy: item.branchPolicy ?? 'INHERIT',
  allowedBranchIds: null,
  ownerBranchId: null,
  currency: item.currency ?? null,
  status: 'ACTIVE',
  version: 1,
});

/**
 * Makes a business's chart from a template: one account per template
 * account, each with a new id, linked as the template links them. The
 * result is checked as a whole, so a template that breaks a rule gives no
 * chart at all.
 */
export const instantiateTemplate = (
  template: ChartTemplate,
  newId: () => string,
  rules: ChartRules = {},
): Result<Account[]> => {
  const ids = new Map<string, string>();
  for (const item of template.accounts) {
    if (!ids.has(item.code)) ids.set(item.code, newId());
  }
  const parents = new Set(
    template.accounts
      .map((item) => item.parentCode)
      .filter((code): code is string => code !== undefined),
  );
  const chart = template.accounts.map((item) =>
    fromTemplate(
      item,
      // A code used twice gives two accounts with one id: caught below.
      ids.get(item.code) as string,
      item.parentCode === undefined
        ? null
        : // A parent that is not in the template gives an id that names
          // nothing, which the check below reports.
          (ids.get(item.parentCode) ?? `missing:${item.parentCode}`),
      !parents.has(item.code),
    ),
  );
  const issues = findChartIssues(chart, rules);
  if (
    issues.length > 0 ||
    new Set(chart.map((a) => a.id)).size !== chart.length
  ) {
    return err(
      accountFailure(
        ACCOUNT_ERRORS.CHART_INVALID,
        'The chart template breaks the rules of a chart of accounts.',
        {
          template: template.key,
          issues: issues.length,
          first: issues[0]?.kind ?? 'code_duplicate',
        },
      ),
    );
  }
  return ok(chart);
};

/**
 * The roles, of those needed, that no account can serve: no active account
 * with no sub-accounts holds them. In the order they were asked for.
 */
export const missingRoles = (
  chart: Chart,
  required: readonly SystemRole[],
): SystemRole[] =>
  [...new Set(required)].filter(
    (role) =>
      !chart.some(
        (account) =>
          account.systemRole === role &&
          account.status === 'ACTIVE' &&
          account.isPostable &&
          activeChildrenOf(chart, account.id).length === 0,
      ),
  );

export type RoleProposal =
  /** Create these accounts; the last one holds the role. */
  | {
      role: SystemRole;
      action: 'create';
      accounts: Account[];
      /**
       * An existing account that would gain its first sub-account. The use
       * case must check it has no postings before creating beneath it.
       */
      becomesParentId: string | null;
    }
  /** An account with the template's code exists and can take the role. */
  | { role: SystemRole; action: 'assign'; accountId: string }
  /** Nothing can be proposed. The person must choose an account. */
  | {
      role: SystemRole;
      action: 'choose';
      reason:
        /** The template has no account for this role. */
        | 'not_in_template'
        /** The account with the template's code is in use for something else. */
        | 'code_in_use';
    };

/**
 * Proposes how to give a chart the roles it lacks, from the country's
 * template: turning on a product later needs that product's roles. Nothing
 * is changed here; the proposals are shown, and created on confirmation.
 */
export const proposeAccountsForRoles = (
  template: ChartTemplate,
  chart: Chart,
  roles: readonly SystemRole[],
  newId: () => string,
): RoleProposal[] => {
  const byCode = new Map(chart.map((account) => [account.code, account]));
  const inTemplate = new Map(
    template.accounts.map((item) => [item.code, item]),
  );

  return missingRoles(chart, roles).map((role): RoleProposal => {
    const source = template.accounts.find((item) => item.systemRole === role);
    if (!source) return { role, action: 'choose', reason: 'not_in_template' };

    const existing = byCode.get(source.code);
    if (existing) {
      const free =
        existing.status === 'ACTIVE' &&
        existing.isPostable &&
        existing.systemRole === null &&
        existing.ownerBranchId === null &&
        activeChildrenOf(chart, existing.id).length === 0;
      return free
        ? { role, action: 'assign', accountId: existing.id }
        : { role, action: 'choose', reason: 'code_in_use' };
    }

    // Walk up the template until an account the chart already has, making
    // each missing one on the way.
    const missing: ChartTemplateAccount[] = [source];
    let anchor: Account | null = null;
    let parentCode = source.parentCode;
    while (parentCode !== undefined) {
      const inChart = byCode.get(parentCode);
      if (inChart) {
        anchor = inChart;
        break;
      }
      const above = inTemplate.get(parentCode);
      if (!above || missing.includes(above)) break;
      missing.unshift(above);
      parentCode = above.parentCode;
    }
    if (
      anchor &&
      (anchor.status !== 'ACTIVE' ||
        anchor.type !== source.type ||
        anchor.systemRole !== null)
    ) {
      return { role, action: 'choose', reason: 'code_in_use' };
    }

    const accounts: Account[] = [];
    let parentId = anchor?.id ?? null;
    missing.forEach((item, index) => {
      const account = fromTemplate(
        item,
        newId(),
        parentId,
        index === missing.length - 1,
      );
      accounts.push(account);
      parentId = account.id;
    });
    return {
      role,
      action: 'create',
      accounts,
      becomesParentId:
        anchor && activeChildrenOf(chart, anchor.id).length === 0
          ? anchor.id
          : null,
    };
  });
};
