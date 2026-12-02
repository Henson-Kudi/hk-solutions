import { tenantColumns, tenantIsolation } from '@hk/platform/db';
import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type PgSchema,
} from 'drizzle-orm/pg-core';

/**
 * The entitlement tables (ADR 0045).
 *
 *   export const entitlements = entitlementsTables(core);
 *
 * Needs Henson's line-by-line review: these rows decide what every
 * business may use.
 *
 * `entitlement_claims` is tenant-scoped like every business table.
 * `entitlement_policy` is NOT, on purpose: it is HK's own setting, one row
 * for the whole platform, and holds no business's data.
 */
export const entitlementsTables = (schema: PgSchema) => {
  const entitlementClaims = schema.table(
    'entitlement_claims',
    {
      ...tenantColumns,
      /** A product key, or "core". */
      product: text('product').notNull(),
      /** "SUBSCRIPTION", "TRIAL" or "GRANT". */
      source: text('source').notNull(),
      /** { "users": 5, "warehouses": 2 }. */
      included: jsonb('included').notNull(),
      startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
      endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
      /** Why HK granted it. */
      reason: text('reason'),
      /** HK's staff member. Not a foreign key: staff are not in a business's data. */
      grantedBy: uuid('granted_by'),
      revokedAt: timestamp('revoked_at', { withTimezone: true }),
      revokedBy: uuid('revoked_by'),
    },
    (table) => [
      // A business tries each product once, ever: a trial taken back still counts.
      uniqueIndex('entitlement_claims_trial_uq')
        .on(table.businessId, table.product)
        .where(sql`${table.source} = 'TRIAL'`),
      // One subscription claim per product: renewing changes its terms.
      uniqueIndex('entitlement_claims_subscription_uq')
        .on(table.businessId, table.product)
        .where(sql`${table.source} = 'SUBSCRIPTION'`),
      index('entitlement_claims_business_idx').on(
        table.businessId,
        table.startsAt,
      ),
      check(
        'entitlement_claims_source',
        sql`${table.source} in ('SUBSCRIPTION', 'TRIAL', 'GRANT')`,
      ),
      check(
        'entitlement_claims_product',
        sql`${table.product} ~ '^[a-z][a-z_]{1,39}$'`,
      ),
      check(
        'entitlement_claims_period',
        sql`${table.endsAt} > ${table.startsAt}`,
      ),
      check(
        'entitlement_claims_included',
        sql`jsonb_typeof(${table.included}) = 'object'`,
      ),
      // A grant says why and who; nothing else carries a reason.
      check(
        'entitlement_claims_grant',
        sql`(${table.source} = 'GRANT') = (${table.reason} is not null and ${table.grantedBy} is not null)`,
      ),
      check(
        'entitlement_claims_reason',
        sql`${table.reason} is null or char_length(${table.reason}) between 10 and 500`,
      ),
      check(
        'entitlement_claims_revoked',
        sql`${table.revokedAt} is not null or ${table.revokedBy} is null`,
      ),
      ...tenantIsolation('entitlement_claims', table),
    ],
  );

  const entitlementPolicy = schema.table(
    'entitlement_policy',
    {
      /** Always "platform": there is one policy. */
      key: text('key').primaryKey(),
      graceDays: integer('grace_days').notNull(),
      readOnlyDays: integer('read_only_days').notNull(),
      version: integer('version').notNull(),
      updatedAt: timestamp('updated_at', { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      check('entitlement_policy_key', sql`${table.key} = 'platform'`),
      check(
        'entitlement_policy_days',
        sql`${table.graceDays} between 0 and 90 and ${table.readOnlyDays} between 0 and 730`,
      ),
      check('entitlement_policy_version', sql`${table.version} >= 1`),
    ],
  );

  return { entitlementClaims, entitlementPolicy };
};

export type EntitlementsTables = ReturnType<typeof entitlementsTables>;

/** The entitlements table outside row-level security, on purpose, and the only one. */
export const ENTITLEMENTS_GLOBAL_TABLES = ['entitlement_policy'] as const;
