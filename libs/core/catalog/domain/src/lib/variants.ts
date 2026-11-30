import { DomainError, err, ok, type Result } from '@hk/platform/universal';
import type { Attribute, AttributeValue } from './attributes';
import { parseBarcode } from './codes';
import { CATALOG_ERRORS } from './errors';
import {
  fieldInvalid,
  nameKeyOf,
  parseName,
  type CatalogStatus,
} from './fields';
import { parseAmount, type Item, type ItemRules } from './items';

/**
 * Variants (ADR 0039): the versions of one item a person picks between,
 * Black 128 GB and Blue 256 GB. Each is made of one value per attribute,
 * or is named freely ("Édition limitée"), and is stocked, scanned and sold
 * on its own.
 *
 * A variant's code is its item's code and a number, "TEL-K3J9QX/2", fixed
 * for good (decided by Henson). An item's code never holds "/", so a
 * variant's never clashes with an item's.
 *
 * Only goods have variants: a service or a kit does not.
 */

export const VARIANT_RULES = {
  nameMaxLength: 200,
  /** The most variants one item may have, and one request may make. */
  maxVariants: 200,
} as const;

/** One value of one attribute, on a variant. */
export interface VariantValue {
  attributeId: string;
  valueId: string;
}

export interface Variant {
  id: string;
  itemId: string;
  /** Its item's code, "/" and its number: "TEL-K3J9QX/2". */
  code: string;
  /** "Black 128 GB", or a name of its own. */
  name: string;
  /** One value per attribute, in the order of the attributes; empty for a variant named freely. */
  values: VariantValue[];
  barcode: string | null;
  /** Its own price, or null for the item's. */
  price: string | null;
  cost: string | null;
  status: CatalogStatus;
  version: number;
}

const invalid = (field: string, reason: string): Result<never> =>
  err(fieldInvalid(field, reason));

/** The code of an item's variant number `n`. */
export const variantCode = (itemSku: string, n: number): string =>
  `${itemSku}/${n}`;

/** The number a new variant of the item takes: one more than the highest so far. */
export const nextVariantNumber = (
  variants: readonly Pick<Variant, 'code'>[],
): number =>
  variants.reduce((highest, variant) => {
    const n = Number(variant.code.slice(variant.code.lastIndexOf('/') + 1));
    return Number.isInteger(n) && n > highest ? n : highest;
  }, 0) + 1;

/** The key two variants with the same values share, whatever the order. */
export const combinationOf = (values: readonly VariantValue[]): string =>
  values
    .map((value) => value.valueId)
    .sort()
    .join('+');

/** Only goods have variants. */
export const judgeVariantsAllowed = (item: Item): Result<true> =>
  item.kind === 'goods'
    ? ok(true)
    : err(
        new DomainError(
          CATALOG_ERRORS.VARIANTS_NOT_ALLOWED,
          'Only goods have variants: a service or a kit does not.',
          { kind: 'validation', details: { kind: item.kind } },
        ),
      );

/** What a person picks to make variants: some values of some attributes. */
export interface VariantSelection {
  attributeId: string;
  valueIds: string[];
}

/** A change to one combination before it is made: left out, renamed, priced. */
export interface VariantOverride {
  valueIds: string[];
  exclude?: boolean;
  name?: string;
  price?: string;
  cost?: string;
}

export interface PlannedVariant {
  name: string;
  values: VariantValue[];
  price: string | null;
  cost: string | null;
  /** Left out by an override: shown in a preview, never made. */
  excluded: boolean;
  /** An existing variant of the item has these values already: not made again. */
  exists: boolean;
}

const notFound = (code: string, message: string): Result<never> =>
  err(new DomainError(code, message, { kind: 'not-found' }));

/**
 * Every combination of the values picked, one value per attribute: the
 * attributes in their order, each attribute's values in theirs. Each is
 * named by its values in that order, "Black 128 GB". Overrides are matched
 * by their values in any order.
 */
export const planVariants = (
  input: { selections: unknown; overrides?: unknown },
  catalog: {
    attributes: readonly Attribute[];
    values: readonly AttributeValue[];
    existing: readonly Variant[];
    rules: ItemRules;
  },
): Result<PlannedVariant[]> => {
  if (!Array.isArray(input.selections)) return invalid('selections', 'invalid');
  const chosen: { attribute: Attribute; values: AttributeValue[] }[] = [];
  for (const raw of input.selections as Record<string, unknown>[]) {
    if (
      typeof raw !== 'object' ||
      raw === null ||
      !Array.isArray(raw['valueIds'])
    ) {
      return invalid('selections', 'invalid');
    }
    const ids = raw['valueIds'] as unknown[];
    // Only an attribute with values picked makes variants.
    if (ids.length === 0) continue;
    const attribute = catalog.attributes.find(
      (each) => each.id === raw['attributeId'],
    );
    if (!attribute || attribute.status !== 'ACTIVE') {
      return notFound(
        CATALOG_ERRORS.ATTRIBUTE_NOT_FOUND,
        'The attribute was not found.',
      );
    }
    if (chosen.some((each) => each.attribute.id === attribute.id)) {
      return invalid('selections', 'repeated');
    }
    const values: AttributeValue[] = [];
    for (const id of new Set(ids)) {
      const value = catalog.values.find((each) => each.id === id);
      if (
        !value ||
        value.attributeId !== attribute.id ||
        value.status !== 'ACTIVE'
      ) {
        return notFound(
          CATALOG_ERRORS.VALUE_NOT_FOUND,
          'The value was not found.',
        );
      }
      values.push(value);
    }
    chosen.push({
      attribute,
      values: values.sort(
        (a, b) => a.position - b.position || (a.id < b.id ? -1 : 1),
      ),
    });
  }
  chosen.sort((a, b) => a.attribute.position - b.attribute.position);
  if (chosen.length === 0) return ok([]);

  let combinations: AttributeValue[][] = [[]];
  for (const { values } of chosen) {
    combinations = combinations.flatMap((prefix) =>
      values.map((value) => [...prefix, value]),
    );
  }
  if (combinations.length > VARIANT_RULES.maxVariants)
    return invalid('selections', 'too_many');

  const overrides = new Map<string, VariantOverride>();
  if (input.overrides !== undefined) {
    if (!Array.isArray(input.overrides)) return invalid('overrides', 'invalid');
    for (const raw of input.overrides as VariantOverride[]) {
      if (
        typeof raw !== 'object' ||
        raw === null ||
        !Array.isArray(raw.valueIds)
      ) {
        return invalid('overrides', 'invalid');
      }
      overrides.set([...raw.valueIds].sort().join('+'), raw);
    }
  }
  const existing = new Set(
    catalog.existing.map((variant) => combinationOf(variant.values)),
  );

  const planned: PlannedVariant[] = [];
  for (const combination of combinations) {
    const values = combination.map((value) => ({
      attributeId: value.attributeId,
      valueId: value.id,
    }));
    const key = combinationOf(values);
    const override = overrides.get(key);
    const name = parseName(
      'overrides.name',
      override?.name ?? combination.map((value) => value.value).join(' '),
      VARIANT_RULES.nameMaxLength,
    );
    if (!name.ok) return name;
    const price =
      override?.price === undefined
        ? ok(null)
        : parseAmount(
            'overrides.price',
            override.price,
            catalog.rules.currency,
          );
    if (!price.ok) return price;
    const cost =
      override?.cost === undefined
        ? ok(null)
        : parseAmount('overrides.cost', override.cost, catalog.rules.currency);
    if (!cost.ok) return cost;
    planned.push({
      name: name.value,
      values,
      price: price.value,
      cost: cost.value,
      excluded: override?.exclude === true,
      exists: existing.has(key),
    });
  }
  return ok(planned);
};

/**
 * Whether a variant may be added with these values or this name: one value
 * per attribute, of an active attribute; not the same values as another
 * variant of the item in any order; and a name no other variant of the
 * item has. A variant named freely has no values and never clashes on them.
 */
export const judgeNewVariant = (
  candidate: { name: string; values: readonly VariantValue[] },
  catalog: {
    attributes: readonly Attribute[];
    values: readonly AttributeValue[];
    existing: readonly Variant[];
  },
  selfId: string | null = null,
): Result<true> => {
  const attributes = candidate.values.map((value) => value.attributeId);
  if (new Set(attributes).size !== attributes.length)
    return invalid('values', 'repeated');
  for (const pick of candidate.values) {
    const value = catalog.values.find((each) => each.id === pick.valueId);
    const attribute = catalog.attributes.find(
      (each) => each.id === pick.attributeId,
    );
    if (
      !value ||
      !attribute ||
      value.attributeId !== attribute.id ||
      value.status !== 'ACTIVE' ||
      attribute.status !== 'ACTIVE'
    ) {
      return notFound(
        CATALOG_ERRORS.VALUE_NOT_FOUND,
        'The value was not found.',
      );
    }
  }
  const others = catalog.existing.filter((variant) => variant.id !== selfId);
  if (
    candidate.values.length > 0 &&
    others.some(
      (variant) =>
        combinationOf(variant.values) === combinationOf(candidate.values),
    )
  ) {
    return err(
      new DomainError(
        CATALOG_ERRORS.VARIANT_TAKEN,
        'The item already has a variant with these values.',
        {
          kind: 'conflict',
          details: { reason: 'values' },
        },
      ),
    );
  }
  const key = nameKeyOf(candidate.name);
  if (others.some((variant) => nameKeyOf(variant.name) === key)) {
    return err(
      new DomainError(
        CATALOG_ERRORS.VARIANT_TAKEN,
        'The item already has a variant with this name.',
        {
          kind: 'conflict',
          details: { reason: 'name' },
        },
      ),
    );
  }
  if (others.length + 1 > VARIANT_RULES.maxVariants)
    return invalid('variants', 'too_many');
  return ok(true);
};

/** The name a variant takes: its own, or its values in the order of their attributes. */
export const nameOfValues = (
  values: readonly VariantValue[],
  catalog: {
    attributes: readonly Attribute[];
    values: readonly AttributeValue[];
  },
): string =>
  [...values]
    .sort(
      (a, b) =>
        (catalog.attributes.find((each) => each.id === a.attributeId)
          ?.position ?? 0) -
        (catalog.attributes.find((each) => each.id === b.attributeId)
          ?.position ?? 0),
    )
    .map(
      (pick) =>
        catalog.values.find((each) => each.id === pick.valueId)?.value ?? '',
    )
    .join(' ');

/** The values of a variant as a person picks them: one per attribute, in the attributes' order. */
export const parseVariantValues = (
  value: unknown,
  attributes: readonly Attribute[],
): Result<VariantValue[]> => {
  if (value === undefined || value === null) return ok([]);
  if (!Array.isArray(value)) return invalid('values', 'invalid');
  const picks: VariantValue[] = [];
  for (const raw of value as Record<string, unknown>[]) {
    if (
      typeof raw !== 'object' ||
      raw === null ||
      typeof raw['attributeId'] !== 'string' ||
      typeof raw['valueId'] !== 'string'
    ) {
      return invalid('values', 'invalid');
    }
    picks.push({ attributeId: raw['attributeId'], valueId: raw['valueId'] });
  }
  const position = (pick: VariantValue) =>
    attributes.find((each) => each.id === pick.attributeId)?.position ??
    Number.MAX_SAFE_INTEGER;
  return ok(picks.sort((a, b) => position(a) - position(b)));
};

export interface VariantFields {
  name: string;
  barcode: string | null;
  price: string | null;
  cost: string | null;
}

/** A change to a variant's name, barcode, price or cost: its values and code stay. */
export const parseVariantPatch = (
  input: unknown,
  rules: ItemRules,
): Result<Partial<VariantFields>> => {
  if (typeof input !== 'object' || input === null)
    return invalid('changes', 'invalid');
  const raw = input as Record<string, unknown>;
  for (const field of ['values', 'code', 'itemId'] as const) {
    if (field in raw) {
      return err(
        new DomainError(
          CATALOG_ERRORS.ITEM_FIXED,
          'This cannot change once the variant exists.',
          {
            kind: 'conflict',
            details: { field },
          },
        ),
      );
    }
  }
  const patch: Partial<VariantFields> = {};
  if ('name' in raw) {
    const name = parseName('name', raw['name'], VARIANT_RULES.nameMaxLength);
    if (!name.ok) return name;
    patch.name = name.value;
  }
  if ('barcode' in raw) {
    const barcode = parseBarcode('barcode', raw['barcode']);
    if (!barcode.ok) return barcode;
    patch.barcode = barcode.value;
  }
  for (const field of ['price', 'cost'] as const) {
    if (field in raw) {
      const value = raw[field];
      if (value === null || value === '') {
        patch[field] = null;
      } else {
        const amount = parseAmount(field, value, rules.currency);
        if (!amount.ok) return amount;
        patch[field] = amount.value;
      }
    }
  }
  return ok(patch);
};

/** What a variant sells for: its own price, or its item's. */
export const priceOfVariant = (
  variant: Pick<Variant, 'price'>,
  item: Pick<Item, 'price'>,
): string => variant.price ?? item.price;

/** A variant is deleted only when nothing ever used it; otherwise it is archived. */
export const judgeVariantDelete = (inUse: boolean): Result<true> =>
  inUse
    ? err(
        new DomainError(
          CATALOG_ERRORS.VARIANT_IN_USE,
          'The variant is in use: archive it instead.',
          {
            kind: 'conflict',
          },
        ),
      )
    : ok(true);
