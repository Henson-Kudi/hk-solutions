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
  type ItemRules,
  type Model,
  type Variant,
  barcodesOf,
} from '@hk/core/catalog/domain';
import { DomainError } from '@hk/platform/universal';
import type {
  Actor,
  BusinessGate,
  BusinessScope,
  CatalogAudit,
  CatalogAuditEvent,
  CatalogProfiles,
  CatalogRepository,
  CatalogUnitOfWork,
  CatalogUsage,
} from './ports';

/**
 * The catalog in memory: on a device, and FOR TESTS. It passes
 * catalogRepositoryConformance like every other storage.
 */

const keyOf = (scope: BusinessScope): string =>
  `${scope.tenantId}/${scope.businessId}`;

/** In the order every storage lists them: by name key, then id. */
export const byNameThenId = (
  a: { name: string; id: string },
  b: { name: string; id: string },
): number => {
  const left = `${nameKeyOf(a.name)}\u0000${a.id}`;
  const right = `${nameKeyOf(b.name)}\u0000${b.id}`;
  return left < right ? -1 : left > right ? 1 : 0;
};

interface Book {
  units: BusinessUnit[];
  categories: Category[];
  brands: Brand[];
  models: Model[];
  attributes: Attribute[];
  values: AttributeValue[];
  links: AttributeLink[];
  items: Item[];
  variants: Variant[];
}

type Listed =
  | 'units'
  | 'categories'
  | 'brands'
  | 'models'
  | 'attributes'
  | 'values'
  | 'items'
  | 'variants';

/** A variant's number, from its code: "TEL-K3J9QX/2" is 2. */
const numberOf = (variant: Variant): number =>
  Number(variant.code.slice(variant.code.lastIndexOf('/') + 1));

/** Attributes and values in the order every storage lists them. */
const byPosition = (
  a: { position: number; id: string },
  b: { position: number; id: string },
): number =>
  a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const byAttributeThenPosition = (
  a: AttributeValue,
  b: AttributeValue,
): number =>
  a.attributeId < b.attributeId
    ? -1
    : a.attributeId > b.attributeId
      ? 1
      : byPosition(a, b);

const byLink = (a: AttributeLink, b: AttributeLink): number => {
  const left = `${a.categoryId}\u0000${a.attributeId}`;
  const right = `${b.categoryId}\u0000${b.attributeId}`;
  return left < right ? -1 : left > right ? 1 : 0;
};

export interface InMemoryCatalogStore {
  catalog: CatalogRepository;
  unitOfWork: CatalogUnitOfWork;
}

export const createInMemoryCatalogStore = (): InMemoryCatalogStore => {
  let books: Record<string, Book> = {};
  let place: BusinessScope | null = null;

  const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

  const here = (what: string): Book => {
    if (!place) {
      throw new DomainError(
        'TRANSACTION_MISSING',
        'The catalog was used outside a unit of work.',
        { kind: 'invariant', details: { what } },
      );
    }
    return (books[keyOf(place)] ??= {
      units: [],
      categories: [],
      brands: [],
      models: [],
      attributes: [],
      values: [],
      links: [],
      items: [],
      variants: [],
    });
  };

  /** Ids are unique across businesses, as in every storage. */
  const idTaken = (id: string, list: Listed): boolean =>
    Object.values(books).some((book) =>
      (book[list] as { id: string }[]).some((row) => row.id === id),
    );

  const taken = (): DomainError =>
    new DomainError(CATALOG_ERRORS.ID_TAKEN, 'The id is in use.', {
      kind: 'conflict',
    });
  const moved = (): DomainError =>
    new DomainError(
      CATALOG_ERRORS.CHANGED_MEANWHILE,
      'Someone else changed it first.',
      { kind: 'conflict' },
    );

  /**
   * A barcode is carried by one item, one packaging or one variant in a
   * business. `self` is the record being written.
   */
  const barcodesFree = (book: Book, barcodes: string[], self: string): void => {
    const held = new Set([
      ...book.items
        .filter((other) => other.id !== self)
        .flatMap((other) => barcodesOf(other)),
      ...book.variants.flatMap((other) =>
        other.id === self || other.barcode === null ? [] : [other.barcode],
      ),
    ]);
    if (barcodes.some((barcode) => held.has(barcode))) {
      throw new DomainError(
        CATALOG_ERRORS.BARCODE_TAKEN,
        'The barcode is in use.',
        {
          kind: 'conflict',
        },
      );
    }
  };

  const save = <T extends { id: string; version: number }>(
    list: T[],
    next: T,
  ): T => {
    const index = list.findIndex((row) => row.id === next.id);
    const stored = list[index];
    if (!stored || stored.version !== next.version) throw moved();
    const saved = { ...next, version: next.version + 1 };
    list[index] = saved;
    return copy(saved);
  };

  /**
   * find, list, insert and update for one kind of record: the same in
   * every list.
   */
  function listed<Kind extends 'brands' | 'models' | 'attributes' | 'values'>(
    kind: Kind,
    order: (a: Book[Kind][number], b: Book[Kind][number]) => number,
  ) {
    type Record = Book[Kind][number];
    const rows = (what: string) => here(what)[kind] as Record[];
    const noun = (
      {
        brands: 'Brand',
        models: 'Model',
        attributes: 'Attribute',
        values: 'Value',
      } as const
    )[kind];
    return {
      [`find${noun}`]: async (id: string) =>
        copy(rows(`find${noun}`).find((row) => row.id === id) ?? null),
      [`list${noun}s`]: async () => copy([...rows(`list${noun}s`)].sort(order)),
      [`insert${noun}`]: async (row: Record) => {
        const list = rows(`insert${noun}`);
        if (idTaken(row.id, kind)) throw taken();
        list.push(copy(row));
      },
      [`update${noun}`]: async (row: Record) =>
        save(rows(`update${noun}`), copy(row)),
    } as unknown as Pick<
      CatalogRepository,
      | `find${typeof noun}`
      | `list${typeof noun}s`
      | `insert${typeof noun}`
      | `update${typeof noun}`
    >;
  }

  const catalog: CatalogRepository = {
    findUnit: async (unitId) =>
      copy(here('findUnit').units.find((unit) => unit.id === unitId) ?? null),
    listUnits: async () =>
      copy([...here('listUnits').units].sort(byNameThenId)),
    insertUnit: async (unit) => {
      const book = here('insertUnit');
      if (idTaken(unit.id, 'units')) throw taken();
      book.units.push(copy(unit));
    },
    updateUnit: async (unit) => save(here('updateUnit').units, copy(unit)),
    deleteUnit: async (unitId) => {
      const book = here('deleteUnit');
      book.units = book.units.filter((unit) => unit.id !== unitId);
    },
    findCategory: async (categoryId) =>
      copy(
        here('findCategory').categories.find(
          (category) => category.id === categoryId,
        ) ?? null,
      ),
    listCategories: async () =>
      copy([...here('listCategories').categories].sort(byNameThenId)),
    insertCategory: async (category) => {
      const book = here('insertCategory');
      if (idTaken(category.id, 'categories')) throw taken();
      book.categories.push(copy(category));
    },
    updateCategory: async (category) =>
      save(here('updateCategory').categories, copy(category)),
    deleteCategory: async (categoryId) => {
      const book = here('deleteCategory');
      book.categories = book.categories.filter(
        (category) => category.id !== categoryId,
      );
    },
    ...listed('brands', byNameThenId),
    ...listed('models', byNameThenId),
    ...listed('attributes', byPosition),
    ...listed('values', byAttributeThenPosition),
    deleteBrand: async (brandId) => {
      const book = here('deleteBrand');
      book.models = book.models.filter((model) => model.brandId !== brandId);
      book.brands = book.brands.filter((brand) => brand.id !== brandId);
    },
    deleteModel: async (modelId) => {
      const book = here('deleteModel');
      book.models = book.models.filter((model) => model.id !== modelId);
    },
    deleteAttribute: async (attributeId) => {
      const book = here('deleteAttribute');
      book.values = book.values.filter(
        (value) => value.attributeId !== attributeId,
      );
      book.attributes = book.attributes.filter(
        (each) => each.id !== attributeId,
      );
    },
    deleteValue: async (valueId) => {
      const book = here('deleteValue');
      book.values = book.values.filter((value) => value.id !== valueId);
    },
    listLinks: async () => copy([...here('listLinks').links].sort(byLink)),
    saveLink: async (link) => {
      const book = here('saveLink');
      book.links = [
        ...book.links.filter(
          (each) =>
            each.categoryId !== link.categoryId ||
            each.attributeId !== link.attributeId,
        ),
        copy(link),
      ];
    },
    findItem: async (itemId) =>
      copy(here('findItem').items.find((item) => item.id === itemId) ?? null),
    listItems: async (query) => {
      const after = query.after ?? null;
      const search = query.search;
      const words = search === undefined ? null : nameKeyOf(search);
      return copy(
        here('listItems')
          .items.filter(
            (item) =>
              (query.status === undefined || item.status === query.status) &&
              (query.categoryId === undefined ||
                item.categoryId === query.categoryId) &&
              (query.brandId === undefined || item.brandId === query.brandId) &&
              (search === undefined ||
                nameKeyOf(item.name).includes(words ?? '') ||
                item.sku.startsWith(search.toUpperCase()) ||
                barcodesOf(item).some((barcode) =>
                  barcode.startsWith(search),
                )) &&
              (after === null ||
                `${nameKeyOf(item.name)}\u0000${item.id}` >
                  `${after.nameKey}\u0000${after.id}`),
          )
          .sort(byNameThenId)
          .slice(0, query.limit),
      );
    },
    findItemBySku: async (sku) =>
      copy(
        here('findItemBySku').items.find((item) => item.sku === sku) ?? null,
      ),
    findItemByBarcode: async (barcode) => {
      for (const item of here('findItemByBarcode').items) {
        if (item.barcode === barcode) return copy({ item, packaging: null });
        const packaging = item.packagings.find(
          (each) => each.barcode === barcode,
        );
        if (packaging) return copy({ item, packaging });
      }
      return null;
    },
    insertItem: async (item) => {
      const book = here('insertItem');
      if (idTaken(item.id, 'items')) throw taken();
      if (book.items.some((other) => other.sku === item.sku)) {
        throw new DomainError(CATALOG_ERRORS.SKU_TAKEN, 'The code is in use.', {
          kind: 'conflict',
        });
      }
      barcodesFree(book, barcodesOf(item), item.id);
      book.items.push(copy(item));
    },
    updateItem: async (item) => {
      const book = here('updateItem');
      barcodesFree(book, barcodesOf(item), item.id);
      return save(book.items, copy(item));
    },
    deleteItem: async (itemId) => {
      const book = here('deleteItem');
      book.variants = book.variants.filter(
        (variant) => variant.itemId !== itemId,
      );
      book.items = book.items.filter((item) => item.id !== itemId);
    },
    findVariant: async (variantId) =>
      copy(
        here('findVariant').variants.find(
          (variant) => variant.id === variantId,
        ) ?? null,
      ),
    listVariants: async (itemId) =>
      copy(
        here('listVariants')
          .variants.filter((variant) => variant.itemId === itemId)
          .sort((a, b) => numberOf(a) - numberOf(b)),
      ),
    findVariantByBarcode: async (barcode) =>
      copy(
        here('findVariantByBarcode').variants.find(
          (variant) => variant.barcode === barcode,
        ) ?? null,
      ),
    findVariantByCode: async (code) =>
      copy(
        here('findVariantByCode').variants.find(
          (variant) => variant.code === code,
        ) ?? null,
      ),
    insertVariant: async (variant) => {
      const book = here('insertVariant');
      if (idTaken(variant.id, 'variants')) throw taken();
      barcodesFree(
        book,
        variant.barcode === null ? [] : [variant.barcode],
        variant.id,
      );
      book.variants.push(copy(variant));
    },
    updateVariant: async (variant) => {
      const book = here('updateVariant');
      barcodesFree(
        book,
        variant.barcode === null ? [] : [variant.barcode],
        variant.id,
      );
      return save(book.variants, copy(variant));
    },
    deleteVariant: async (variantId) => {
      const book = here('deleteVariant');
      book.variants = book.variants.filter(
        (variant) => variant.id !== variantId,
      );
    },
    variantsUsing: async (reference) =>
      here('variantsUsing').variants.some((variant) =>
        variant.values.some((value) =>
          'attributeId' in reference
            ? value.attributeId === reference.attributeId
            : value.valueId === reference.valueId,
        ),
      ),
    kitsUsing: async (reference) =>
      here('kitsUsing').items.some((item) =>
        item.parts.some((part) =>
          'itemId' in reference
            ? part.itemId === reference.itemId
            : part.variantId === reference.variantId,
        ),
      ),
    itemsUsing: async (reference) => {
      const [field, value] = Object.entries(reference)[0] as [
        keyof Item,
        string,
      ];
      return here('itemsUsing').items.some((item) => item[field] === value);
    },
    deleteLink: async (categoryId, attributeId) => {
      const book = here('deleteLink');
      book.links = book.links.filter(
        (each) =>
          each.categoryId !== categoryId || each.attributeId !== attributeId,
      );
    },
  };

  const unitOfWork: CatalogUnitOfWork = {
    tenant: async (scope, action) => {
      if (place) {
        if (keyOf(place) !== keyOf(scope)) {
          throw new DomainError(
            'TRANSACTION_KIND_MISMATCH',
            'A unit of work for another business is already open.',
            { kind: 'invariant' },
          );
        }
        return action();
      }
      const before = copy(books);
      place = scope;
      try {
        return await action();
      } catch (error) {
        books = before;
        throw error;
      } finally {
        place = null;
      }
    },
  };

  return { catalog, unitOfWork };
};

/** Which units and categories items use, FOR TESTS: `set` says so. */
export const createTestCatalogUsage = (): CatalogUsage & {
  set(id: string, inUse: boolean): void;
} => {
  const used = new Set<string>();
  const inUse = async (id: string) => used.has(id);
  return {
    set: (id, isUsed) => {
      if (isUsed) used.add(id);
      else used.delete(id);
    },
    unitInUse: inUse,
    categoryInUse: inUse,
    brandInUse: inUse,
    modelInUse: inUse,
    attributeInUse: inUse,
    valueInUse: inUse,
    itemInUse: inUse,
    variantInUse: inUse,
  };
};

/** The made-up business's currency and tax codes, FOR TESTS: XAF has no decimals. */
export const TEST_ITEM_RULES: ItemRules = {
  currency: 'XAF',
  taxCodes: ['VAT_STD', 'VAT_EXEMPT'],
  defaultTaxCode: 'VAT_STD',
};

export const createFixedCatalogProfiles = (
  rules: ItemRules = TEST_ITEM_RULES,
): CatalogProfiles => ({ current: async () => rules });

/**
 * Whole numbers to make codes from, FOR TESTS: each call gives the next of
 * `picks`, round and round, so made-up codes are known in advance. Seven
 * numbers for six characters, so one code is not the same as the next.
 */
export const createFixedPick = (
  picks: readonly number[] = [0, 1, 2, 3, 4, 5, 6],
): ((n: number) => number) => {
  let index = 0;
  return (n) => {
    const value = (picks[index % picks.length] ?? 0) % n;
    index += 1;
    return value;
  };
};

/** A stand-in for the business, FOR TESTS: everyone may enter unless told otherwise. */
export const createFakeCatalogGate = (
  options: { refuse?: readonly string[] } = {},
): BusinessGate => ({
  enter: async (actor: Actor) => {
    if (options.refuse?.includes(actor.userId)) {
      throw new DomainError('TENANCY_NOT_A_MEMBER', 'Not a member.', {
        kind: 'forbidden',
      });
    }
  },
});

export const createRecordingCatalogAudit = (): CatalogAudit & {
  events: (CatalogAuditEvent & { scope: BusinessScope })[];
} => {
  const events: (CatalogAuditEvent & { scope: BusinessScope })[] = [];
  return {
    events,
    record: async (scope, event) => {
      events.push({ ...event, scope });
    },
  };
};
