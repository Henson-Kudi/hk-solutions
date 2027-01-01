import { branchColumn, tenantColumns, tenantIsolation } from '@hk/platform/db';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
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
 * `businesses`, `branches`, `warehouses` and `settings` ARE tenant-scoped: they have
 * the tenant columns and the row-level security policy, and are reached
 * through ScopedRepository. A business's row holds its registration
 * numbers, and is that business's data. Its `id` is its own `business_id`,
 * so each business sees exactly one row: its own. Its branches and
 * warehouses are the places it works in, and nobody else's to see.
 *
 * `tenants` is NOT, on purpose, nor is `registration_fingerprints` (below,
 * ADR 0141); they are the only two. An account is the root
 * that businesses hang from: it exists before its first business and spans
 * all of them, so it cannot belong to one. It holds the least an account
 * needs: a name, its owner, and how many businesses it has. Nothing about
 * any business. Both are listed in TENANCY_GLOBAL_TABLES for the tenancy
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
      /** IANA: "Africa/Douala". The zone the business's days are counted in. */
      timeZone: text('time_zone').notNull(),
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
      // An area and a place, as IANA writes them. Which zones a country has
      // is the pack's to say.
      check(
        'businesses_time_zone',
        sql`${table.timeZone} ~ '^[A-Za-z_]+(/[A-Za-z0-9_+-]+)+$' and char_length(${table.timeZone}) <= 64`,
      ),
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

  const branches = schema.table(
    'branches',
    {
      ...tenantColumns,
      name: text('name').notNull(),
      /** Printed inside document numbers: capitals and digits only. */
      code: text('code').notNull(),
      /** The branch the business started with. Exactly one per business. */
      isMain: boolean('is_main').notNull(),
      /** "active" or "archived". */
      status: text('status').notNull(),
      openedAt: timestamp('opened_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
    },
    (table) => [
      // One name, whatever the case, and one code, in a business. An
      // archived branch keeps both: its records still carry them.
      uniqueIndex('branches_business_name_uq').on(
        table.businessId,
        sql`lower(${table.name})`,
      ),
      uniqueIndex('branches_business_code_uq').on(table.businessId, table.code),
      // One main branch in a business.
      uniqueIndex('branches_business_main_uq')
        .on(table.businessId)
        .where(sql`${table.isMain}`),
      check('branches_status', sql`${table.status} in ('active', 'archived')`),
      check('branches_code', sql`${table.code} ~ '^[A-Z0-9]{2,8}$'`),
      check('branches_name', sql`char_length(${table.name}) between 2 and 60`),
      // The main branch is never archived.
      check(
        'branches_main_open',
        sql`not ${table.isMain} or ${table.status} = 'active'`,
      ),
      ...tenantIsolation('branches', table),
    ],
  );

  const warehouses = schema.table(
    'warehouses',
    {
      ...tenantColumns,
      /**
       * The branch it belongs to. A warehouse does not move between
       * branches. Not a foreign key, as elsewhere here: a branch is never
       * deleted, only archived, and the use case checks the branch is one
       * of this business's before a warehouse is added to it.
       */
      branchId: uuid('branch_id').notNull(),
      name: text('name').notNull(),
      code: text('code').notNull(),
      /** "active" or "archived". */
      status: text('status').notNull(),
      openedAt: timestamp('opened_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
    },
    (table) => [
      // One name and one code in the whole business, not per branch: a
      // stock report names a warehouse without naming its branch.
      uniqueIndex('warehouses_business_name_uq').on(
        table.businessId,
        sql`lower(${table.name})`,
      ),
      uniqueIndex('warehouses_business_code_uq').on(
        table.businessId,
        table.code,
      ),
      index('warehouses_business_branch_idx').on(
        table.businessId,
        table.branchId,
      ),
      check(
        'warehouses_status',
        sql`${table.status} in ('active', 'archived')`,
      ),
      check('warehouses_code', sql`${table.code} ~ '^[A-Z0-9]{2,8}$'`),
      check(
        'warehouses_name',
        sql`char_length(${table.name}) between 2 and 60`,
      ),
      ...tenantIsolation('warehouses', table),
    ],
  );

  const settings = schema.table(
    'settings',
    {
      ...tenantColumns,
      /**
       * Null for the business's own layer; a branch's id for what that
       * branch chose instead.
       */
      ...branchColumn,
      /** Which setting: "sales.preorders". */
      key: text('key').notNull(),
      /** Only the fields this layer sets. The rest come from the layer below. */
      values: jsonb('values').notNull(),
    },
    (table) => [
      // One layer per setting for the business, and one per branch. Two
      // indexes, because a unique index treats two NULL branches as
      // different rows.
      uniqueIndex('settings_business_layer_uq')
        .on(table.businessId, table.key)
        .where(sql`${table.branchId} is null`),
      uniqueIndex('settings_branch_layer_uq')
        .on(table.businessId, table.key, table.branchId)
        .where(sql`${table.branchId} is not null`),
      check(
        'settings_key',
        sql`${table.key} ~ '^[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)+$' and char_length(${table.key}) <= 80`,
      ),
      check('settings_values', sql`jsonb_typeof(${table.values}) = 'object'`),
      ...tenantIsolation('settings', table),
    ],
  );

  /**
   * The ID numbers of every business, as keyed fingerprints, for HK's staff
   * to find a number held in two accounts or more (ADR 0141). Global, on
   * purpose: row-level security hides each business's registration from
   * every other, so the question cannot be asked behind it.
   *
   * It holds the least that answers it: the business and its account, the
   * country and field, and an HMAC-SHA256 of the number under a key only
   * core has. Never the number, never a name. It is written in the same
   * transaction as the business it mirrors, and only says where to look: the
   * business itself, read inside its own wall, says what it is.
   */
  const registrationFingerprints = schema.table(
    'registration_fingerprints',
    {
      businessId: uuid('business_id').notNull(),
      tenantId: uuid('tenant_id').notNull(),
      country: text('country').notNull(),
      /** The pack field's key: "niu". */
      field: text('field').notNull(),
      /** Hex HMAC-SHA256 of the country, the field and the canonical number. */
      fingerprint: text('fingerprint').notNull(),
      updatedAt: timestamp('updated_at', { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      primaryKey({
        name: 'registration_fingerprints_pk',
        columns: [table.businessId, table.field],
      }),
      index('registration_fingerprints_match_idx').on(
        table.country,
        table.field,
        table.fingerprint,
      ),
      check(
        'registration_fingerprints_fingerprint',
        sql`${table.fingerprint} ~ '^[0-9a-f]{64}$'`,
      ),
    ],
  );

  return {
    tenants,
    businesses,
    branches,
    warehouses,
    settings,
    registrationFingerprints,
  };
};

export type TenancyTables = ReturnType<typeof tenancyTables>;

/**
 * The two tenancy tables that are global, as "table" names for the tenancy
 * schema check's exempt list. `businesses`, `branches`, `warehouses` and
 * `settings` are not on it and must never be.
 */
export const TENANCY_GLOBAL_TABLES = [
  'tenants',
  'registration_fingerprints',
] as const;
