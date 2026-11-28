import type { ChartTemplate, SystemRole } from '@hk/country-packs/kernel';
import { type Result } from '@hk/platform/universal';
import { type Account, type Chart } from './account';
import { type ChartRules } from './chart-rules';
import { notImplemented } from './not-implemented';

/**
 * Charts from a country's template.
 *
 * A pack's template names accounts by code and links them by parent code.
 * A business's chart is its own copy: every account gets an id, and from
 * then on the business may rename, renumber and extend it. The template is
 * not looked at again, except to propose accounts for roles the business
 * comes to need later.
 */

/**
 * Makes a business's chart from a template: one account per template
 * account, each with a new id, linked as the template links them. The
 * result is checked as a whole, so a template that breaks a rule gives no
 * chart at all.
 */
export const instantiateTemplate: (
  template: ChartTemplate,
  newId: () => string,
  rules?: ChartRules,
) => Result<Account[]> = () => notImplemented();

/**
 * The roles, of those needed, that no account can serve: no active account
 * with no sub-accounts holds them. In the order they were asked for.
 */
export const missingRoles: (
  chart: Chart,
  required: readonly SystemRole[],
) => SystemRole[] = () => notImplemented();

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
      reason: /** The template has no account for this role. */
      | 'not_in_template'
        /** The account with the template's code is in use for something else. */
        | 'code_in_use';
    };

/**
 * Proposes how to give a chart the roles it lacks, from the country's
 * template: turning on a product later needs that product's roles. Nothing
 * is changed here; the proposals are shown, and created on confirmation.
 */
export const proposeAccountsForRoles: (
  template: ChartTemplate,
  chart: Chart,
  roles: readonly SystemRole[],
  newId: () => string,
) => RoleProposal[] = () => notImplemented();
