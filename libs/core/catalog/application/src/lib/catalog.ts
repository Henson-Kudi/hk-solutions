import {
  CATALOG_ERRORS,
  SYSTEM_UNITS,
  applyUnitPatch,
  isSystemUnitId,
  judgeCategoryArchive,
  judgeCategoryDelete,
  judgeCategoryName,
  judgeCategoryRestore,
  judgeParent,
  judgeUnitDelete,
  judgeUnitName,
  parseCategoryFields,
  parseCategoryPatch,
  parseUnitFields,
  parseUnitPatch,
  type BusinessUnit,
  type Category,
  type CatalogStatus,
  type SystemUnit,
} from '@hk/core/catalog/domain';
import { createItemUseCases, type ItemService } from './items';
import { createVariantUseCases, type VariantService } from './variants';
import {
  createBrandAttributeUseCases,
  type BrandAttributeService,
} from './brands-attributes';
import {
  CATALOG_PERMISSIONS,
  byNameKey,
  changedMeanwhile,
  createCatalogKit,
  usageWithItems,
  failure,
  idOf,
  valueOf,
  type InBusiness,
} from './kit';
import type {
  BusinessGate,
  CatalogAudit,
  CatalogProfiles,
  CatalogRepository,
  CatalogUnitOfWork,
  CatalogUsage,
} from './ports';

/**
 * The catalog's groundwork: units of measure and categories (ADR 0036).
 * Items, their variants and bundles come next.
 *
 * Lists work offline: a till reads the catalog it last synced. Changes need
 * the server, which keeps names unique and the tree whole.
 */
export const CATALOG_USE_CASES = {
  listUnits: { name: 'core.catalog.list_units', offline: true },
  createUnit: { name: 'core.catalog.create_unit', offline: false },
  updateUnit: { name: 'core.catalog.update_unit', offline: false },
  archiveUnit: { name: 'core.catalog.archive_unit', offline: false },
  restoreUnit: { name: 'core.catalog.restore_unit', offline: false },
  deleteUnit: { name: 'core.catalog.delete_unit', offline: false },
  listCategories: { name: 'core.catalog.list_categories', offline: true },
  createCategory: { name: 'core.catalog.create_category', offline: false },
  updateCategory: { name: 'core.catalog.update_category', offline: false },
  moveCategory: { name: 'core.catalog.move_category', offline: false },
  archiveCategory: { name: 'core.catalog.archive_category', offline: false },
  restoreCategory: { name: 'core.catalog.restore_category', offline: false },
  deleteCategory: { name: 'core.catalog.delete_category', offline: false },
} as const;

export interface CatalogOptions {
  catalog: CatalogRepository;
  usage: CatalogUsage;
  gate: BusinessGate;
  unitOfWork: CatalogUnitOfWork;
  audit?: CatalogAudit;
  /** Makes ids for seeded attributes and values: a UUID v7 generator in production. */
  newId?: () => string;
  /** The currency and tax codes items may use. Without it, items are refused. */
  profiles?: CatalogProfiles;
  /** A whole number from 0 to n - 1, for the made-up part of a code: random in production. */
  pick?: (n: number) => number;
}

/** A unit as a person sees it: a system one, named in every language, or the business's own. */
export type UnitView =
  | (SystemUnit & { system: true; status: 'ACTIVE' })
  | (BusinessUnit & { system: false });

export interface CatalogService
  extends BrandAttributeService, ItemService, VariantService {
  /** The system units, then the business's, by name. Archived ones only when asked. */
  listUnits(
    input: InBusiness & { includeArchived?: boolean },
  ): Promise<UnitView[]>;
  /** `unitId` is made by the caller, so a command sent twice creates one unit. */
  createUnit(
    input: InBusiness & { unitId: string; fields: unknown },
  ): Promise<BusinessUnit>;
  /** `version` is the one the person saw: a change made since is not overwritten. */
  updateUnit(
    input: InBusiness & { unitId: string; version: number; changes: unknown },
  ): Promise<BusinessUnit>;
  archiveUnit(input: InBusiness & { unitId: string }): Promise<BusinessUnit>;
  restoreUnit(input: InBusiness & { unitId: string }): Promise<BusinessUnit>;
  /** Only a unit nothing ever used. */
  deleteUnit(input: InBusiness & { unitId: string }): Promise<void>;

  /** Every category, archived ones only when asked, by name: the client builds the tree. */
  listCategories(
    input: InBusiness & { includeArchived?: boolean },
  ): Promise<Category[]>;
  createCategory(
    input: InBusiness & { categoryId: string; fields: unknown },
  ): Promise<Category>;
  /** Its name or description. */
  updateCategory(
    input: InBusiness & {
      categoryId: string;
      version: number;
      changes: unknown;
    },
  ): Promise<Category>;
  /** Under another category, or to the top with null. */
  moveCategory(
    input: InBusiness & {
      categoryId: string;
      version: number;
      parentId: string | null;
    },
  ): Promise<Category>;
  archiveCategory(
    input: InBusiness & { categoryId: string },
  ): Promise<Category>;
  restoreCategory(
    input: InBusiness & { categoryId: string },
  ): Promise<Category>;
  /** Only a category with no sub-categories that nothing ever used. */
  deleteCategory(input: InBusiness & { categoryId: string }): Promise<void>;
}

export const createCatalog = (options: CatalogOptions): CatalogService => {
  const { catalog } = options;
  const usage = usageWithItems(catalog, options.usage);

  const kit = createCatalogKit(options);
  const { within, record } = kit;

  // ── Units ───────────────────────────────────────────────────────────────

  const businessUnit = async (unitId: unknown): Promise<BusinessUnit> => {
    const id = idOf('unitId', unitId);
    if (isSystemUnitId(id)) {
      throw failure(
        CATALOG_ERRORS.UNIT_SYSTEM,
        'System units are the same for every business.',
        'conflict',
      );
    }
    const unit = await catalog.findUnit(id);
    if (!unit) {
      throw failure(
        CATALOG_ERRORS.UNIT_NOT_FOUND,
        'The unit was not found.',
        'not-found',
      );
    }
    return unit;
  };

  const setUnitStatus = (
    input: InBusiness & { unitId: string },
    to: CatalogStatus,
  ): Promise<BusinessUnit> =>
    within(input, CATALOG_PERMISSIONS.configure, async () => {
      const unit = await businessUnit(input.unitId);
      if (unit.status === to) return unit;
      const saved = await catalog.updateUnit({ ...unit, status: to });
      await record(
        input,
        'update',
        { type: 'core.unit', id: unit.id },
        {
          changed: ['status'],
          status: to,
        },
      );
      return saved;
    });

  // ── Categories ──────────────────────────────────────────────────────────

  const category = async (categoryId: unknown): Promise<Category> => {
    const found = await catalog.findCategory(idOf('categoryId', categoryId));
    if (!found) {
      throw failure(
        CATALOG_ERRORS.CATEGORY_NOT_FOUND,
        'The category was not found.',
        'not-found',
      );
    }
    return found;
  };

  const editable = (current: Category, version: number): void => {
    if (current.status === 'ARCHIVED') {
      throw failure(
        CATALOG_ERRORS.CATEGORY_ARCHIVED,
        'An archived category is not edited. Restore it first.',
        'conflict',
      );
    }
    if (current.version !== version) throw changedMeanwhile();
  };

  return {
    ...createBrandAttributeUseCases({ ...options, usage }, kit),
    ...createItemUseCases({ ...options, usage }, kit),
    ...createVariantUseCases({ ...options, usage }, kit),
    listUnits: (input) =>
      within(input, CATALOG_PERMISSIONS.view, async () => [
        ...SYSTEM_UNITS.map((unit): UnitView => ({
          ...unit,
          system: true,
          status: 'ACTIVE',
        })),
        ...(await catalog.listUnits())
          .filter(
            (unit) =>
              input.includeArchived === true || unit.status === 'ACTIVE',
          )
          .sort(byNameKey)
          .map((unit): UnitView => ({ ...unit, system: false })),
      ]),

    createUnit: (input) =>
      within(input, CATALOG_PERMISSIONS.configure, async () => {
        const unitId = idOf('unitId', input.unitId);
        if (isSystemUnitId(unitId)) {
          throw failure(
            CATALOG_ERRORS.UNIT_SYSTEM,
            'System units are the same for every business.',
            'conflict',
          );
        }
        const fields = valueOf(parseUnitFields(input.fields));
        const existing = await catalog.findUnit(unitId);
        if (existing) {
          // The same command again: the unit it made.
          const same =
            existing.name === fields.name &&
            existing.abbreviation === fields.abbreviation &&
            existing.kind === fields.kind &&
            existing.fractional === fields.fractional;
          if (same) return existing;
          throw failure(
            CATALOG_ERRORS.ID_TAKEN,
            'Another unit has this id.',
            'conflict',
          );
        }
        valueOf(judgeUnitName(fields.name, await catalog.listUnits(), null));
        const unit: BusinessUnit = {
          id: unitId,
          ...fields,
          status: 'ACTIVE',
          version: 1,
        };
        await catalog.insertUnit(unit);
        await record(
          input,
          'create',
          { type: 'core.unit', id: unit.id },
          {
            kind: unit.kind,
            fractional: unit.fractional,
          },
        );
        return unit;
      }),

    updateUnit: (input) =>
      within(input, CATALOG_PERMISSIONS.configure, async () => {
        const patch = valueOf(parseUnitPatch(input.changes));
        const current = await businessUnit(input.unitId);
        if (current.version !== input.version) throw changedMeanwhile();
        const next = valueOf(
          applyUnitPatch(current, patch, await usage.unitInUse(current.id)),
        );
        if (patch.name !== undefined) {
          valueOf(
            judgeUnitName(next.name, await catalog.listUnits(), current.id),
          );
        }
        const changed = (Object.keys(patch) as (keyof typeof patch)[]).filter(
          (field) => patch[field] !== current[field],
        );
        if (changed.length === 0) return current;
        const saved = await catalog.updateUnit(next);
        await record(
          input,
          'update',
          { type: 'core.unit', id: current.id },
          {
            changed,
          },
        );
        return saved;
      }),

    archiveUnit: (input) => setUnitStatus(input, 'ARCHIVED'),
    restoreUnit: (input) => setUnitStatus(input, 'ACTIVE'),

    deleteUnit: (input) =>
      within(input, CATALOG_PERMISSIONS.configure, async () => {
        const unit = await businessUnit(input.unitId);
        valueOf(judgeUnitDelete(await usage.unitInUse(unit.id)));
        await catalog.deleteUnit(unit.id);
        await record(input, 'delete', { type: 'core.unit', id: unit.id }, {});
      }),

    listCategories: (input) =>
      within(input, CATALOG_PERMISSIONS.view, async () =>
        (await catalog.listCategories())
          .filter(
            (each) =>
              input.includeArchived === true || each.status === 'ACTIVE',
          )
          .sort(byNameKey),
      ),

    createCategory: (input) =>
      within(input, CATALOG_PERMISSIONS.configure, async () => {
        const categoryId = idOf('categoryId', input.categoryId);
        const fields = valueOf(parseCategoryFields(input.fields));
        const existing = await catalog.findCategory(categoryId);
        if (existing) {
          const same =
            existing.name === fields.name &&
            existing.description === fields.description &&
            existing.parentId === fields.parentId;
          if (same) return existing;
          throw failure(
            CATALOG_ERRORS.ID_TAKEN,
            'Another category has this id.',
            'conflict',
          );
        }
        const all = await catalog.listCategories();
        valueOf(judgeParent(fields.parentId, all, null));
        valueOf(judgeCategoryName(fields.name, fields.parentId, all, null));
        const created: Category = {
          id: categoryId,
          ...fields,
          status: 'ACTIVE',
          version: 1,
        };
        await catalog.insertCategory(created);
        await record(
          input,
          'create',
          { type: 'core.category', id: created.id },
          {
            parentId: created.parentId,
          },
        );
        return created;
      }),

    updateCategory: (input) =>
      within(input, CATALOG_PERMISSIONS.configure, async () => {
        const patch = valueOf(parseCategoryPatch(input.changes));
        const current = await category(input.categoryId);
        editable(current, input.version);
        const next: Category = { ...current, ...patch };
        if (patch.name !== undefined) {
          valueOf(
            judgeCategoryName(
              next.name,
              next.parentId,
              await catalog.listCategories(),
              current.id,
            ),
          );
        }
        const changed = (Object.keys(patch) as (keyof typeof patch)[]).filter(
          (field) => patch[field] !== current[field],
        );
        if (changed.length === 0) return current;
        const saved = await catalog.updateCategory(next);
        await record(
          input,
          'update',
          { type: 'core.category', id: current.id },
          {
            changed,
          },
        );
        return saved;
      }),

    moveCategory: (input) =>
      within(input, CATALOG_PERMISSIONS.configure, async () => {
        const current = await category(input.categoryId);
        editable(current, input.version);
        const parentId =
          input.parentId === null ? null : idOf('parentId', input.parentId);
        if (parentId === current.parentId) return current;
        const all = await catalog.listCategories();
        valueOf(judgeParent(parentId, all, current.id));
        valueOf(judgeCategoryName(current.name, parentId, all, current.id));
        const saved = await catalog.updateCategory({ ...current, parentId });
        await record(
          input,
          'update',
          { type: 'core.category', id: current.id },
          {
            changed: ['parentId'],
            from: current.parentId,
            to: parentId,
          },
        );
        return saved;
      }),

    archiveCategory: (input) =>
      within(input, CATALOG_PERMISSIONS.configure, async () => {
        const current = await category(input.categoryId);
        if (current.status === 'ARCHIVED') return current;
        valueOf(judgeCategoryArchive(current, await catalog.listCategories()));
        const saved = await catalog.updateCategory({
          ...current,
          status: 'ARCHIVED',
        });
        await record(
          input,
          'update',
          { type: 'core.category', id: current.id },
          {
            changed: ['status'],
            status: 'ARCHIVED',
          },
        );
        return saved;
      }),

    restoreCategory: (input) =>
      within(input, CATALOG_PERMISSIONS.configure, async () => {
        const current = await category(input.categoryId);
        if (current.status === 'ACTIVE') return current;
        const all = await catalog.listCategories();
        valueOf(judgeCategoryRestore(current, all));
        const saved = await catalog.updateCategory({
          ...current,
          status: 'ACTIVE',
        });
        await record(
          input,
          'update',
          { type: 'core.category', id: current.id },
          {
            changed: ['status'],
            status: 'ACTIVE',
          },
        );
        return saved;
      }),

    deleteCategory: (input) =>
      within(input, CATALOG_PERMISSIONS.configure, async () => {
        const current = await category(input.categoryId);
        valueOf(
          judgeCategoryDelete(
            current,
            await catalog.listCategories(),
            await usage.categoryInUse(current.id),
          ),
        );
        // A category nothing used may still have attributes offered for it.
        for (const link of await catalog.listLinks()) {
          if (link.categoryId === current.id) {
            await catalog.deleteLink(link.categoryId, link.attributeId);
          }
        }
        await catalog.deleteCategory(current.id);
        await record(
          input,
          'delete',
          { type: 'core.category', id: current.id },
          {},
        );
      }),
  };
};
