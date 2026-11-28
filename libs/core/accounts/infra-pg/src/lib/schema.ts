import { tenantColumns } from '@hk/platform/db';
import { boolean, text, uuid, type PgSchema } from 'drizzle-orm/pg-core';

/**
 * The chart of accounts: one row per account of a business.
 *
 *   export const accounts = accountsTables(core);
 *
 * Needs Henson's line-by-line review, like every table definition that
 * becomes a migration.
 *
 * NOT YET A TABLE TO USE. This is a money-path row (plan row 3.4), so its
 * failure-path tests were merged first. What is here is the columns only:
 * no unique index, no key, no check and no row-level security policy. The
 * failure-path tests in pg-accounts.failure.spec.ts name each of those and
 * fail until the implementation adds them.
 */
export const accountsTables = (schema: PgSchema) => {
  const accounts = schema.table('accounts', {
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
  });

  return { accounts };
};

export type AccountsTables = ReturnType<typeof accountsTables>;
