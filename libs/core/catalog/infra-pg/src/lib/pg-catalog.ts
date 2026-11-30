import type {
  CatalogRepository,
  CatalogUnitOfWork,
} from '@hk/core/catalog/application';
import {
  CATALOG_ERRORS,
  nameKeyOf,
  type BusinessUnit,
  type Category,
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
import { asc, type SQL } from 'drizzle-orm';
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

  constructor(tables: CatalogTables) {
    this.units = new Rows(tables.units);
    this.categories = new Rows(tables.categories);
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
