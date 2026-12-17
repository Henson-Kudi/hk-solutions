import { z } from 'zod';

/**
 * The business's catalog (ADR 0036 to 0039, ADR 0109), under /catalog, a
 * prefix of the `business` kind: every business has one. This part is its
 * groundwork: units of measure, categories, brands and their models, and
 * attributes with their values. Items come next.
 *
 * Reading needs `catalog:view`; every change here needs
 * `catalog:configure`. A new entry is made under an id the app chose, so
 * that sending it twice makes one. A change carries the `version` the
 * person saw: one made since is not overwritten (409). DELETE removes only
 * what nothing ever used; anything else is archived instead (409).
 *
 * The shapes here say what a field is. Core judges the rest: names unique
 * where they must be, a category never under itself.
 */
export const CATALOG_PREFIX = '/catalog';

export const CORE_CATALOG_ROUTES = {
  /** GET: the system units, then the business's. POST: a new one. */
  units: '/catalog/units',
  /** PATCH: the fields sent. DELETE: only if nothing ever used it. */
  unit: '/catalog/units/:unitId',
  /** POST. */
  unitArchive: '/catalog/units/:unitId/archive',
  /** POST. */
  unitRestore: '/catalog/units/:unitId/restore',

  /** GET: every category, flat, by name: the app builds the tree. POST: a new one. */
  categories: '/catalog/categories',
  /** PATCH: its name or description. DELETE: only with no sub-categories and never used. */
  category: '/catalog/categories/:categoryId',
  /** POST: under another category, or to the top with null. */
  categoryMove: '/catalog/categories/:categoryId/move',
  /** POST: only once its sub-categories are archived. */
  categoryArchive: '/catalog/categories/:categoryId/archive',
  /** POST. */
  categoryRestore: '/catalog/categories/:categoryId/restore',
  /**
   * PUT: offers the attribute first for the category's items, or changes
   * whether it is required. DELETE: unlinks it.
   */
  categoryAttribute: '/catalog/categories/:categoryId/attributes/:attributeId',

  /** GET: brands by name, each with its models. POST: a new one. */
  brands: '/catalog/brands',
  /** PATCH: its name or description. DELETE: with its models, only if no item uses either. */
  brand: '/catalog/brands/:brandId',
  /** POST: its models are hidden with it. */
  brandArchive: '/catalog/brands/:brandId/archive',
  /** POST: its models come back with it. */
  brandRestore: '/catalog/brands/:brandId/restore',
  /** POST: a new model of the brand. */
  brandModels: '/catalog/brands/:brandId/models',
  /** PATCH: its name. DELETE: only if no item uses it. */
  model: '/catalog/models/:modelId',
  /** POST. */
  modelArchive: '/catalog/models/:modelId/archive',
  /** POST. */
  modelRestore: '/catalog/models/:modelId/restore',

  /** GET: attributes in their order, each with its values and links. POST: a new one, at the end. */
  attributes: '/catalog/attributes',
  /** PUT: every attribute's id, in the order wanted. */
  attributeOrder: '/catalog/attributes/order',
  /** POST: those that fit what the business sells, if it has none yet. */
  attributeSeed: '/catalog/attributes/seed',
  /** PATCH: its name or display. DELETE: with its values, only if no variant uses it and no category links it. */
  attribute: '/catalog/attributes/:attributeId',
  /** POST. */
  attributeArchive: '/catalog/attributes/:attributeId/archive',
  /** POST. */
  attributeRestore: '/catalog/attributes/:attributeId/restore',
  /** POST: a new value, at the end. */
  attributeValues: '/catalog/attributes/:attributeId/values',
  /** PUT: every value's id of the attribute, in the order wanted. */
  valueOrder: '/catalog/attributes/:attributeId/values/order',
  /** PATCH: its text or colour. DELETE: only if no variant uses it. */
  value: '/catalog/values/:valueId',
  /** POST. */
  valueArchive: '/catalog/values/:valueId/archive',
  /** POST. */
  valueRestore: '/catalog/values/:valueId/restore',
} as const;

const id = z.uuid();
const version = z.number().int().min(1);
const nullableText = (max: number) => z.string().max(max).nullable();

export const catalogStatus = z.enum(['ACTIVE', 'ARCHIVED']);
export const unitKind = z.enum([
  'QUANTITY',
  'WEIGHT',
  'VOLUME',
  'LENGTH',
  'CUSTOM',
]);
export const attributeDisplay = z.enum(['CHIPS', 'SWATCHES', 'DROPDOWN']);
/** What a business sells, for the attributes it starts with. */
export const catalogBusinessKind = z.enum([
  'electronics',
  'clothing',
  'shoes',
  'pharmacy',
  'hardware',
  'other',
]);
export const catalogLanguage = z.enum(['en', 'fr']);
/** "#1A2B3C", for a swatch. */
const colour = z.string().regex(/^#[0-9A-Fa-f]{6}$/);

/** GET lists: archived entries only when asked. */
export const catalogListQuery = z.strictObject({
  includeArchived: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
});
export type CatalogListQuery = z.infer<typeof catalogListQuery>;

/** A change to an entry, from the version the person saw. */
const patchOf = <Shape extends z.ZodRawShape>(shape: Shape) =>
  z.strictObject({
    version,
    changes: z
      .strictObject(shape)
      .partial()
      .refine((changes) => Object.keys(changes).length > 0, {
        message: 'Name at least one field to change.',
      }),
  });

// ── Units ───────────────────────────────────────────────────────────────────

const unitFields = {
  name: z.string().min(1).max(50),
  abbreviation: nullableText(10),
  kind: unitKind,
  fractional: z.boolean(),
};

export const createUnitRequest = z.strictObject({
  unitId: id,
  fields: z.strictObject({
    name: unitFields.name,
    abbreviation: unitFields.abbreviation.optional(),
    kind: unitFields.kind,
    /** Follows the kind when left out: a weight takes decimals, a count does not. */
    fractional: unitFields.fractional.optional(),
  }),
});
export type CreateUnitRequest = z.infer<typeof createUnitRequest>;

export const updateUnitRequest = patchOf(unitFields);
export type UpdateUnitRequest = z.infer<typeof updateUnitRequest>;

const localized = z.strictObject({
  en: z.string(),
  fr: z.string(),
  ar: z.string().optional(),
});

/** A unit every business has, named in every language, never changed. */
export const systemUnitView = z.strictObject({
  /** "system:piece". */
  id: z.string().startsWith('system:'),
  name: localized,
  abbreviation: localized,
  kind: unitKind,
  fractional: z.boolean(),
  system: z.literal(true),
  status: z.literal('ACTIVE'),
});

export const businessUnitView = z.strictObject({
  id,
  name: z.string(),
  abbreviation: z.string().nullable(),
  kind: unitKind,
  fractional: z.boolean(),
  status: catalogStatus,
  version,
});
export type BusinessUnitView = z.infer<typeof businessUnitView>;

export const unitList = z.strictObject({
  units: z.array(
    z.union([
      systemUnitView,
      businessUnitView.extend({ system: z.literal(false) }),
    ]),
  ),
});
export type UnitList = z.infer<typeof unitList>;

// ── Categories ──────────────────────────────────────────────────────────────

export const createCategoryRequest = z.strictObject({
  categoryId: id,
  fields: z.strictObject({
    name: z.string().min(1).max(100),
    description: nullableText(1000).optional(),
    /** Under this category; at the top when left out or null. */
    parentId: id.nullable().optional(),
  }),
});
export type CreateCategoryRequest = z.infer<typeof createCategoryRequest>;

export const updateCategoryRequest = patchOf({
  name: z.string().min(1).max(100),
  description: nullableText(1000),
});
export type UpdateCategoryRequest = z.infer<typeof updateCategoryRequest>;

export const moveCategoryRequest = z.strictObject({
  version,
  /** Null for the top. */
  parentId: id.nullable(),
});
export type MoveCategoryRequest = z.infer<typeof moveCategoryRequest>;

export const categoryView = z.strictObject({
  id,
  name: z.string(),
  description: z.string().nullable(),
  parentId: id.nullable(),
  status: catalogStatus,
  version,
});
export type CategoryView = z.infer<typeof categoryView>;

export const categoryList = z.strictObject({
  categories: z.array(categoryView),
});
export type CategoryList = z.infer<typeof categoryList>;

// ── Brands and models ───────────────────────────────────────────────────────

export const createBrandRequest = z.strictObject({
  brandId: id,
  fields: z.strictObject({
    name: z.string().min(1).max(120),
    description: nullableText(500).optional(),
  }),
});
export type CreateBrandRequest = z.infer<typeof createBrandRequest>;

export const updateBrandRequest = patchOf({
  name: z.string().min(1).max(120),
  description: nullableText(500),
});
export type UpdateBrandRequest = z.infer<typeof updateBrandRequest>;

export const createModelRequest = z.strictObject({
  modelId: id,
  name: z.string().min(1).max(120),
});
export type CreateModelRequest = z.infer<typeof createModelRequest>;

export const renameModelRequest = z.strictObject({
  version,
  name: z.string().min(1).max(120),
});
export type RenameModelRequest = z.infer<typeof renameModelRequest>;

export const modelView = z.strictObject({
  id,
  brandId: id,
  name: z.string(),
  status: catalogStatus,
  version,
});
export type ModelView = z.infer<typeof modelView>;

export const brandView = z.strictObject({
  id,
  name: z.string(),
  description: z.string().nullable(),
  status: catalogStatus,
  version,
});
export type BrandView = z.infer<typeof brandView>;

export const brandList = z.strictObject({
  brands: z.array(brandView.extend({ models: z.array(modelView) })),
});
export type BrandList = z.infer<typeof brandList>;

// ── Attributes, values and links ────────────────────────────────────────────

export const createAttributeRequest = z.strictObject({
  attributeId: id,
  fields: z.strictObject({
    name: z.string().min(1).max(100),
    /** Chips when left out. */
    display: attributeDisplay.optional(),
  }),
});
export type CreateAttributeRequest = z.infer<typeof createAttributeRequest>;

export const updateAttributeRequest = patchOf({
  name: z.string().min(1).max(100),
  display: attributeDisplay,
});
export type UpdateAttributeRequest = z.infer<typeof updateAttributeRequest>;

export const createValueRequest = z.strictObject({
  valueId: id,
  fields: z.strictObject({
    value: z.string().min(1).max(100),
    colour: colour.nullable().optional(),
  }),
});
export type CreateValueRequest = z.infer<typeof createValueRequest>;

export const updateValueRequest = patchOf({
  value: z.string().min(1).max(100),
  colour: colour.nullable(),
});
export type UpdateValueRequest = z.infer<typeof updateValueRequest>;

/** Every id, archived ones included, in the order wanted. */
export const reorderRequest = z.strictObject({
  order: z.array(id).min(1).max(500),
});
export type ReorderRequest = z.infer<typeof reorderRequest>;

export const linkAttributeRequest = z.strictObject({
  /** Whether an item of the category must choose a value of it. Not required when left out. */
  required: z.boolean().optional(),
});
export type LinkAttributeRequest = z.infer<typeof linkAttributeRequest>;

export const seedAttributesRequest = z.strictObject({
  kind: catalogBusinessKind,
  language: catalogLanguage,
});
export type SeedAttributesRequest = z.infer<typeof seedAttributesRequest>;

export const seedAttributesResult = z.strictObject({
  /** How many attributes were made: 0 when the business had some already. */
  created: z.number().int().min(0),
});
export type SeedAttributesResult = z.infer<typeof seedAttributesResult>;

export const attributeView = z.strictObject({
  id,
  name: z.string(),
  display: attributeDisplay,
  /** Its place among the attributes, from 0. */
  position: z.number().int().min(0),
  status: catalogStatus,
  version,
});
export type AttributeView = z.infer<typeof attributeView>;

export const valueView = z.strictObject({
  id,
  attributeId: id,
  value: z.string(),
  colour: z.string().nullable(),
  /** Its place among the attribute's values, from 0. */
  position: z.number().int().min(0),
  status: catalogStatus,
  version,
});
export type ValueView = z.infer<typeof valueView>;

export const attributeLinkView = z.strictObject({
  categoryId: id,
  attributeId: id,
  required: z.boolean(),
});
export type AttributeLinkView = z.infer<typeof attributeLinkView>;

export const attributeList = z.strictObject({
  attributes: z.array(
    attributeView.extend({
      values: z.array(valueView),
      links: z.array(attributeLinkView),
    }),
  ),
});
export type AttributeList = z.infer<typeof attributeList>;

export const reorderedAttributes = z.strictObject({
  attributes: z.array(attributeView),
});
export type ReorderedAttributes = z.infer<typeof reorderedAttributes>;

export const reorderedValues = z.strictObject({
  values: z.array(valueView),
});
export type ReorderedValues = z.infer<typeof reorderedValues>;
