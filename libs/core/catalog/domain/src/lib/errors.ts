/**
 * Error codes of the catalog. Each is a stable identifier clients branch on
 * and translate.
 */
export const CATALOG_ERRORS = {
  /** The person may not do this to the catalog. */
  ACCESS_DENIED: 'CATALOG_ACCESS_DENIED',
  /** A field is not valid. Details name the field and the reason. */
  FIELD_INVALID: 'CATALOG_FIELD_INVALID',
  /** The id is taken by something else. */
  ID_TAKEN: 'CATALOG_ID_TAKEN',
  /** Someone else changed it first. Read it again and retry. */
  CHANGED_MEANWHILE: 'CATALOG_CHANGED_MEANWHILE',

  UNIT_NOT_FOUND: 'CATALOG_UNIT_NOT_FOUND',
  /** Another unit of the business, or a system unit, has this name. */
  UNIT_NAME_TAKEN: 'CATALOG_UNIT_NAME_TAKEN',
  /** System units are the same for every business: they are not changed. */
  UNIT_SYSTEM: 'CATALOG_UNIT_SYSTEM',
  /** Items use the unit: what it measures and whether it takes decimals stay, and it is not deleted. */
  UNIT_IN_USE: 'CATALOG_UNIT_IN_USE',
  /** An archived unit is not edited. Restore it first. */
  UNIT_ARCHIVED: 'CATALOG_UNIT_ARCHIVED',

  CATEGORY_NOT_FOUND: 'CATALOG_CATEGORY_NOT_FOUND',
  /** Another category under the same parent has this name. */
  CATEGORY_NAME_TAKEN: 'CATALOG_CATEGORY_NAME_TAKEN',
  /** The parent asked for is not there, or is archived. */
  CATEGORY_PARENT_INVALID: 'CATALOG_CATEGORY_PARENT_INVALID',
  /** A category cannot sit under itself or one of its own sub-categories. */
  CATEGORY_CYCLE: 'CATALOG_CATEGORY_CYCLE',
  /** It still has sub-categories that are not archived. */
  CATEGORY_HAS_CHILDREN: 'CATALOG_CATEGORY_HAS_CHILDREN',
  /** Items use the category, or did: it is archived, not deleted. */
  CATEGORY_IN_USE: 'CATALOG_CATEGORY_IN_USE',
  /** An archived category is not edited. Restore it first. */
  CATEGORY_ARCHIVED: 'CATALOG_CATEGORY_ARCHIVED',

  BRAND_NOT_FOUND: 'CATALOG_BRAND_NOT_FOUND',
  /** Another brand of the business has this name. */
  BRAND_NAME_TAKEN: 'CATALOG_BRAND_NAME_TAKEN',
  /** Items use the brand or one of its models: it is archived, not deleted. */
  BRAND_IN_USE: 'CATALOG_BRAND_IN_USE',
  /** An archived brand is not edited, and takes no new model. Restore it first. */
  BRAND_ARCHIVED: 'CATALOG_BRAND_ARCHIVED',

  MODEL_NOT_FOUND: 'CATALOG_MODEL_NOT_FOUND',
  /** Another model of the same brand has this name. */
  MODEL_NAME_TAKEN: 'CATALOG_MODEL_NAME_TAKEN',
  /** Items use the model: it is archived, not deleted. */
  MODEL_IN_USE: 'CATALOG_MODEL_IN_USE',
  /** An archived model is not edited. Restore it first. */
  MODEL_ARCHIVED: 'CATALOG_MODEL_ARCHIVED',

  ATTRIBUTE_NOT_FOUND: 'CATALOG_ATTRIBUTE_NOT_FOUND',
  /** Another attribute of the business has this name. */
  ATTRIBUTE_NAME_TAKEN: 'CATALOG_ATTRIBUTE_NAME_TAKEN',
  /** Variants use the attribute, or a category is linked to it. Details say which. */
  ATTRIBUTE_IN_USE: 'CATALOG_ATTRIBUTE_IN_USE',
  /** An archived attribute is not edited, and takes no new value. Restore it first. */
  ATTRIBUTE_ARCHIVED: 'CATALOG_ATTRIBUTE_ARCHIVED',

  VALUE_NOT_FOUND: 'CATALOG_VALUE_NOT_FOUND',
  /** The attribute already has this value. */
  VALUE_TAKEN: 'CATALOG_VALUE_TAKEN',
  /** Variants use the value: it is archived, not deleted. */
  VALUE_IN_USE: 'CATALOG_VALUE_IN_USE',
  /** An archived value is not edited. Restore it first. */
  VALUE_ARCHIVED: 'CATALOG_VALUE_ARCHIVED',

  ITEM_NOT_FOUND: 'CATALOG_ITEM_NOT_FOUND',
  /** Another item of the business has this code. */
  SKU_TAKEN: 'CATALOG_SKU_TAKEN',
  /** Another item or packaging of the business has this barcode. */
  BARCODE_TAKEN: 'CATALOG_BARCODE_TAKEN',
  /** What an item is, its serial kind and its code do not change. Details name the field. */
  ITEM_FIXED: 'CATALOG_ITEM_FIXED',
  /** The item is in use: its unit and stock keeping stay, and it is not deleted. */
  ITEM_IN_USE: 'CATALOG_ITEM_IN_USE',
  /** An archived item is not edited. Restore it first. */
  ITEM_ARCHIVED: 'CATALOG_ITEM_ARCHIVED',
  /** A unit, category, brand or model the item names cannot be used. Details say which and why. */
  ITEM_REFERENCE_INVALID: 'CATALOG_ITEM_REFERENCE_INVALID',
  /** No new code could be made that is not already taken. */
  SKU_NOT_GENERATED: 'CATALOG_SKU_NOT_GENERATED',

  VARIANT_NOT_FOUND: 'CATALOG_VARIANT_NOT_FOUND',
  /** Only goods have variants: a service or a kit does not. */
  VARIANTS_NOT_ALLOWED: 'CATALOG_VARIANTS_NOT_ALLOWED',
  /** The item already has a variant with these values or this name. Details say which. */
  VARIANT_TAKEN: 'CATALOG_VARIANT_TAKEN',
  /** The variant is in use: it is archived, not deleted. */
  VARIANT_IN_USE: 'CATALOG_VARIANT_IN_USE',
  /** An archived variant is not edited. Restore it first. */
  VARIANT_ARCHIVED: 'CATALOG_VARIANT_ARCHIVED',
  /** A part of a kit cannot be used. Details say which and why. */
  KIT_PART_INVALID: 'CATALOG_KIT_PART_INVALID',
} as const;

export type CatalogErrorCode =
  (typeof CATALOG_ERRORS)[keyof typeof CATALOG_ERRORS];
