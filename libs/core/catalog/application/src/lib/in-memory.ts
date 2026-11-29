import {
  CATALOG_ERRORS,
  nameKeyOf,
  type BusinessUnit,
  type Category,
} from '@hk/core/catalog/domain';
import { DomainError } from '@hk/platform/universal';
import type {
  Actor,
  BusinessGate,
  BusinessScope,
  CatalogAudit,
  CatalogAuditEvent,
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
}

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
    return (books[keyOf(place)] ??= { units: [], categories: [] });
  };

  /** Ids are unique across businesses, as in every storage. */
  const idTaken = (id: string, list: 'units' | 'categories'): boolean =>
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
  return {
    set: (id, inUse) => {
      if (inUse) used.add(id);
      else used.delete(id);
    },
    unitInUse: async (unitId) => used.has(unitId),
    categoryInUse: async (categoryId) => used.has(categoryId),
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
