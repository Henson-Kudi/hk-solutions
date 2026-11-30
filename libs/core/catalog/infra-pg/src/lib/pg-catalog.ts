import type {
  CatalogRepository,
  CatalogUnitOfWork,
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
  type Model,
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
import { and, asc, eq, sql, type SQL } from 'drizzle-orm';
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
