import { DomainError, err, ok, type Result } from '@hk/platform/universal';
import { CATALOG_ERRORS } from './errors';
import {
  fieldInvalid,
  nameKeyOf,
  parseName,
  parseOptionalText,
  type CatalogStatus,
} from './fields';

/**
 * Categories (ADR 0036): a tree of any depth, decided by Henson. An item
 * may sit in any category, not only in one with no sub-categories.
 *
 * Two categories under the same parent never share a name. A category
 * never sits under itself or one of its own sub-categories.
 */

export const CATEGORY_RULES = {
  nameMaxLength: 100,
  descriptionMaxLength: 1000,
} as const;

export interface Category {
  id: string;
  name: string;
  description: string | null;
  /** Null for a category at the top. */
  parentId: string | null;
  status: CatalogStatus;
  version: number;
}

export interface CategoryFields {
  name: string;
  description: string | null;
  parentId: string | null;
}

const parseParentId = (value: unknown): Result<string | null> => {
  if (value === undefined || value === null) return ok(null);
  if (typeof value !== 'string' || value === '') {
    return err(fieldInvalid('parentId', 'invalid'));
  }
  return ok(value);
};

export const parseCategoryFields = (input: unknown): Result<CategoryFields> => {
  const raw = (input ?? {}) as Record<string, unknown>;
  const name = parseName('name', raw['name'], CATEGORY_RULES.nameMaxLength);
  if (!name.ok) return name;
  const description = parseOptionalText(
    'description',
    raw['description'],
    CATEGORY_RULES.descriptionMaxLength,
  );
  if (!description.ok) return description;
  const parentId = parseParentId(raw['parentId']);
  if (!parentId.ok) return parentId;
  return ok({
    name: name.value,
    description: description.value,
    parentId: parentId.value,
  });
};

/** A change of name or description. Moving is its own use case. */
export const parseCategoryPatch = (
  input: unknown,
): Result<Partial<Pick<CategoryFields, 'name' | 'description'>>> => {
  if (typeof input !== 'object' || input === null) {
    return err(fieldInvalid('changes', 'invalid'));
  }
  const raw = input as Record<string, unknown>;
  const patch: Partial<Pick<CategoryFields, 'name' | 'description'>> = {};
  if ('name' in raw) {
    const name = parseName('name', raw['name'], CATEGORY_RULES.nameMaxLength);
    if (!name.ok) return name;
    patch.name = name.value;
  }
  if ('description' in raw) {
    const description = parseOptionalText(
      'description',
      raw['description'],
      CATEGORY_RULES.descriptionMaxLength,
    );
    if (!description.ok) return description;
    patch.description = description.value;
  }
  return ok(patch);
};

const failure = (
  code: string,
  message: string,
  kind: 'conflict' | 'validation',
): DomainError => new DomainError(code, message, { kind });

/** Whether a name is free under a parent: no other category there has it, archived ones included. */
export const judgeCategoryName = (
  name: string,
  parentId: string | null,
  categories: readonly Category[],
  selfId: string | null,
): Result<true> => {
  const key = nameKeyOf(name);
  const clash = categories.some(
    (category) =>
      category.id !== selfId &&
      category.parentId === parentId &&
      nameKeyOf(category.name) === key,
  );
  return clash
    ? err(
        failure(
          CATALOG_ERRORS.CATEGORY_NAME_TAKEN,
          'Another category here has this name.',
          'conflict',
        ),
      )
    : ok(true);
};

/** The ids of a category's sub-categories, at every depth. */
export const descendantsOf = (
  categoryId: string,
  categories: readonly Category[],
): Set<string> => {
  const found = new Set<string>();
  let frontier = [categoryId];
  while (frontier.length > 0) {
    const next: string[] = [];
    for (const category of categories) {
      if (
        category.parentId !== null &&
        frontier.includes(category.parentId) &&
        !found.has(category.id)
      ) {
        found.add(category.id);
        next.push(category.id);
      }
    }
    frontier = next;
  }
  return found;
};

/**
 * Where a category may go: under an active category that is neither
 * itself nor one of its sub-categories, or at the top. `selfId` is null
 * for a new category.
 */
export const judgeParent = (
  parentId: string | null,
  categories: readonly Category[],
  selfId: string | null,
): Result<true> => {
  if (parentId === null) return ok(true);
  if (
    selfId !== null &&
    (parentId === selfId || descendantsOf(selfId, categories).has(parentId))
  ) {
    return err(
      failure(
        CATALOG_ERRORS.CATEGORY_CYCLE,
        'A category cannot sit under itself or one of its sub-categories.',
        'validation',
      ),
    );
  }
  const parent = categories.find((category) => category.id === parentId);
  if (!parent || parent.status !== 'ACTIVE') {
    return err(
      failure(
        CATALOG_ERRORS.CATEGORY_PARENT_INVALID,
        'The parent category is not there, or is archived.',
        'validation',
      ),
    );
  }
  return ok(true);
};

/** A category is archived once none of its sub-categories is still active. */
export const judgeCategoryArchive = (
  category: Category,
  categories: readonly Category[],
): Result<true> =>
  categories.some(
    (each) => each.parentId === category.id && each.status === 'ACTIVE',
  )
    ? err(
        failure(
          CATALOG_ERRORS.CATEGORY_HAS_CHILDREN,
          'Archive its sub-categories first.',
          'conflict',
        ),
      )
    : ok(true);

/**
 * A category comes back only under an active parent, or at the top: one
 * under an archived parent would be hidden.
 */
export const judgeCategoryRestore = (
  category: Category,
  categories: readonly Category[],
): Result<true> => judgeParent(category.parentId, categories, category.id);

/**
 * A category is deleted only when nothing ever used it and it has no
 * sub-categories at all; otherwise it is archived.
 */
export const judgeCategoryDelete = (
  category: Category,
  categories: readonly Category[],
  inUse: boolean,
): Result<true> => {
  if (categories.some((each) => each.parentId === category.id)) {
    return err(
      failure(
        CATALOG_ERRORS.CATEGORY_HAS_CHILDREN,
        'It has sub-categories: delete or move them first.',
        'conflict',
      ),
    );
  }
  if (inUse) {
    return err(
      failure(
        CATALOG_ERRORS.CATEGORY_IN_USE,
        'Items use this category: archive it instead.',
        'conflict',
      ),
    );
  }
  return ok(true);
};

/** Each category's path from the top, by name: "Electronics › Phones". */
export const pathOf = (
  categoryId: string,
  categories: readonly Category[],
): string[] => {
  const byId = new Map(categories.map((category) => [category.id, category]));
  const path: string[] = [];
  const seen = new Set<string>();
  let current = byId.get(categoryId);
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    path.unshift(current.name);
    current =
      current.parentId === null ? undefined : byId.get(current.parentId);
  }
  return path;
};
