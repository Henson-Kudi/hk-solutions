import { DomainError, err, ok, type Result } from '@hk/platform/universal';
import { CATALOG_ERRORS } from './errors';
import {
  fieldInvalid,
  judgeNameFree,
  parseName,
  type CatalogStatus,
} from './fields';

/**
 * Attributes and their values (ADR 0037): Colour, with Black and Red;
 * Storage, with 128 GB. Variants are made from them (row 3.8, part 3).
 *
 * An attribute's name is unique in the business, and a value within its
 * attribute, compared without case or accents, archived ones included.
 * Their order is the one a person set: a variant is named by its values in
 * the order of their attributes ("Black 128 GB").
 *
 * An attribute may be linked to categories, any of them (items sit in any
 * category, ADR 0036), to offer it first for items there.
 */

export const ATTRIBUTE_DISPLAYS = ['CHIPS', 'SWATCHES', 'DROPDOWN'] as const;
export type AttributeDisplay = (typeof ATTRIBUTE_DISPLAYS)[number];

export const ATTRIBUTE_RULES = {
  nameMaxLength: 100,
  valueMaxLength: 100,
} as const;

export interface Attribute {
  id: string;
  name: string;
  /** How a person picks a value: chips, colour swatches or a list. */
  display: AttributeDisplay;
  /** Its place among the attributes, from 0. */
  position: number;
  status: CatalogStatus;
  version: number;
}

export interface AttributeValue {
  id: string;
  attributeId: string;
  value: string;
  /** "#1A2B3C", for a swatch. */
  colour: string | null;
  /** Its place among the attribute's values, from 0. */
  position: number;
  status: CatalogStatus;
  version: number;
}

/** An attribute offered first for the items of a category. */
export interface AttributeLink {
  categoryId: string;
  attributeId: string;
  /** Whether an item there must choose a value of it. */
  required: boolean;
}

const COLOUR = /^#[0-9A-F]{6}$/;

const parseDisplay = (value: unknown): Result<AttributeDisplay> => {
  if (value === undefined) return ok('CHIPS');
  return typeof value === 'string' &&
    ATTRIBUTE_DISPLAYS.includes(value.toUpperCase() as AttributeDisplay)
    ? ok(value.toUpperCase() as AttributeDisplay)
    : err(fieldInvalid('display', 'invalid'));
};

const parseColour = (value: unknown): Result<string | null> => {
  if (value === undefined || value === null || value === '') return ok(null);
  if (typeof value !== 'string') return err(fieldInvalid('colour', 'invalid'));
  const colour = value.trim().toUpperCase();
  return COLOUR.test(colour)
    ? ok(colour)
    : err(fieldInvalid('colour', 'invalid'));
};

export interface AttributeFields {
  name: string;
  display: AttributeDisplay;
}

export const parseAttributeFields = (
  input: unknown,
): Result<AttributeFields> => {
  const raw = (input ?? {}) as Record<string, unknown>;
  const name = parseName('name', raw['name'], ATTRIBUTE_RULES.nameMaxLength);
  if (!name.ok) return name;
  const display = parseDisplay(raw['display']);
  if (!display.ok) return display;
  return ok({ name: name.value, display: display.value });
};

export const parseAttributePatch = (
  input: unknown,
): Result<Partial<AttributeFields>> => {
  if (typeof input !== 'object' || input === null) {
    return err(fieldInvalid('changes', 'invalid'));
  }
  const raw = input as Record<string, unknown>;
  const patch: Partial<AttributeFields> = {};
  if ('name' in raw) {
    const name = parseName('name', raw['name'], ATTRIBUTE_RULES.nameMaxLength);
    if (!name.ok) return name;
    patch.name = name.value;
  }
  if ('display' in raw) {
    if (raw['display'] === undefined)
      return err(fieldInvalid('display', 'invalid'));
    const display = parseDisplay(raw['display']);
    if (!display.ok) return display;
    patch.display = display.value;
  }
  return ok(patch);
};

export interface ValueFields {
  value: string;
  colour: string | null;
}

export const parseValueFields = (input: unknown): Result<ValueFields> => {
  const raw = (input ?? {}) as Record<string, unknown>;
  const value = parseName(
    'value',
    raw['value'],
    ATTRIBUTE_RULES.valueMaxLength,
  );
  if (!value.ok) return value;
  const colour = parseColour(raw['colour']);
  if (!colour.ok) return colour;
  return ok({ value: value.value, colour: colour.value });
};

export const parseValuePatch = (
  input: unknown,
): Result<Partial<ValueFields>> => {
  if (typeof input !== 'object' || input === null) {
    return err(fieldInvalid('changes', 'invalid'));
  }
  const raw = input as Record<string, unknown>;
  const patch: Partial<ValueFields> = {};
  if ('value' in raw) {
    const value = parseName(
      'value',
      raw['value'],
      ATTRIBUTE_RULES.valueMaxLength,
    );
    if (!value.ok) return value;
    patch.value = value.value;
  }
  if ('colour' in raw) {
    const colour = parseColour(raw['colour']);
    if (!colour.ok) return colour;
    patch.colour = colour.value;
  }
  return ok(patch);
};

export const judgeAttributeName = (
  name: string,
  attributes: readonly Attribute[],
  selfId: string | null,
): Result<true> =>
  judgeNameFree(name, attributes, selfId, {
    code: CATALOG_ERRORS.ATTRIBUTE_NAME_TAKEN,
    message: 'Another attribute has this name.',
  });

export const judgeValue = (
  value: string,
  attributeId: string,
  values: readonly AttributeValue[],
  selfId: string | null,
): Result<true> =>
  judgeNameFree(
    value,
    values
      .filter((each) => each.attributeId === attributeId)
      .map((each) => ({ id: each.id, name: each.value })),
    selfId,
    {
      code: CATALOG_ERRORS.VALUE_TAKEN,
      message: 'The attribute already has this value.',
    },
  );

/** A value is added to, or restored under, an active attribute only. */
export const judgeValueAttribute = (attribute: Attribute): Result<true> =>
  attribute.status === 'ACTIVE'
    ? ok(true)
    : err(
        new DomainError(
          CATALOG_ERRORS.ATTRIBUTE_ARCHIVED,
          'The attribute is archived. Restore it first.',
          { kind: 'conflict' },
        ),
      );

/** The next place at the end of a list. */
export const nextPosition = (
  siblings: readonly { position: number }[],
): number =>
  siblings.reduce((last, each) => Math.max(last, each.position + 1), 0);

/**
 * The order asked for: every one of `ids` exactly once, and nothing else.
 * As many ids as records, each record's among them, leaves no room for a
 * repeat. Gives each id its place, from 0.
 */
export const planOrder = (
  ids: unknown,
  current: readonly { id: string }[],
): Result<Map<string, number>> => {
  if (
    !Array.isArray(ids) ||
    ids.length !== current.length ||
    !current.every((each) => ids.includes(each.id))
  ) {
    return err(fieldInvalid('order', 'invalid'));
  }
  return ok(new Map((ids as string[]).map((id, index) => [id, index])));
};

/**
 * An attribute is deleted, with its values, only when no variant uses it
 * and no category is linked to it; otherwise it is archived. Variants are
 * named first: they are what a person cannot undo.
 */
export const judgeAttributeDelete = (use: {
  variants: boolean;
  categories: boolean;
}): Result<true> => {
  const cause = use.variants
    ? 'variants'
    : use.categories
      ? 'categories'
      : null;
  return cause === null
    ? ok(true)
    : err(
        new DomainError(
          CATALOG_ERRORS.ATTRIBUTE_IN_USE,
          cause === 'variants'
            ? 'Variants use this attribute: archive it instead.'
            : 'Categories are linked to this attribute: unlink them first.',
          { kind: 'conflict', details: { cause } },
        ),
      );
};

export const judgeValueDelete = (inUse: boolean): Result<true> =>
  inUse
    ? err(
        new DomainError(
          CATALOG_ERRORS.VALUE_IN_USE,
          'Variants use this value: archive it instead.',
          { kind: 'conflict' },
        ),
      )
    : ok(true);
