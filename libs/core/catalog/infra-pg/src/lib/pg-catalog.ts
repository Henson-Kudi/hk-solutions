import type {
  CatalogRepository,
  CatalogUnitOfWork,
  ItemQuery,
  ItemReference,
} from '@hk/core/catalog/application';
import {
  CATALOG_ERRORS,
  nameKeyOf,
  type Attribute,
  type AttributeLink,
  type AttributeValue,
  type Brand,
  type BusinessUnit,
  type Category,
  type Item,
  type KitPart,
  type Model,
  type Packaging,
  type Variant,
  type VariantValue,
} from '@hk/core/catalog/domain';
import {
  ScopedRepository,
  requireTenantContext,
  runWithTenantContext,
  withTenantTransaction,
  type Database,
  type Row,
  type TenantTable,
} from '@hk/platform/db';
import { DomainError, isDomainError } from '@hk/platform/universal';
import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNull,
  like,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { CatalogTables } from './schema';

/**
 * The catalog on PostgreSQL.
 *
 * Everything goes through ScopedRepository, inside a tenant transaction:
 * every query is filtered by the business in the tenant context, and
 * row-level security refuses anything else.
 */

const conflict = (code: string, message: string): DomainError =>
  new DomainError(code, message, { kind: 'conflict' });

const stale = (): DomainError =>
  conflict(
    CATALOG_ERRORS.CHANGED_MEANWHILE,
    'It was changed by someone else. Read it again and retry.',
  );

/** What a refusal of the database means, by the constraint that refused. */
const REFUSALS: Readonly<Record<string, () => DomainError>> = {
  catalog_units_pkey: () =>
    conflict(CATALOG_ERRORS.ID_TAKEN, 'The id is in use.'),
  catalog_units_business_id_uq: () =>
    conflict(CATALOG_ERRORS.ID_TAKEN, 'The id is in use.'),
  catalog_units_name_uq: () =>
    conflict(
      CATALOG_ERRORS.UNIT_NAME_TAKEN,
      'A unit with this name already exists.',
    ),
  catalog_categories_pkey: () =>
    conflict(CATALOG_ERRORS.ID_TAKEN, 'The id is in use.'),
  catalog_categories_business_id_uq: () =>
    conflict(CATALOG_ERRORS.ID_TAKEN, 'The id is in use.'),
  catalog_categories_name_uq: () =>
    conflict(
      CATALOG_ERRORS.CATEGORY_NAME_TAKEN,
      'Another category here has this name.',
    ),
  // Deleting a parent, or naming one that is not there.
  catalog_categories_parent_fk: () =>
    conflict(CATALOG_ERRORS.CATEGORY_HAS_CHILDREN, 'It has sub-categories.'),
  catalog_brands_pkey: () =>
    conflict(CATALOG_ERRORS.ID_TAKEN, 'The id is in use.'),
  catalog_brands_business_id_uq: () =>
    conflict(CATALOG_ERRORS.ID_TAKEN, 'The id is in use.'),
  catalog_brands_name_uq: () =>
    conflict(CATALOG_ERRORS.BRAND_NAME_TAKEN, 'Another brand has this name.'),
  catalog_models_pkey: () =>
    conflict(CATALOG_ERRORS.ID_TAKEN, 'The id is in use.'),
  catalog_models_business_id_uq: () =>
    conflict(CATALOG_ERRORS.ID_TAKEN, 'The id is in use.'),
  catalog_models_name_uq: () =>
    conflict(
      CATALOG_ERRORS.MODEL_NAME_TAKEN,
      'This brand already has a model with this name.',
    ),
  catalog_models_brand_fk: () =>
    conflict(CATALOG_ERRORS.BRAND_NOT_FOUND, 'The brand was not found.'),
  catalog_attributes_pkey: () =>
    conflict(CATALOG_ERRORS.ID_TAKEN, 'The id is in use.'),
  catalog_attributes_business_id_uq: () =>
    conflict(CATALOG_ERRORS.ID_TAKEN, 'The id is in use.'),
  catalog_attributes_name_uq: () =>
    conflict(
      CATALOG_ERRORS.ATTRIBUTE_NAME_TAKEN,
      'Another attribute has this name.',
    ),
  catalog_attribute_values_pkey: () =>
    conflict(CATALOG_ERRORS.ID_TAKEN, 'The id is in use.'),
  catalog_attribute_values_business_id_uq: () =>
    conflict(CATALOG_ERRORS.ID_TAKEN, 'The id is in use.'),
  catalog_attribute_values_value_uq: () =>
    conflict(
      CATALOG_ERRORS.VALUE_TAKEN,
      'The attribute already has this value.',
    ),
  catalog_attribute_values_attribute_fk: () =>
    conflict(
      CATALOG_ERRORS.ATTRIBUTE_NOT_FOUND,
      'The attribute was not found.',
    ),
  // Deleting an attribute or a category that a link still names.
  catalog_attribute_links_attribute_fk: () =>
    conflict(
      CATALOG_ERRORS.ATTRIBUTE_IN_USE,
      'Categories are linked to this attribute.',
    ),
  catalog_attribute_links_category_fk: () =>
    conflict(
      CATALOG_ERRORS.CATEGORY_IN_USE,
      'Attributes are linked to this category.',
    ),
  catalog_items_pkey: () =>
    conflict(CATALOG_ERRORS.ID_TAKEN, 'The id is in use.'),
  catalog_items_business_id_uq: () =>
    conflict(CATALOG_ERRORS.ID_TAKEN, 'The id is in use.'),
  catalog_items_sku_uq: () =>
    conflict(CATALOG_ERRORS.SKU_TAKEN, 'Another item has this code.'),
  catalog_barcodes_uq: () =>
    conflict(
      CATALOG_ERRORS.BARCODE_TAKEN,
      'Another item carries this barcode.',
    ),
  // Deleting a category, brand or model an item still names.
  catalog_items_category_fk: () =>
    conflict(CATALOG_ERRORS.CATEGORY_IN_USE, 'Items use this category.'),
  catalog_items_brand_fk: () =>
    conflict(CATALOG_ERRORS.BRAND_IN_USE, 'Items use this brand.'),
  catalog_items_model_fk: () =>
    conflict(CATALOG_ERRORS.MODEL_IN_USE, 'Items use this model.'),
  catalog_variants_pkey: () =>
    conflict(CATALOG_ERRORS.ID_TAKEN, 'The id is in use.'),
  catalog_variants_business_id_uq: () =>
    conflict(CATALOG_ERRORS.ID_TAKEN, 'The id is in use.'),
  catalog_variants_code_uq: () =>
    conflict(CATALOG_ERRORS.VARIANT_TAKEN, 'The variant number is taken.'),
  catalog_variants_name_uq: () =>
    conflict(
      CATALOG_ERRORS.VARIANT_TAKEN,
      'The item already has a variant with this name.',
    ),
  catalog_variants_combination_uq: () =>
    conflict(
      CATALOG_ERRORS.VARIANT_TAKEN,
      'The item already has a variant with these values.',
    ),
  // Deleting an item or a variant a kit still names.
  catalog_kit_parts_item_fk: () =>
    conflict(CATALOG_ERRORS.ITEM_IN_USE, 'A kit has this item as a part.'),
  catalog_kit_parts_variant_fk: () =>
    conflict(
      CATALOG_ERRORS.VARIANT_IN_USE,
      'A kit has this variant as a part.',
    ),
};

const refusedBy = (error: unknown): string | null => {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    const { code, constraint, cause } = current as {
      code?: unknown;
      constraint?: unknown;
      cause?: unknown;
    };
    if (
      (code === '23505' || code === '23503') &&
      typeof constraint === 'string'
    ) {
      return constraint;
    }
    current = cause;
  }
  return null;
};

const writing = async <T>(action: () => Promise<T>): Promise<T> => {
  try {
    return await action();
  } catch (error) {
    if (
      isDomainError(error) &&
      (error.code === 'ROW_STALE_VERSION' || error.code === 'ROW_NOT_FOUND')
    ) {
      throw stale();
    }
    const refusal = REFUSALS[refusedBy(error) ?? ''];
    if (refusal) throw refusal();
    throw error;
  }
};

class Rows<Table extends TenantTable> extends ScopedRepository<Table> {
  constructor(table: Table) {
    super(table);
  }
  get tx() {
    return this.transaction;
  }
  get it(): Table {
    return this.table;
  }
  where(condition?: SQL): SQL {
    return this.scope(condition);
  }
  byId(id: string) {
    return this.findById(id);
  }
  change(
    id: string,
    version: number,
    patch: Parameters<ScopedRepository<Table>['update']>[2],
  ) {
    return this.update(id, version, patch);
  }
  remove(id: string) {
    return this.delete(id);
  }
  stamp() {
    const context = requireTenantContext();
    return {
      tenantId: context.tenantId,
      businessId: context.businessId,
      createdBy: context.userId ?? null,
    };
  }
}

type UnitRow = Row<CatalogTables['units']>;
type CategoryRow = Row<CatalogTables['categories']>;
type BrandRow = Row<CatalogTables['brands']>;
type ModelRow = Row<CatalogTables['models']>;
type AttributeRow = Row<CatalogTables['attributes']>;
type ValueRow = Row<CatalogTables['values']>;
type ItemRow = Row<CatalogTables['items']>;
type VariantRow = Row<CatalogTables['variants']>;

const variantOf = (row: VariantRow): Variant => ({
  id: row.id,
  itemId: row.itemId,
  code: row.code,
  name: row.name,
  // jsonb keeps its own key order: rebuilt in the order written.
  values: (row.values as VariantValue[]).map((value) => ({
    attributeId: value.attributeId,
    valueId: value.valueId,
  })),
  barcode: row.barcode,
  price: row.price,
  cost: row.cost,
  status: row.status as Variant['status'],
  version: row.version,
});

const variantColumns = (variant: Variant) => ({
  itemId: variant.itemId,
  code: variant.code,
  name: variant.name,
  nameKey: nameKeyOf(variant.name),
  values: variant.values.map((value) => ({
    attributeId: value.attributeId,
    valueId: value.valueId,
  })),
  combination:
    variant.values.length === 0
      ? null
      : variant.values
          .map((value) => value.valueId)
          .sort()
          .join('+'),
  barcode: variant.barcode,
  price: variant.price,
  cost: variant.cost,
  status: variant.status,
});

/** A variant's number, from its code: "TEL-K3J9QX/2" is 2. */
const numberOf = (variant: Variant): number =>
  Number(variant.code.slice(variant.code.lastIndexOf('/') + 1));

/**
 * PostgreSQL's jsonb keeps an object's keys in its own order: a packaging
 * is read back with its keys in the order it was written.
 */
const packagingsOf = (value: unknown): Packaging[] =>
  (value as Packaging[]).map((each) => ({
    name: each.name,
    quantity: each.quantity,
    barcode: each.barcode,
    price: each.price,
  }));

const itemOf = (row: ItemRow, parts: KitPart[] = []): Item => ({
  id: row.id,
  kind: row.kind as Item['kind'],
  sku: row.sku,
  serial: row.serial as Item['serial'],
  name: row.name,
  description: row.description,
  categoryId: row.categoryId,
  brandId: row.brandId,
  modelId: row.modelId,
  unitId: row.unitId,
  barcode: row.barcode,
  price: row.price,
  cost: row.cost,
  taxCode: row.taxCode,
  tracksStock: row.tracksStock,
  packagings: packagingsOf(row.packagings),
  parts,
  status: row.status as Item['status'],
  version: row.version,
});

const itemColumns = (item: Item) => ({
  kind: item.kind,
  name: item.name,
  nameKey: nameKeyOf(item.name),
  description: item.description,
  sku: item.sku,
  serial: item.serial,
  categoryId: item.categoryId,
  brandId: item.brandId,
  modelId: item.modelId,
  unitId: item.unitId,
  barcode: item.barcode,
  price: item.price,
  cost: item.cost,
  taxCode: item.taxCode,
  tracksStock: item.tracksStock,
  packagings: packagingsOf(item.packagings),
  status: item.status,
});

/** A LIKE pattern that matches `text` as it is: % and _ are not wildcards. */
const literal = (text: string): string =>
  text.replace(/[\\%_]/g, (c) => `\\${c}`);

const brandOf = (row: BrandRow): Brand => ({
  id: row.id,
  name: row.name,
  description: row.description,
  status: row.status as Brand['status'],
  version: row.version,
});

const modelOf = (row: ModelRow): Model => ({
  id: row.id,
  brandId: row.brandId,
  name: row.name,
  status: row.status as Model['status'],
  version: row.version,
});

const attributeOf = (row: AttributeRow): Attribute => ({
  id: row.id,
  name: row.name,
  display: row.display as Attribute['display'],
  position: row.position,
  status: row.status as Attribute['status'],
  version: row.version,
});

const attributeValueOf = (row: ValueRow): AttributeValue => ({
  id: row.id,
  attributeId: row.attributeId,
  value: row.value,
  colour: row.colour,
  position: row.position,
  status: row.status as AttributeValue['status'],
  version: row.version,
});

/** By position, then id: the order every storage lists attributes in. */
const byPosition = (
  a: { position: number; id: string },
  b: { position: number; id: string },
): number =>
  a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** By text, compared byte by byte as every storage does. */
const byText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

const unitOf = (row: UnitRow): BusinessUnit => ({
  id: row.id,
  name: row.name,
  abbreviation: row.abbreviation,
  kind: row.kind as BusinessUnit['kind'],
  fractional: row.fractional,
  status: row.status as BusinessUnit['status'],
  version: row.version,
});

const categoryOf = (row: CategoryRow): Category => ({
  id: row.id,
  name: row.name,
  description: row.description,
  parentId: row.parentId,
  status: row.status as Category['status'],
  version: row.version,
});

/** By name key, then id: the order every storage lists in. */
const byKey = (
  a: { nameKey: string; id: string },
  b: { nameKey: string; id: string },
): number => {
  const left = `${a.nameKey}\u0000${a.id}`;
  const right = `${b.nameKey}\u0000${b.id}`;
  return left < right ? -1 : left > right ? 1 : 0;
};

export class PgCatalogRepository implements CatalogRepository {
  private readonly units: Rows<CatalogTables['units']>;
  private readonly categories: Rows<CatalogTables['categories']>;
  private readonly brands: Rows<CatalogTables['brands']>;
  private readonly models: Rows<CatalogTables['models']>;
  private readonly attributes: Rows<CatalogTables['attributes']>;
  private readonly values: Rows<CatalogTables['values']>;
  private readonly links: Rows<CatalogTables['links']>;
  private readonly items: Rows<CatalogTables['items']>;
  private readonly barcodes: Rows<CatalogTables['barcodes']>;
  private readonly variants: Rows<CatalogTables['variants']>;
  private readonly kitParts: Rows<CatalogTables['kitParts']>;

  /** `newId` makes the ids of link rows: a UUID v7 generator in production. */
  constructor(
    tables: CatalogTables,
    private readonly newId: () => string,
  ) {
    this.units = new Rows(tables.units);
    this.categories = new Rows(tables.categories);
    this.brands = new Rows(tables.brands);
    this.models = new Rows(tables.models);
    this.attributes = new Rows(tables.attributes);
    this.values = new Rows(tables.values);
    this.links = new Rows(tables.links);
    this.items = new Rows(tables.items);
    this.barcodes = new Rows(tables.barcodes);
    this.variants = new Rows(tables.variants);
    this.kitParts = new Rows(tables.kitParts);
  }

  async findUnit(unitId: string): Promise<BusinessUnit | null> {
    const row = await this.units.byId(unitId);
    return row ? unitOf(row) : null;
  }

  async listUnits(): Promise<BusinessUnit[]> {
    const rows = await this.units.tx
      .select()
      .from(this.units.it)
      .where(this.units.where())
      .orderBy(asc(this.units.it.nameKey), asc(this.units.it.id));
    // Sorted again here: the database's collation need not be byte order.
    return rows.sort(byKey).map(unitOf);
  }

  insertUnit(unit: BusinessUnit): Promise<void> {
    return writing(async () => {
      await this.units.tx.insert(this.units.it).values({
        ...this.units.stamp(),
        id: unit.id,
        name: unit.name,
        nameKey: nameKeyOf(unit.name),
        abbreviation: unit.abbreviation,
        kind: unit.kind,
        fractional: unit.fractional,
        status: unit.status,
      });
    });
  }

  updateUnit(unit: BusinessUnit): Promise<BusinessUnit> {
    return writing(async () => {
      const row = await this.units.change(unit.id, unit.version, {
        name: unit.name,
        nameKey: nameKeyOf(unit.name),
        abbreviation: unit.abbreviation,
        kind: unit.kind,
        fractional: unit.fractional,
        status: unit.status,
      });
      return unitOf(row as UnitRow);
    });
  }

  async deleteUnit(unitId: string): Promise<void> {
    await writing(() => this.units.remove(unitId));
  }

  async findCategory(categoryId: string): Promise<Category | null> {
    const row = await this.categories.byId(categoryId);
    return row ? categoryOf(row) : null;
  }

  async listCategories(): Promise<Category[]> {
    const rows = await this.categories.tx
      .select()
      .from(this.categories.it)
      .where(this.categories.where())
      .orderBy(asc(this.categories.it.nameKey), asc(this.categories.it.id));
    return rows.sort(byKey).map(categoryOf);
  }

  insertCategory(category: Category): Promise<void> {
    return writing(async () => {
      await this.categories.tx.insert(this.categories.it).values({
        ...this.categories.stamp(),
        id: category.id,
        name: category.name,
        nameKey: nameKeyOf(category.name),
        description: category.description,
        parentId: category.parentId,
        status: category.status,
      });
    });
  }

  updateCategory(category: Category): Promise<Category> {
    return writing(async () => {
      const row = await this.categories.change(category.id, category.version, {
        name: category.name,
        nameKey: nameKeyOf(category.name),
        description: category.description,
        parentId: category.parentId,
        status: category.status,
      });
      return categoryOf(row as CategoryRow);
    });
  }

  async deleteCategory(categoryId: string): Promise<void> {
    await writing(() => this.categories.remove(categoryId));
  }

  // ── Brands and models ──────────────────────────────────────────────────

  async findBrand(brandId: string): Promise<Brand | null> {
    const row = await this.brands.byId(brandId);
    return row ? brandOf(row) : null;
  }

  async listBrands(): Promise<Brand[]> {
    const rows = await this.brands.tx
      .select()
      .from(this.brands.it)
      .where(this.brands.where());
    return rows.sort(byKey).map(brandOf);
  }

  insertBrand(brand: Brand): Promise<void> {
    return writing(async () => {
      await this.brands.tx.insert(this.brands.it).values({
        ...this.brands.stamp(),
        id: brand.id,
        name: brand.name,
        nameKey: nameKeyOf(brand.name),
        description: brand.description,
        status: brand.status,
      });
    });
  }

  updateBrand(brand: Brand): Promise<Brand> {
    return writing(async () =>
      brandOf(
        (await this.brands.change(brand.id, brand.version, {
          name: brand.name,
          nameKey: nameKeyOf(brand.name),
          description: brand.description,
          status: brand.status,
        })) as BrandRow,
      ),
    );
  }

  async deleteBrand(brandId: string): Promise<void> {
    // Its models go with it: the foreign key cascades.
    await writing(() => this.brands.remove(brandId));
  }

  async findModel(modelId: string): Promise<Model | null> {
    const row = await this.models.byId(modelId);
    return row ? modelOf(row) : null;
  }

  async listModels(): Promise<Model[]> {
    const rows = await this.models.tx
      .select()
      .from(this.models.it)
      .where(this.models.where());
    return rows.sort(byKey).map(modelOf);
  }

  insertModel(model: Model): Promise<void> {
    return writing(async () => {
      await this.models.tx.insert(this.models.it).values({
        ...this.models.stamp(),
        id: model.id,
        brandId: model.brandId,
        name: model.name,
        nameKey: nameKeyOf(model.name),
        status: model.status,
      });
    });
  }

  updateModel(model: Model): Promise<Model> {
    return writing(async () =>
      modelOf(
        (await this.models.change(model.id, model.version, {
          name: model.name,
          nameKey: nameKeyOf(model.name),
          status: model.status,
        })) as ModelRow,
      ),
    );
  }

  async deleteModel(modelId: string): Promise<void> {
    await writing(() => this.models.remove(modelId));
  }

  // ── Attributes, values and links ───────────────────────────────────────

  async findAttribute(attributeId: string): Promise<Attribute | null> {
    const row = await this.attributes.byId(attributeId);
    return row ? attributeOf(row) : null;
  }

  async listAttributes(): Promise<Attribute[]> {
    const rows = await this.attributes.tx
      .select()
      .from(this.attributes.it)
      .where(this.attributes.where());
    return rows.map(attributeOf).sort(byPosition);
  }

  insertAttribute(attribute: Attribute): Promise<void> {
    return writing(async () => {
      await this.attributes.tx.insert(this.attributes.it).values({
        ...this.attributes.stamp(),
        id: attribute.id,
        name: attribute.name,
        nameKey: nameKeyOf(attribute.name),
        display: attribute.display,
        position: attribute.position,
        status: attribute.status,
      });
    });
  }

  updateAttribute(attribute: Attribute): Promise<Attribute> {
    return writing(async () =>
      attributeOf(
        (await this.attributes.change(attribute.id, attribute.version, {
          name: attribute.name,
          nameKey: nameKeyOf(attribute.name),
          display: attribute.display,
          position: attribute.position,
          status: attribute.status,
        })) as AttributeRow,
      ),
    );
  }

  async deleteAttribute(attributeId: string): Promise<void> {
    // Its values go with it: the foreign key cascades. A link refuses it.
    await writing(() => this.attributes.remove(attributeId));
  }

  async findValue(valueId: string): Promise<AttributeValue | null> {
    const row = await this.values.byId(valueId);
    return row ? attributeValueOf(row) : null;
  }

  async listValues(): Promise<AttributeValue[]> {
    const rows = await this.values.tx
      .select()
      .from(this.values.it)
      .where(this.values.where());
    return rows
      .map(attributeValueOf)
      .sort((a, b) => byText(a.attributeId, b.attributeId) || byPosition(a, b));
  }

  insertValue(value: AttributeValue): Promise<void> {
    return writing(async () => {
      await this.values.tx.insert(this.values.it).values({
        ...this.values.stamp(),
        id: value.id,
        attributeId: value.attributeId,
        value: value.value,
        valueKey: nameKeyOf(value.value),
        colour: value.colour,
        position: value.position,
        status: value.status,
      });
    });
  }

  updateValue(value: AttributeValue): Promise<AttributeValue> {
    return writing(async () =>
      attributeValueOf(
        (await this.values.change(value.id, value.version, {
          value: value.value,
          valueKey: nameKeyOf(value.value),
          colour: value.colour,
          position: value.position,
          status: value.status,
        })) as ValueRow,
      ),
    );
  }

  async deleteValue(valueId: string): Promise<void> {
    await writing(() => this.values.remove(valueId));
  }

  async listLinks(): Promise<AttributeLink[]> {
    const rows = await this.links.tx
      .select()
      .from(this.links.it)
      .where(this.links.where());
    return rows
      .map((row) => ({
        categoryId: row.categoryId,
        attributeId: row.attributeId,
        required: row.required,
      }))
      .sort(
        (a, b) =>
          byText(a.categoryId, b.categoryId) ||
          byText(a.attributeId, b.attributeId),
      );
  }

  saveLink(link: AttributeLink): Promise<void> {
    return writing(async () => {
      const table = this.links.it;
      await this.links.tx
        .insert(table)
        .values({
          ...this.links.stamp(),
          id: this.newId(),
          categoryId: link.categoryId,
          attributeId: link.attributeId,
          required: link.required,
        })
        .onConflictDoUpdate({
          target: [table.businessId, table.categoryId, table.attributeId],
          set: {
            required: link.required,
            updatedAt: sql`now()`,
            version: sql`${table.version} + 1`,
          },
        });
    });
  }

  async deleteLink(categoryId: string, attributeId: string): Promise<void> {
    const table = this.links.it;
    await this.links.tx
      .delete(table)
      .where(
        this.links.where(
          and(
            eq(table.categoryId, categoryId),
            eq(table.attributeId, attributeId),
          ),
        ),
      );
  }

  // ── Items ──────────────────────────────────────────────────────────────

  /** Items from their rows, each kit with its parts in order. */
  private async withParts(rows: ItemRow[]): Promise<Item[]> {
    const kits = rows.filter((row) => row.kind === 'kit').map((row) => row.id);
    const partRows =
      kits.length === 0
        ? []
        : await this.kitParts.tx
            .select()
            .from(this.kitParts.it)
            .where(this.kitParts.where(inArray(this.kitParts.it.kitId, kits)));
    return rows.map((row) =>
      itemOf(
        row,
        partRows
          .filter((part) => part.kitId === row.id)
          .sort((a, b) => a.position - b.position)
          .map((part) => ({
            itemId: part.itemId,
            variantId: part.variantId,
            quantity: part.quantity,
          })),
      ),
    );
  }

  async findItem(itemId: string): Promise<Item | null> {
    const row = await this.items.byId(itemId);
    return row ? ((await this.withParts([row]))[0] ?? null) : null;
  }

  async listItems(query: ItemQuery): Promise<Item[]> {
    const table = this.items.it;
    const search = query.search;
    const after = query.after ?? null;
    const rows = await this.items.tx
      .select()
      .from(table)
      .where(
        this.items.where(
          and(
            query.status === undefined
              ? undefined
              : eq(table.status, query.status),
            query.categoryId === undefined
              ? undefined
              : eq(table.categoryId, query.categoryId),
            query.brandId === undefined
              ? undefined
              : eq(table.brandId, query.brandId),
            search === undefined
              ? undefined
              : or(
                  like(table.nameKey, `%${literal(nameKeyOf(search))}%`),
                  like(table.sku, `${literal(search.toUpperCase())}%`),
                  sql`exists (select 1 from ${this.barcodes.it} b
                    where b.business_id = ${table.businessId}
                      and b.item_id = ${table.id}
                      and b.barcode like ${`${literal(search)}%`})`,
                ),
            after === null
              ? undefined
              : or(
                  gt(table.nameKey, after.nameKey),
                  and(eq(table.nameKey, after.nameKey), gt(table.id, after.id)),
                ),
          ),
        ),
      )
      .orderBy(asc(table.nameKey), asc(table.id))
      .limit(query.limit);
    // Sorted again here: the database's collation need not be byte order.
    return this.withParts(rows.sort(byKey));
  }

  async findItemBySku(sku: string): Promise<Item | null> {
    const [row] = await this.items.tx
      .select()
      .from(this.items.it)
      .where(this.items.where(eq(this.items.it.sku, sku)));
    return row ? ((await this.withParts([row]))[0] ?? null) : null;
  }

  async findItemByBarcode(
    barcode: string,
  ): Promise<{ item: Item; packaging: Packaging | null } | null> {
    const [found] = await this.barcodes.tx
      .select()
      .from(this.barcodes.it)
      .where(this.barcodes.where(eq(this.barcodes.it.barcode, barcode)));
    // A variant's barcode is the variant's to answer for.
    if (!found || found.variantId !== null) return null;
    const item = await this.findItem(found.itemId);
    if (!item) return null;
    return {
      item,
      packaging:
        found.packaging === null
          ? null
          : (item.packagings.find((each) => each.name === found.packaging) ??
            null),
    };
  }

  /** The item's barcode rows, as its fields say: written with the item. */
  private async writeBarcodes(item: Item): Promise<void> {
    const table = this.barcodes.it;
    await this.barcodes.tx
      .delete(table)
      .where(
        this.barcodes.where(
          and(eq(table.itemId, item.id), isNull(table.variantId)),
        ),
      );
    const rows = [
      ...(item.barcode === null
        ? []
        : [{ barcode: item.barcode, packaging: null }]),
      ...item.packagings.flatMap((each) =>
        each.barcode === null
          ? []
          : [{ barcode: each.barcode, packaging: each.name }],
      ),
    ];
    if (rows.length === 0) return;
    await this.barcodes.tx.insert(table).values(
      rows.map((row) => ({
        ...this.barcodes.stamp(),
        id: this.newId(),
        itemId: item.id,
        ...row,
      })),
    );
  }

  insertItem(item: Item): Promise<void> {
    return writing(async () => {
      await this.items.tx.insert(this.items.it).values({
        ...this.items.stamp(),
        id: item.id,
        ...itemColumns(item),
      });
      await this.writeBarcodes(item);
      await this.writeParts(item);
    });
  }

  /** A kit's part rows, as its fields say: written with the kit. */
  private async writeParts(item: Item): Promise<void> {
    const table = this.kitParts.it;
    await this.kitParts.tx
      .delete(table)
      .where(this.kitParts.where(eq(table.kitId, item.id)));
    if (item.parts.length === 0) return;
    await this.kitParts.tx.insert(table).values(
      item.parts.map((part, position) => ({
        ...this.kitParts.stamp(),
        id: this.newId(),
        kitId: item.id,
        itemId: part.itemId,
        variantId: part.variantId,
        quantity: part.quantity,
        position,
      })),
    );
  }

  updateItem(item: Item): Promise<Item> {
    return writing(async () => {
      const row = await this.items.change(
        item.id,
        item.version,
        itemColumns(item),
      );
      await this.writeBarcodes(item);
      await this.writeParts(item);
      return itemOf(row as ItemRow, item.parts);
    });
  }

  async deleteItem(itemId: string): Promise<void> {
    // Its barcodes go with it: the foreign key cascades.
    await writing(() => this.items.remove(itemId));
  }

  async itemsUsing(reference: ItemReference): Promise<boolean> {
    const table = this.items.it;
    const condition =
      'unitId' in reference
        ? eq(table.unitId, reference.unitId)
        : 'categoryId' in reference
          ? eq(table.categoryId, reference.categoryId)
          : 'brandId' in reference
            ? eq(table.brandId, reference.brandId)
            : eq(table.modelId, reference.modelId);
    const [row] = await this.items.tx
      .select({ id: table.id })
      .from(table)
      .where(this.items.where(condition))
      .limit(1);
    return row !== undefined;
  }

  // ── Variants and kits ──────────────────────────────────────────────────

  async findVariant(variantId: string): Promise<Variant | null> {
    const row = await this.variants.byId(variantId);
    return row ? variantOf(row) : null;
  }

  async listVariants(itemId: string): Promise<Variant[]> {
    const rows = await this.variants.tx
      .select()
      .from(this.variants.it)
      .where(this.variants.where(eq(this.variants.it.itemId, itemId)));
    return rows.map(variantOf).sort((a, b) => numberOf(a) - numberOf(b));
  }

  async findVariantByBarcode(barcode: string): Promise<Variant | null> {
    const [found] = await this.barcodes.tx
      .select()
      .from(this.barcodes.it)
      .where(this.barcodes.where(eq(this.barcodes.it.barcode, barcode)));
    return found?.variantId ? this.findVariant(found.variantId) : null;
  }

  async findVariantByCode(code: string): Promise<Variant | null> {
    const [row] = await this.variants.tx
      .select()
      .from(this.variants.it)
      .where(this.variants.where(eq(this.variants.it.code, code)));
    return row ? variantOf(row) : null;
  }

  /** The variant's barcode row, as its field says: written with the variant. */
  private async writeVariantBarcode(variant: Variant): Promise<void> {
    const table = this.barcodes.it;
    await this.barcodes.tx
      .delete(table)
      .where(this.barcodes.where(eq(table.variantId, variant.id)));
    if (variant.barcode === null) return;
    await this.barcodes.tx.insert(table).values({
      ...this.barcodes.stamp(),
      id: this.newId(),
      barcode: variant.barcode,
      itemId: variant.itemId,
      packaging: null,
      variantId: variant.id,
    });
  }

  insertVariant(variant: Variant): Promise<void> {
    return writing(async () => {
      await this.variants.tx.insert(this.variants.it).values({
        ...this.variants.stamp(),
        id: variant.id,
        ...variantColumns(variant),
      });
      await this.writeVariantBarcode(variant);
    });
  }

  updateVariant(variant: Variant): Promise<Variant> {
    return writing(async () => {
      const row = await this.variants.change(
        variant.id,
        variant.version,
        variantColumns(variant),
      );
      await this.writeVariantBarcode(variant);
      return variantOf(row as VariantRow);
    });
  }

  async deleteVariant(variantId: string): Promise<void> {
    // Its barcode goes with it: the foreign key cascades. A kit refuses it.
    await writing(() => this.variants.remove(variantId));
  }

  async variantsUsing(
    reference: { attributeId: string } | { valueId: string },
  ): Promise<boolean> {
    const table = this.variants.it;
    const [row] = await this.variants.tx
      .select({ id: table.id })
      .from(table)
      .where(
        this.variants.where(
          sql`${table.values} @> ${JSON.stringify([reference])}::jsonb`,
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  async kitsUsing(
    reference: { itemId: string } | { variantId: string },
  ): Promise<boolean> {
    const table = this.kitParts.it;
    const [row] = await this.kitParts.tx
      .select({ id: table.id })
      .from(table)
      .where(
        this.kitParts.where(
          'itemId' in reference
            ? eq(table.itemId, reference.itemId)
            : eq(table.variantId, reference.variantId),
        ),
      )
      .limit(1);
    return row !== undefined;
  }
}

export const createPgCatalogUnitOfWork = (
  database: Database,
): CatalogUnitOfWork => ({
  tenant: (scope, action) =>
    runWithTenantContext(
      { tenantId: scope.tenantId, businessId: scope.businessId },
      () => withTenantTransaction(database, action),
    ),
});
