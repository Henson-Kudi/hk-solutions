import { tenantColumns, tenantIsolation } from '@hk/platform/db';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  text,
  unique,
  uniqueIndex,
  uuid,
  type PgSchema,
} from 'drizzle-orm/pg-core';

/**
 * The chart of accounts: one row per account of a business.
 *
 *   export const accounts = accountsTables(core);
 *
 * Needs Henson's line-by-line review, like every table definition that
 * becomes a migration.
 *
 * `accounts` is tenant-scoped: it has the tenant columns and the row-level
 * security policy, and is reached through ScopedRepository.
 *
 * The rules of a chart are core/accounts/domain's, and the use cases apply
 * them before anything is written. The constraints here are a second wall
 * for the rules that can be said about one row or by an index: whatever
 * code writes to this table, two accounts never share a code or a role, an
 * account's parent is an account of the same business, and a role never
 * sits on an account that cannot be posted to. Rules about a whole chart
 * (a parent is not postable, a sub-account has its parent's type) cannot
 * be said this way and are the use cases' alone.
 */
export const accountsTables = (schema: PgSchema) => {
  const accounts = schema.table(
    'accounts',
    {
      ...tenantColumns,
      /** "411100", "1210". Unique in the business. */
      code: text('code').notNull(),
      nameEn: text('name_en').notNull(),
      nameFr: text('name_fr').notNull(),
      nameAr: text('name_ar'),
      /** ASSET, LIABILITY, EQUITY, INCOME or EXPENSE. Never changes. */
      type: text('type').notNull(),
      /** Defined by the country's pack: "BANK", "CASH", "AR". */
      subtype: text('subtype').notNull(),
      /** For statutory reports: the SYSCOHADA class, for example. */
      frameworkClass: text('framework_class'),
      /** The account this one sits beneath, in the same business. */
      parentId: uuid('parent_id'),
      /** True exactly when it has no active sub-account. */
      isPostable: boolean('is_postable').notNull(),
      /** The role posting rules find this account by: "ar.trade". */
      systemRole: text('system_role'),
      /** A system or control account: code, role and subtype are fixed. */
      locked: boolean('locked').notNull(),
      /** How branches may use it. */
      branchPolicy: text('branch_policy').notNull(),
      /** The branches a BRANCH_RESTRICTED account is for. Null otherwise. */
      allowedBranchIds: uuid('allowed_branch_ids').array(),
      /**
       * The branch that added this sub-account for itself, or null. Not a
       * foreign key into the branches table: that is core/tenancy's.
       */
      ownerBranchId: uuid('owner_branch_id'),
      /** Restricts the account to one currency: a bank account, for example. */
      currency: text('currency'),
      /** "ACTIVE" or "ARCHIVED". */
      status: text('status').notNull(),
    },
    (table) => [
      // One code in a business. An archived account keeps its code: old
      // journals still show it.
      uniqueIndex('accounts_business_code_uq').on(table.businessId, table.code),
      // A role sits on one account.
      uniqueIndex('accounts_business_role_uq')
        .on(table.businessId, table.systemRole)
        .where(sql`${table.systemRole} is not null`),
      // What the parent key below points at.
      unique('accounts_business_id_uq').on(table.businessId, table.id),
      // A parent is an account of the same business, and cannot be removed
      // while accounts sit beneath it.
      foreignKey({
        name: 'accounts_parent_fk',
        columns: [table.businessId, table.parentId],
        foreignColumns: [table.businessId, table.id],
      }),
      index('accounts_parent_idx').on(table.businessId, table.parentId),
      check(
        'accounts_code',
        sql`${table.code} ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,19}$'`,
      ),
      check(
        'accounts_names',
        sql`char_length(${table.nameEn}) between 1 and 200 and char_length(${table.nameFr}) between 1 and 200 and (${table.nameAr} is null or char_length(${table.nameAr}) between 1 and 200)`,
      ),
      check(
        'accounts_type',
        sql`${table.type} in ('ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE')`,
      ),
      check(
        'accounts_subtype',
        sql`${table.subtype} ~ '^[A-Z][A-Z0-9_]{0,39}$'`,
      ),
      check('accounts_status', sql`${table.status} in ('ACTIVE', 'ARCHIVED')`),
      check(
        'accounts_branch_policy',
        sql`${table.branchPolicy} in ('INHERIT', 'BRANCH_EXTENDABLE', 'BRANCH_RESTRICTED', 'HIDDEN_IN_BRANCHES')`,
      ),
      // A list of branches goes with a restriction, and only with one.
      check(
        'accounts_allowed_branches',
        sql`(${table.branchPolicy} = 'BRANCH_RESTRICTED') = (${table.allowedBranchIds} is not null) and (${table.allowedBranchIds} is null or cardinality(${table.allowedBranchIds}) between 1 and 200)`,
      ),
      // A branch's own account has no policy of its own.
      check(
        'accounts_branch_owned',
        sql`${table.ownerBranchId} is null or ${table.branchPolicy} = 'INHERIT'`,
      ),
      check(
        'accounts_currency',
        sql`${table.currency} is null or ${table.currency} ~ '^[A-Z]{3}$'`,
      ),
      check('accounts_not_own_parent', sql`${table.parentId} <> ${table.id}`),
      // An archived account is not posted to.
      check(
        'accounts_archived_not_postable',
        sql`${table.status} = 'ACTIVE' or not ${table.isPostable}`,
      ),
      // A role sits where a posting can land: on an active account that can
      // be posted to, and never on a branch's own.
      check(
        'accounts_role_usable',
        sql`${table.systemRole} is null or (${table.isPostable} and ${table.status} = 'ACTIVE' and ${table.ownerBranchId} is null)`,
      ),
      ...tenantIsolation('accounts', table),
    ],
  );

  return { accounts };
};

export type AccountsTables = ReturnType<typeof accountsTables>;
