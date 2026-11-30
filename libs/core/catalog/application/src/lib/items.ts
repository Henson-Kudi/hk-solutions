import {
  CATALOG_ERRORS,
  generateSku,
  judgeItemDelete,
  parseNewItem,
  planItemChange,
  skuPrefixOf,
  systemUnitById,
  isSystemUnitId,
  type Item,
  type ItemFields,
  type ItemRules,
  type Packaging,
} from '@hk/core/catalog/domain';
import {
  CATALOG_PERMISSIONS,
  failure,
  idOf,
  valueOf,
  type CatalogKit,
  type InBusiness,
} from './kit';
import type {
  CatalogProfiles,
  CatalogRepository,
  CatalogUsage,
  ItemQuery,
} from './ports';

/**
 * Items (ADR 0038). Reading and finding work offline: a till sells from
 * the catalog it last synced. Creating and changing need the server, which
 * keeps codes and barcodes unique.
 */

export const ITEM_USE_CASES = {
  listItems: { name: 'core.catalog.list_items', offline: true },
  getItem: { name: 'core.catalog.get_item', offline: true },
  findItemByCode: { name: 'core.catalog.find_item_by_code', offline: true },
  createItem: { name: 'core.catalog.create_item', offline: false },
  updateItem: { name: 'core.catalog.update_item', offline: false },
  archiveItem: { name: 'core.catalog.archive_item', offline: false },
  restoreItem: { name: 'core.catalog.restore_item', offline: false },
  deleteItem: { name: 'core.catalog.delete_item', offline: false },
} as const;

/** How many tries a made-up code gets before HK gives up: a clash is rare. */
const SKU_TRIES = 10;
const LIST_LIMIT = { default: 50, max: 200 } as const;

export interface ItemService {
  /** Active items by name unless asked otherwise, a page at a time. */
  listItems(
    input: InBusiness & Partial<Omit<ItemQuery, 'limit'>> & { limit?: number },
  ): Promise<Item[]>;
  getItem(input: InBusiness & { itemId: string }): Promise<Item>;
  /**
   * The item a scanned or typed code names: its code (in any letters), its
   * barcode, or a packaging's barcode, which says which packaging. Null
   * when none does.
   */
  findItemByCode(
    input: InBusiness & { code: string },
  ): Promise<{ item: Item; packaging: Packaging | null } | null>;
  /** `itemId` is made by the caller, so a command sent twice creates one item. */
  createItem(
    input: InBusiness & { itemId: string; fields: unknown },
  ): Promise<Item>;
  /** `version` is the one the person saw. */
  updateItem(
    input: InBusiness & { itemId: string; version: number; changes: unknown },
  ): Promise<{ item: Item; changed: string[] }>;
  archiveItem(input: InBusiness & { itemId: string }): Promise<Item>;
  restoreItem(input: InBusiness & { itemId: string }): Promise<Item>;
  /** Only an item nothing ever used. */
  deleteItem(input: InBusiness & { itemId: string }): Promise<void>;
}

export const createItemUseCases = (
  options: {
    catalog: CatalogRepository;
    usage: CatalogUsage;
    profiles?: CatalogProfiles;
    pick?: (n: number) => number;
  },
  kit: CatalogKit,
): ItemService => {
  const { catalog, usage } = options;
  const { within, record } = kit;

  const rulesOf = async (): Promise<ItemRules> => {
    if (!options.profiles) {
      throw failure(
        'CATALOG_NOT_CONFIGURED',
        'Items need the business’s currency and tax codes.',
        'invariant',
      );
    }
    return options.profiles.current();
  };

  const itemOf = async (itemId: unknown): Promise<Item> => {
    const item = await catalog.findItem(idOf('itemId', itemId));
    if (!item) {
      throw failure(
        CATALOG_ERRORS.ITEM_NOT_FOUND,
        'The item was not found.',
        'not-found',
      );
    }
    return item;
  };

  const badReference = (field: string, reason: string) =>
    failure(
      CATALOG_ERRORS.ITEM_REFERENCE_INVALID,
      'The item names something it cannot use.',
      'validation',
      { field, reason },
    );

  /**
   * The unit, category, brand and model an item names are there and active,
   * and the model is the brand's. Only those that changed are checked: an
   * item keeps a category archived after it was put there.
   */
  const checkReferences = async (
    next: ItemFields & { serial: Item['serial'] },
    before: ItemFields | null,
  ): Promise<string | null> => {
    const changed = (field: keyof ItemFields) =>
      before === null || next[field] !== before[field];
    if (changed('unitId')) {
      const fractional = isSystemUnitId(next.unitId)
        ? systemUnitById(next.unitId)?.fractional
        : await catalog
            .findUnit(next.unitId)
            .then((unit) =>
              unit?.status === 'ACTIVE' ? unit.fractional : undefined,
            );
      if (fractional === undefined) throw badReference('unitId', 'not_found');
      // A serial number is for one whole thing at a time.
      if (fractional && next.serial !== null) {
        throw badReference('unitId', 'fractional_with_serial');
      }
    }
    let categoryName: string | null = null;
    if (next.categoryId !== null) {
      const category = await catalog.findCategory(next.categoryId);
      if (changed('categoryId') && category?.status !== 'ACTIVE') {
        throw badReference('categoryId', 'not_found');
      }
      categoryName = category?.name ?? null;
    }
    if (next.brandId !== null && changed('brandId')) {
      const brand = await catalog.findBrand(next.brandId);
      if (brand?.status !== 'ACTIVE')
        throw badReference('brandId', 'not_found');
    }
    if (next.modelId !== null && (changed('modelId') || changed('brandId'))) {
      const model = await catalog.findModel(next.modelId);
      if (model?.status !== 'ACTIVE')
        throw badReference('modelId', 'not_found');
      // BizTrack never checked this; a model is always of the item's brand.
      if (model.brandId !== next.brandId)
        throw badReference('modelId', 'other_brand');
    }
    return categoryName;
  };

  const newSku = async (categoryName: string | null): Promise<string> => {
    const pick = options.pick ?? ((n: number) => Math.floor(Math.random() * n));
    const prefix = skuPrefixOf(categoryName);
    for (let attempt = 0; attempt < SKU_TRIES; attempt += 1) {
      const sku = generateSku(prefix, pick);
      if (!(await catalog.findItemBySku(sku))) return sku;
    }
    throw failure(
      CATALOG_ERRORS.SKU_NOT_GENERATED,
      'No free code could be made. Try again, or give one.',
      'conflict',
    );
  };

  const setStatus = (
    input: InBusiness & { itemId: string },
    to: Item['status'],
  ) =>
    within(input, CATALOG_PERMISSIONS.archive, async () => {
      const item = await itemOf(input.itemId);
      if (item.status === to) return item;
      const saved = await catalog.updateItem({ ...item, status: to });
      await record(
        input,
        'update',
        { type: 'core.item', id: item.id },
        {
          changed: ['status'],
          status: to,
        },
      );
      return saved;
    });

  return {
    listItems: (input) =>
      within(input, CATALOG_PERMISSIONS.view, async () => {
        const limit = Math.min(
          Math.max(Math.trunc(input.limit ?? LIST_LIMIT.default), 1),
          LIST_LIMIT.max,
        );
        const search =
          typeof input.search === 'string' ? input.search.trim() : '';
        return catalog.listItems({
          status: input.status ?? 'ACTIVE',
          ...(input.categoryId === undefined
            ? {}
            : { categoryId: input.categoryId }),
          ...(input.brandId === undefined ? {} : { brandId: input.brandId }),
          ...(search === '' ? {} : { search }),
          after: input.after ?? null,
          limit,
        });
      }),

    getItem: (input) =>
      within(input, CATALOG_PERMISSIONS.view, () => itemOf(input.itemId)),

    findItemByCode: (input) =>
      within(input, CATALOG_PERMISSIONS.view, async () => {
        const code = typeof input.code === 'string' ? input.code.trim() : '';
        if (code === '') return null;
        // A barcode first: it is what a scanner reads.
        const byBarcode = await catalog.findItemByBarcode(code);
        if (byBarcode) return byBarcode;
        const bySku = await catalog.findItemBySku(code.toUpperCase());
        return bySku ? { item: bySku, packaging: null } : null;
      }),

    createItem: (input) =>
      within(input, CATALOG_PERMISSIONS.create, async () => {
        const itemId = idOf('itemId', input.itemId);
        const parsed = valueOf(parseNewItem(input.fields, await rulesOf()));
        const existing = await catalog.findItem(itemId);
        if (existing) {
          // The same command again: the item it made.
          const same =
            existing.kind === parsed.kind &&
            existing.serial === parsed.serial &&
            (parsed.sku === null || parsed.sku === existing.sku) &&
            (Object.keys(parsed.fields) as (keyof ItemFields)[]).every(
              (field) =>
                JSON.stringify(existing[field]) ===
                JSON.stringify(parsed.fields[field]),
            );
          if (same) return existing;
          throw failure(
            CATALOG_ERRORS.ID_TAKEN,
            'Another item has this id.',
            'conflict',
          );
        }
        // A code or barcode already taken is refused by the storage.
        const categoryName = await checkReferences(
          { ...parsed.fields, serial: parsed.serial },
          null,
        );
        const item: Item = {
          id: itemId,
          kind: parsed.kind,
          sku: parsed.sku ?? (await newSku(categoryName)),
          serial: parsed.serial,
          ...parsed.fields,
          status: 'ACTIVE',
          version: 1,
        };
        await catalog.insertItem(item);
        // Which item and code, never a price.
        await record(
          input,
          'create',
          { type: 'core.item', id: item.id },
          {
            kind: item.kind,
            sku: item.sku,
            generatedSku: parsed.sku === null,
          },
        );
        return item;
      }),

    updateItem: (input) =>
      within(input, CATALOG_PERMISSIONS.update, async () => {
        const current = await itemOf(input.itemId);
        if (current.version !== input.version) {
          throw failure(
            CATALOG_ERRORS.CHANGED_MEANWHILE,
            'Someone else changed it first. Read it again and retry.',
            'conflict',
          );
        }
        const plan = valueOf(
          planItemChange(
            current,
            input.changes,
            await rulesOf(),
            await usage.itemInUse(current.id),
          ),
        );
        if (plan.changed.length === 0) return { item: current, changed: [] };
        await checkReferences(plan.item, current);
        const saved = await catalog.updateItem(plan.item);
        await record(
          input,
          'update',
          { type: 'core.item', id: current.id },
          {
            changed: plan.changed,
          },
        );
        return { item: saved, changed: plan.changed };
      }),

    archiveItem: (input) => setStatus(input, 'ARCHIVED'),
    restoreItem: (input) => setStatus(input, 'ACTIVE'),

    deleteItem: (input) =>
      within(input, CATALOG_PERMISSIONS.archive, async () => {
        const item = await itemOf(input.itemId);
        valueOf(judgeItemDelete(await usage.itemInUse(item.id)));
        await catalog.deleteItem(item.id);
        await record(
          input,
          'delete',
          { type: 'core.item', id: item.id },
          { sku: item.sku },
        );
      }),
  };
};
