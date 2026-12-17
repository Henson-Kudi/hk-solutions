import { z } from 'zod';

/**
 * The business's catalog (ADR 0036 to 0039), under /catalog, a prefix of
 * the `business` kind: every business has one. Its groundwork (units of
 * measure, categories, brands and their models, attributes with their
 * values: ADR 0109), and its items with their packagings, variants and
 * kits (ADR 0110).
 *
 * Reading needs `catalog:view`. A change to the groundwork needs
 * `catalog:configure`; to items and variants `catalog:create`,
 * `catalog:update`, or `catalog:archive` (which also deletes). A new entry is made under an id the app chose, so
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

  /**
   * GET: items by name, a page at a time. `catalog:view`. POST: a new one,
   * goods, a service or a kit. `catalog:create`.
   */
  items: '/catalog/items',
  /** GET: what a scanned or typed code names. `catalog:view`. */
  itemLookup: '/catalog/items/lookup',
  /**
   * GET: one. `catalog:view`. PATCH: the fields sent. `catalog:update`.
   * DELETE: only if nothing ever used it. `catalog:archive`.
   */
  item: '/catalog/items/:itemId',
  /** POST. `catalog:archive`. */
  itemArchive: '/catalog/items/:itemId/archive',
  /** POST. `catalog:archive`. */
  itemRestore: '/catalog/items/:itemId/restore',
  /** GET: the item's variants, by number. `catalog:view`. POST: one more. `catalog:create`. */
  itemVariants: '/catalog/items/:itemId/variants',
  /** POST: the variants the values picked would make, making none. `catalog:view`. */
  variantPreview: '/catalog/items/:itemId/variants/preview',
  /** POST: every combination of the values picked not made yet. `catalog:create`. */
  variantGenerate: '/catalog/items/:itemId/variants/generate',
  /**
   * PATCH: its name, barcode, price or cost. `catalog:update`. DELETE: only
   * if nothing ever used it. `catalog:archive`.
   */
  variant: '/catalog/variants/:variantId',
  /** POST. `catalog:archive`. */
  variantArchive: '/catalog/variants/:variantId/archive',
  /** POST. `catalog:archive`. */
  variantRestore: '/catalog/variants/:variantId/restore',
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

// ── Items ───────────────────────────────────────────────────────────────────

export const itemKind = z.enum(['goods', 'service', 'kit']);
export const serialKind = z.enum(['IMEI', 'SERIAL_NUMBER', 'BARCODE']);
/**
 * An amount in the business's currency, as an exact decimal string: "1500",
 * "12.50". Never a number. Core refuses more decimals than the currency has.
 */
export const catalogAmount = z.string().regex(/^\d{1,10}(\.\d{1,6})?$/);
/** A system unit ("system:piece") or one of the business's. */
const unitRef = z.string().min(1).max(64);
const barcode = z.string().min(1).max(64);

export const packagingFields = z.strictObject({
  /** "Carton", "Paquet de 12". */
  name: z.string().min(1).max(50),
  /** How many base units it holds: 2 or more. */
  quantity: z.number().int().min(2).max(1_000_000),
  barcode: barcode.nullable().optional(),
  /** Its own price; quantity x the item's when left out or null. */
  price: catalogAmount.nullable().optional(),
});

export const kitPartFields = z.strictObject({
  itemId: id,
  /** The variant, when the part has variants. */
  variantId: id.nullable().optional(),
  /** In the part's base unit: "2", or "0.5" of something sold by weight. */
  quantity: z.string().regex(/^\d{1,7}(\.\d{1,3})?$/),
});

const itemShape = {
  name: z.string().min(1).max(200),
  description: nullableText(2000),
  categoryId: id.nullable(),
  brandId: id.nullable(),
  modelId: id.nullable(),
  unitId: unitRef,
  barcode: barcode.nullable(),
  price: catalogAmount,
  cost: catalogAmount.nullable(),
  /** One of the country pack's codes: "TVA_STD". */
  taxCode: z.string().min(1).max(40),
  tracksStock: z.boolean(),
  packagings: z.array(packagingFields).max(10),
  parts: z.array(kitPartFields).max(50),
};

/**
 * A new item. Goods when no kind is given, counted in pieces, stocked. A
 * service is counted in services and never stocked; a kit is made of its
 * parts and holds no stock. The code is made up when left blank; the tax
 * code is the pack's proposal for the business when left out.
 */
export const createItemRequest = z.strictObject({
  itemId: id,
  fields: z.strictObject({
    kind: itemKind.optional(),
    /** The code (SKU): capitals, unique in the business; fixed once made. */
    sku: z.string().max(40).nullable().optional(),
    /** For stocked goods told apart one by one. Fixed once made. */
    serial: serialKind.nullable().optional(),
    name: itemShape.name,
    description: itemShape.description.optional(),
    categoryId: itemShape.categoryId.optional(),
    brandId: itemShape.brandId.optional(),
    modelId: itemShape.modelId.optional(),
    unitId: itemShape.unitId.optional(),
    barcode: itemShape.barcode.optional(),
    price: itemShape.price,
    cost: itemShape.cost.optional(),
    taxCode: itemShape.taxCode.optional(),
    tracksStock: itemShape.tracksStock.optional(),
    packagings: itemShape.packagings.optional(),
    parts: itemShape.parts.optional(),
  }),
});
export type CreateItemRequest = z.infer<typeof createItemRequest>;

/** Only the fields to change; a list is replaced whole. Kind, serial and code never change. */
export const updateItemRequest = patchOf(itemShape);
export type UpdateItemRequest = z.infer<typeof updateItemRequest>;

export const listItemsQuery = z.strictObject({
  status: catalogStatus.optional(),
  categoryId: id.optional(),
  brandId: id.optional(),
  /** Words of the name, or the start of a code or barcode. */
  search: z.string().min(1).max(100).optional(),
  /** The `next` of the page before. */
  after: z.string().min(1).max(400).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type ListItemsQuery = z.infer<typeof listItemsQuery>;

export const itemLookupQuery = z.strictObject({
  /** As scanned or typed: a code in any letters, or a barcode. */
  code: z.string().min(1).max(100),
});
export type ItemLookupQuery = z.infer<typeof itemLookupQuery>;

export const packagingView = z.strictObject({
  name: z.string(),
  quantity: z.number().int(),
  barcode: z.string().nullable(),
  price: z.string().nullable(),
});

export const itemView = z.strictObject({
  id,
  kind: itemKind,
  sku: z.string(),
  serial: serialKind.nullable(),
  name: z.string(),
  description: z.string().nullable(),
  categoryId: id.nullable(),
  brandId: id.nullable(),
  modelId: id.nullable(),
  unitId: z.string(),
  barcode: z.string().nullable(),
  price: z.string(),
  cost: z.string().nullable(),
  taxCode: z.string(),
  tracksStock: z.boolean(),
  packagings: z.array(packagingView),
  parts: z.array(
    z.strictObject({
      itemId: id,
      variantId: id.nullable(),
      quantity: z.string(),
    }),
  ),
  status: catalogStatus,
  version,
});
export type ItemView = z.infer<typeof itemView>;

export const itemPage = z.strictObject({
  items: z.array(itemView),
  /** Sent back as `after` for the next page; null on the last. */
  next: z.string().nullable(),
});
export type ItemPage = z.infer<typeof itemPage>;

export const itemUpdated = z.strictObject({
  item: itemView,
  /** The fields that changed. */
  changed: z.array(z.string()),
});
export type ItemUpdated = z.infer<typeof itemUpdated>;

// ── Variants ────────────────────────────────────────────────────────────────

const variantValue = z.strictObject({ attributeId: id, valueId: id });

export const variantView = z.strictObject({
  id,
  itemId: id,
  /** Its item's code, "/" and its number: "TEL-K3J9QX/2". */
  code: z.string(),
  name: z.string(),
  values: z.array(variantValue),
  barcode: z.string().nullable(),
  /** Its own price, or null for the item's. */
  price: z.string().nullable(),
  cost: z.string().nullable(),
  status: catalogStatus,
  version,
});
export type VariantView = z.infer<typeof variantView>;

export const variantList = z.strictObject({ variants: z.array(variantView) });
export type VariantList = z.infer<typeof variantList>;

export const itemLookup = z.strictObject({
  item: itemView,
  /** The packaging whose barcode it was. */
  packaging: packagingView.nullable(),
  /** The variant whose code or barcode it was. */
  variant: variantView.nullable(),
});
export type ItemLookup = z.infer<typeof itemLookup>;

/** The values picked, per attribute, and changes to single combinations. */
export const variantPlanRequest = z.strictObject({
  selections: z
    .array(
      z.strictObject({
        attributeId: id,
        valueIds: z.array(id).min(1).max(100),
      }),
    )
    .min(1)
    .max(10),
  overrides: z
    .array(
      z.strictObject({
        /** The combination: one value per attribute picked. */
        valueIds: z.array(id).min(1).max(10),
        /** Left out: never made. */
        exclude: z.boolean().optional(),
        name: z.string().min(1).max(200).optional(),
        price: catalogAmount.optional(),
        cost: catalogAmount.optional(),
      }),
    )
    .max(500)
    .optional(),
});
export type VariantPlanRequest = z.infer<typeof variantPlanRequest>;

export const variantPreview = z.strictObject({
  variants: z.array(
    z.strictObject({
      name: z.string(),
      values: z.array(variantValue),
      price: z.string().nullable(),
      cost: z.string().nullable(),
      /** Left out by an override: shown, never made. */
      excluded: z.boolean(),
      /** The item has it already: not made again. */
      exists: z.boolean(),
    }),
  ),
});
export type VariantPreview = z.infer<typeof variantPreview>;

/** One variant, by its values or by a name of its own. */
export const addVariantRequest = z.strictObject({
  variantId: id,
  fields: z.strictObject({
    values: z.array(variantValue).max(10).optional(),
    name: z.string().min(1).max(200).nullable().optional(),
    barcode: barcode.nullable().optional(),
    price: catalogAmount.nullable().optional(),
    cost: catalogAmount.nullable().optional(),
  }),
});
export type AddVariantRequest = z.infer<typeof addVariantRequest>;

export const updateVariantRequest = patchOf({
  name: z.string().min(1).max(200),
  barcode: barcode.nullable(),
  price: catalogAmount.nullable(),
  cost: catalogAmount.nullable(),
});
export type UpdateVariantRequest = z.infer<typeof updateVariantRequest>;
