import { tenantColumns, tenantIsolation } from '@hk/platform/db';
import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  uuid,
  type PgSchema,
} from 'drizzle-orm/pg-core';

/**
 * The tenancy tables: the accounts ("tenants") and their businesses.
 *
 *   export const tenancy = tenancyTables(core);
 *
 * Needs Henson's line-by-line review, like every table definition that
 * becomes a migration.
 *
 * `businesses` IS tenant-scoped: it has the tenant columns and the
 * row-level security policy, and is reached through ScopedRepository. A
 * business's row holds its registration numbers, and is that business's
 * data. Its `id` is its own `business_id`, so each business sees exactly
 * one row: its own.
 *
 * `tenants` is NOT, on purpose, and is the only one. An account is the root
 * that businesses hang from: it exists before its first business and spans
 * all of them, so it cannot belong to one. It holds the least an account
 * needs: a name, its owner, and how many businesses it has. Nothing about
 * any business. It is listed in TENANCY_GLOBAL_TABLES for the tenancy
 * check.
 */
export const tenancyTables = (schema: PgSchema) => {
  const tenants = schema.table(
    'tenants',
    {
      id: uuid('id').primaryKey(),
      name: text('name').notNull(),
      /**
       * The person who opened the account. Not a foreign key into the users
       * table: the two are written in different kinds of transaction.
       */
      ownerUserId: uuid('owner_user_id').notNull(),
      /** How many businesses the account holds. Kept in step with them. */
      businessCount: integer('business_count').notNull(),
      openedAt: timestamp('opened_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
      updatedAt: timestamp('updated_at', { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      index('tenants_owner_idx').on(table.ownerUserId),
      check('tenants_business_count', sql`${table.businessCount} >= 1`),
      check('tenants_name', sql`char_length(${table.name}) between 2 and 80`),
    ],
  );

  const businesses = schema.table(
    'businesses',
    {
      ...tenantColumns,
      /** The name it trades under. */
      name: text('name').notNull(),
      /** The name on its registration, when it differs. */
      legalName: text('legal_name'),
      /** ISO 3166-1 alpha-2. Decides the country pack. Never changes. */
      country: text('country').notNull(),
      /** A key from the country pack's legal forms. */
      legalForm: text('legal_form').notNull(),
      /** ISO 4217. The currency the books are kept in. Never changes. */
      currency: text('currency').notNull(),
      /** 1 for January to 12 for December. */
      fiscalYearStartMonth: integer('fiscal_year_start_month').notNull(),
      /** "accrual" or "cash". */
      accountingBasis: text('accounting_basis').notNull(),
      /**
       * What the country asks for, keyed by the pack's field keys: tax and
       * trade register numbers among them. These are ID numbers: this
       * column is not for logs, and the audit trail never holds its values.
       */
      registration: jsonb('registration').notNull(),
      /** "SETUP" or "ACTIVE". */
      status: text('status').notNull(),
      /** The set-up steps finished so far. */
      setupStepsDone: text('setup_steps_done').array().notNull(),
      registeredAt: timestamp('registered_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
    },
    (table) => [
      // A business's row is its own: one row per business, whatever is written.
      check('businesses_own_row', sql`${table.id} = ${table.businessId}`),
      check('businesses_status', sql`${table.status} in ('SETUP', 'ACTIVE')`),
      check('businesses_country', sql`${table.country} ~ '^[A-Z]{2}$'`),
      check('businesses_currency', sql`${table.currency} ~ '^[A-Z]{3}$'`),
      check(
        'businesses_fiscal_year',
        sql`${table.fiscalYearStartMonth} between 1 and 12`,
      ),
      check(
        'businesses_accounting_basis',
        sql`${table.accountingBasis} in ('accrual', 'cash')`,
      ),
      check(
        'businesses_setup_steps',
        sql`${table.setupStepsDone} <@ array['chart', 'products']::text[]`,
      ),
      check(
        'businesses_registration',
        sql`jsonb_typeof(${table.registration}) = 'object'`,
      ),
      ...tenantIsolation('businesses', table),
    ],
  );

  return { tenants, businesses };
};

export type TenancyTables = ReturnType<typeof tenancyTables>;

/**
 * The one tenancy table that is global, as a "table" name for the tenancy
 * schema check's exempt list. `businesses` is not on it and must never be.
 */
export const TENANCY_GLOBAL_TABLES = ['tenants'] as const;
