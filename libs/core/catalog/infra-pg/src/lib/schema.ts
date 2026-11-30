import { tenantColumns, tenantIsolation } from '@hk/platform/db';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  integer,
  jsonb,
  foreignKey,
  index,
  text,
  unique,
  uniqueIndex,
  uuid,
  type PgSchema,
} from 'drizzle-orm/pg-core';

/**
 * The catalog tables: units of measure and categories (ADR 0036); brands,
 * models, attributes, their values and links (ADR 0037); items and their
 * barcodes (ADR 0038); variants and kit parts (ADR 0039).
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

  const brands = schema.table(
    'catalog_brands',
    {
      ...tenantColumns,
      name: text('name').notNull(),
      /** The name without case, accents or punctuation: unique per business. */
      nameKey: text('name_key').notNull(),
      description: text('description'),
      status: text('status').notNull(),
    },
    (table) => [
      unique('catalog_brands_business_id_uq').on(table.businessId, table.id),
      uniqueIndex('catalog_brands_name_uq').on(table.businessId, table.nameKey),
      check(
        'catalog_brands_status',
        sql`${table.status} in ('ACTIVE', 'ARCHIVED')`,
      ),
      check(
        'catalog_brands_name',
        sql`char_length(${table.name}) between 1 and 120 and ${table.nameKey} <> ''`,
      ),
      ...tenantIsolation('catalog_brands', table),
    ],
  );

  const models = schema.table(
    'catalog_models',
    {
      ...tenantColumns,
      brandId: uuid('brand_id').notNull(),
      name: text('name').notNull(),
      /** Unique within the brand. */
      nameKey: text('name_key').notNull(),
      status: text('status').notNull(),
    },
    (table) => [
      unique('catalog_models_business_id_uq').on(table.businessId, table.id),
      uniqueIndex('catalog_models_name_uq').on(
        table.businessId,
        table.brandId,
        table.nameKey,
      ),
      // A model's brand is of the same business; deleting a brand deletes its models.
      foreignKey({
        name: 'catalog_models_brand_fk',
        columns: [table.businessId, table.brandId],
        foreignColumns: [brands.businessId, brands.id],
      }).onDelete('cascade'),
      check(
        'catalog_models_status',
        sql`${table.status} in ('ACTIVE', 'ARCHIVED')`,
      ),
      check(
        'catalog_models_name',
        sql`char_length(${table.name}) between 1 and 120 and ${table.nameKey} <> ''`,
      ),
      ...tenantIsolation('catalog_models', table),
    ],
  );

  const attributes = schema.table(
    'catalog_attributes',
    {
      ...tenantColumns,
      name: text('name').notNull(),
      /** Unique per business. */
      nameKey: text('name_key').notNull(),
      display: text('display').notNull(),
      /** Its place among the attributes, from 0. */
      position: integer('position').notNull(),
      status: text('status').notNull(),
    },
    (table) => [
      unique('catalog_attributes_business_id_uq').on(
        table.businessId,
        table.id,
      ),
      uniqueIndex('catalog_attributes_name_uq').on(
        table.businessId,
        table.nameKey,
      ),
      check(
        'catalog_attributes_display',
        sql`${table.display} in ('CHIPS', 'SWATCHES', 'DROPDOWN')`,
      ),
      check('catalog_attributes_position', sql`${table.position} >= 0`),
      check(
        'catalog_attributes_status',
        sql`${table.status} in ('ACTIVE', 'ARCHIVED')`,
      ),
      check(
        'catalog_attributes_name',
        sql`char_length(${table.name}) between 1 and 100 and ${table.nameKey} <> ''`,
      ),
      ...tenantIsolation('catalog_attributes', table),
    ],
  );

  const values = schema.table(
    'catalog_attribute_values',
    {
      ...tenantColumns,
      attributeId: uuid('attribute_id').notNull(),
      value: text('value').notNull(),
      /** Unique within the attribute. */
      valueKey: text('value_key').notNull(),
      colour: text('colour'),
      position: integer('position').notNull(),
      status: text('status').notNull(),
    },
    (table) => [
      unique('catalog_attribute_values_business_id_uq').on(
        table.businessId,
        table.id,
      ),
      uniqueIndex('catalog_attribute_values_value_uq').on(
        table.businessId,
        table.attributeId,
        table.valueKey,
      ),
      // Deleting an attribute deletes its values.
      foreignKey({
        name: 'catalog_attribute_values_attribute_fk',
        columns: [table.businessId, table.attributeId],
        foreignColumns: [attributes.businessId, attributes.id],
      }).onDelete('cascade'),
      check(
        'catalog_attribute_values_colour',
        sql`${table.colour} is null or ${table.colour} ~ '^#[0-9A-F]{6}$'`,
      ),
      check('catalog_attribute_values_position', sql`${table.position} >= 0`),
      check(
        'catalog_attribute_values_status',
        sql`${table.status} in ('ACTIVE', 'ARCHIVED')`,
      ),
      check(
        'catalog_attribute_values_value',
        sql`char_length(${table.value}) between 1 and 100 and ${table.valueKey} <> ''`,
      ),
      ...tenantIsolation('catalog_attribute_values', table),
    ],
  );

  const links = schema.table(
    'catalog_attribute_links',
    {
      ...tenantColumns,
      categoryId: uuid('category_id').notNull(),
      attributeId: uuid('attribute_id').notNull(),
      required: boolean('required').notNull(),
    },
    (table) => [
      uniqueIndex('catalog_attribute_links_pair_uq').on(
        table.businessId,
        table.categoryId,
        table.attributeId,
      ),
      // An attribute is not deleted while a category is linked to it.
      foreignKey({
        name: 'catalog_attribute_links_attribute_fk',
        columns: [table.businessId, table.attributeId],
        foreignColumns: [attributes.businessId, attributes.id],
      }),
      foreignKey({
        name: 'catalog_attribute_links_category_fk',
        columns: [table.businessId, table.categoryId],
        foreignColumns: [categories.businessId, categories.id],
      }),
      ...tenantIsolation('catalog_attribute_links', table),
    ],
  );

  const AMOUNT = "'^[0-9]{1,10}([.][0-9]{1,4})?$'";

  const items = schema.table(
    'catalog_items',
    {
      ...tenantColumns,
      /** "goods" or "service": fixed once created. */
      kind: text('kind').notNull(),
      name: text('name').notNull(),
      nameKey: text('name_key').notNull(),
      description: text('description'),
      /** The item's code, in capitals: unique in the business, fixed once set. */
      sku: text('sku').notNull(),
      /** How each unit sold is told apart, or null: fixed once created. */
      serial: text('serial'),
      categoryId: uuid('category_id'),
      brandId: uuid('brand_id'),
      modelId: uuid('model_id'),
      /** "system:piece", or a unit of the business. */
      unitId: text('unit_id').notNull(),
      barcode: text('barcode'),
      /**
       * Exact decimals, kept as written with the currency's decimals
       * ("12.50"): text, so they read back the same.
       */
      price: text('price').notNull(),
      cost: text('cost'),
      taxCode: text('tax_code').notNull(),
      tracksStock: boolean('tracks_stock').notNull(),
      /** The item's packagings, in order: name, quantity, barcode, price. */
      packagings: jsonb('packagings').notNull(),
      status: text('status').notNull(),
    },
    (table) => [
      unique('catalog_items_business_id_uq').on(table.businessId, table.id),
      uniqueIndex('catalog_items_sku_uq').on(table.businessId, table.sku),
      index('catalog_items_name_idx').on(
        table.businessId,
        table.nameKey,
        table.id,
      ),
      foreignKey({
        name: 'catalog_items_category_fk',
        columns: [table.businessId, table.categoryId],
        foreignColumns: [categories.businessId, categories.id],
      }),
      foreignKey({
        name: 'catalog_items_brand_fk',
        columns: [table.businessId, table.brandId],
        foreignColumns: [brands.businessId, brands.id],
      }),
      foreignKey({
        name: 'catalog_items_model_fk',
        columns: [table.businessId, table.modelId],
        foreignColumns: [models.businessId, models.id],
      }),
      check(
        'catalog_items_kind',
        sql`${table.kind} in ('goods', 'service', 'kit')`,
      ),
      check(
        'catalog_items_serial',
        sql`${table.serial} is null or (${table.serial} in ('IMEI', 'SERIAL_NUMBER', 'BARCODE') and ${table.kind} = 'goods' and ${table.tracksStock})`,
      ),
      // Services and kits are never stocked.
      check(
        'catalog_items_service_unstocked',
        sql`${table.kind} = 'goods' or not ${table.tracksStock}`,
      ),
      check('catalog_items_sku', sql`${table.sku} ~ '^[A-Z0-9_-]{1,40}$'`),
      check('catalog_items_price', sql.raw(`price ~ ${AMOUNT}`)),
      check('catalog_items_cost', sql.raw(`cost is null or cost ~ ${AMOUNT}`)),
      check(
        'catalog_items_status',
        sql`${table.status} in ('ACTIVE', 'ARCHIVED')`,
      ),
      check(
        'catalog_items_name',
        sql`char_length(${table.name}) between 1 and 200 and ${table.nameKey} <> ''`,
      ),
      check(
        'catalog_items_packagings',
        sql`jsonb_typeof(${table.packagings}) = 'array'`,
      ),
      ...tenantIsolation('catalog_items', table),
    ],
  );

  /**
   * Variants of goods (ADR 0039): "TEL-K3J9QX/2", Black 128 GB. Deleting
   * an item deletes its variants.
   */
  const variants = schema.table(
    'catalog_variants',
    {
      ...tenantColumns,
      itemId: uuid('item_id').notNull(),
      /** Its item's code, "/" and its number: fixed for good. */
      code: text('code').notNull(),
      name: text('name').notNull(),
      /** Unique within the item. */
      nameKey: text('name_key').notNull(),
      /** One value per attribute, in the order of the attributes. */
      values: jsonb('values').notNull(),
      /** Its values' ids, sorted and joined: null for a variant named freely. */
      combination: text('combination'),
      barcode: text('barcode'),
      price: text('price'),
      cost: text('cost'),
      status: text('status').notNull(),
    },
    (table) => [
      unique('catalog_variants_business_id_uq').on(table.businessId, table.id),
      uniqueIndex('catalog_variants_code_uq').on(table.businessId, table.code),
      uniqueIndex('catalog_variants_name_uq').on(
        table.businessId,
        table.itemId,
        table.nameKey,
      ),
      uniqueIndex('catalog_variants_combination_uq').on(
        table.businessId,
        table.itemId,
        table.combination,
      ),
      foreignKey({
        name: 'catalog_variants_item_fk',
        columns: [table.businessId, table.itemId],
        foreignColumns: [items.businessId, items.id],
      }).onDelete('cascade'),
      check(
        'catalog_variants_code',
        sql`${table.code} ~ '^[A-Z0-9_-]{1,40}/[1-9][0-9]*$'`,
      ),
      check(
        'catalog_variants_price',
        sql.raw(`price is null or price ~ ${AMOUNT}`),
      ),
      check(
        'catalog_variants_cost',
        sql.raw(`cost is null or cost ~ ${AMOUNT}`),
      ),
      check(
        'catalog_variants_status',
        sql`${table.status} in ('ACTIVE', 'ARCHIVED')`,
      ),
      check(
        'catalog_variants_name',
        sql`char_length(${table.name}) between 1 and 200 and ${table.nameKey} <> ''`,
      ),
      ...tenantIsolation('catalog_variants', table),
    ],
  );

  /**
   * The parts of kits (ADR 0039): which item, and which of its variants,
   * in what quantity. Deleting a kit deletes its parts; an item or variant
   * a kit names is not deleted.
   */
  const kitParts = schema.table(
    'catalog_kit_parts',
    {
      ...tenantColumns,
      kitId: uuid('kit_id').notNull(),
      itemId: uuid('item_id').notNull(),
      variantId: uuid('variant_id'),
      /** A decimal of the part's base unit, up to three places. */
      quantity: text('quantity').notNull(),
      /** Its place in the kit, from 0. */
      position: integer('position').notNull(),
    },
    (table) => [
      uniqueIndex('catalog_kit_parts_part_uq').on(
        table.businessId,
        table.kitId,
        table.itemId,
        sql`coalesce(${table.variantId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      ),
      index('catalog_kit_parts_item_idx').on(table.businessId, table.itemId),
      foreignKey({
        name: 'catalog_kit_parts_kit_fk',
        columns: [table.businessId, table.kitId],
        foreignColumns: [items.businessId, items.id],
      }).onDelete('cascade'),
      foreignKey({
        name: 'catalog_kit_parts_item_fk',
        columns: [table.businessId, table.itemId],
        foreignColumns: [items.businessId, items.id],
      }),
      foreignKey({
        name: 'catalog_kit_parts_variant_fk',
        columns: [table.businessId, table.variantId],
        foreignColumns: [variants.businessId, variants.id],
      }),
      check(
        'catalog_kit_parts_not_itself',
        sql`${table.kitId} <> ${table.itemId}`,
      ),
      check(
        'catalog_kit_parts_quantity',
        sql`${table.quantity} ~ '^[0-9]{1,7}([.][0-9]{1,3})?$' and ${table.quantity} !~ '^0+([.]0+)?$'`,
      ),
      check('catalog_kit_parts_position', sql`${table.position} >= 0`),
      ...tenantIsolation('catalog_kit_parts', table),
    ],
  );

  /**
   * Every barcode an item carries, its own and its packagings': one row
   * each, so the database keeps a barcode to one item in the business.
   * Written with the item, in the same transaction.
   */
  const barcodes = schema.table(
    'catalog_barcodes',
    {
      ...tenantColumns,
      barcode: text('barcode').notNull(),
      itemId: uuid('item_id').notNull(),
      /** The packaging that carries it, or null for the item's own. */
      packaging: text('packaging'),
      /** The variant that carries it, or null. */
      variantId: uuid('variant_id'),
    },
    (table) => [
      uniqueIndex('catalog_barcodes_uq').on(table.businessId, table.barcode),
      index('catalog_barcodes_item_idx').on(table.businessId, table.itemId),
      foreignKey({
        name: 'catalog_barcodes_item_fk',
        columns: [table.businessId, table.itemId],
        foreignColumns: [items.businessId, items.id],
      }).onDelete('cascade'),
      foreignKey({
        name: 'catalog_barcodes_variant_fk',
        columns: [table.businessId, table.variantId],
        foreignColumns: [variants.businessId, variants.id],
      }).onDelete('cascade'),
      check(
        'catalog_barcodes_one_owner',
        sql`${table.packaging} is null or ${table.variantId} is null`,
      ),
      check(
        'catalog_barcodes_barcode',
        sql`char_length(${table.barcode}) between 1 and 100`,
      ),
      ...tenantIsolation('catalog_barcodes', table),
    ],
  );

  return {
    units,
    categories,
    brands,
    models,
    attributes,
    values,
    links,
    items,
    variants,
    kitParts,
    barcodes,
  };
};

export type CatalogTables = ReturnType<typeof catalogTables>;
