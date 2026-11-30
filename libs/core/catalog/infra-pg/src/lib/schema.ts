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
 * The catalog tables: units of measure and categories (ADR 0036).
 *
 *   export const catalog = catalogTables(core);
 *
 * Needs Henson's line-by-line review, like every table definition that
 * becomes a migration.
 *
 * Every table is tenant-scoped: it has the tenant columns and the
 * row-level security policy, and is reached through ScopedRepository.
 * System units are not stored: they are the same for every business.
 */
export const catalogTables = (schema: PgSchema) => {
  const units = schema.table(
    'catalog_units',
    {
      ...tenantColumns,
      name: text('name').notNull(),
      /** The name without case, accents or punctuation: unique per business. */
      nameKey: text('name_key').notNull(),
      abbreviation: text('abbreviation'),
      kind: text('kind').notNull(),
      /** Whether quantities in it may have decimals. */
      fractional: boolean('fractional').notNull(),
      status: text('status').notNull(),
    },
    (table) => [
      unique('catalog_units_business_id_uq').on(table.businessId, table.id),
      uniqueIndex('catalog_units_name_uq').on(table.businessId, table.nameKey),
      check(
        'catalog_units_kind',
        sql`${table.kind} in ('QUANTITY', 'WEIGHT', 'VOLUME', 'LENGTH', 'CUSTOM')`,
      ),
      check(
        'catalog_units_status',
        sql`${table.status} in ('ACTIVE', 'ARCHIVED')`,
      ),
      check(
        'catalog_units_name',
        sql`char_length(${table.name}) between 1 and 50 and ${table.nameKey} <> ''`,
      ),
      check(
        'catalog_units_abbreviation',
        sql`${table.abbreviation} is null or char_length(${table.abbreviation}) between 1 and 10`,
      ),
      ...tenantIsolation('catalog_units', table),
    ],
  );

  const categories = schema.table(
    'catalog_categories',
    {
      ...tenantColumns,
      name: text('name').notNull(),
      /** The name without case, accents or punctuation: unique under one parent. */
      nameKey: text('name_key').notNull(),
      description: text('description'),
      /** Null at the top. */
      parentId: uuid('parent_id'),
      status: text('status').notNull(),
    },
    (table) => [
      unique('catalog_categories_business_id_uq').on(
        table.businessId,
        table.id,
      ),
      // "At the top" is one parent too: coalesce makes it one value.
      uniqueIndex('catalog_categories_name_uq').on(
        table.businessId,
        sql`coalesce(${table.parentId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
        table.nameKey,
      ),
      index('catalog_categories_parent_idx').on(
        table.businessId,
        table.parentId,
      ),
      // A parent is a category of the same business, and is not deleted
      // while it has sub-categories.
      foreignKey({
        name: 'catalog_categories_parent_fk',
        columns: [table.businessId, table.parentId],
        foreignColumns: [table.businessId, table.id],
      }),
      check(
        'catalog_categories_not_own_parent',
        sql`${table.parentId} is null or ${table.parentId} <> ${table.id}`,
      ),
      check(
        'catalog_categories_status',
        sql`${table.status} in ('ACTIVE', 'ARCHIVED')`,
      ),
      check(
        'catalog_categories_name',
        sql`char_length(${table.name}) between 1 and 100 and ${table.nameKey} <> ''`,
      ),
      ...tenantIsolation('catalog_categories', table),
    ],
  );

  return { units, categories };
};

export type CatalogTables = ReturnType<typeof catalogTables>;
