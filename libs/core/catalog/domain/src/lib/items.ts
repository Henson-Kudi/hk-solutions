import {
  Decimal,
  DomainError,
  err,
  minorUnitsOf,
  ok,
  parseCurrencyCode,
  type Result,
} from '@hk/platform/universal';
import { parseBarcode, parseSku } from './codes';
import { CATALOG_ERRORS } from './errors';
import {
  fieldInvalid,
  nameKeyOf,
  parseName,
  parseOptionalText,
  type CatalogStatus,
} from './fields';

/**
 * Items (ADR 0038): what a business sells or buys.
 *
 * Goods are counted in their base unit, which may come in packagings: a
 * carton of 48 pieces (decided by Henson; units never convert). Services
 * take no stock. A kit (ADR 0039) is sold as one item and made of others:
 * it takes its parts' stock and holds none. Each item has a selling price,
 * an optional cost, and a tax code from the country pack, never a typed
 * rate.
 *
 * What an item is (goods, service or kit) and whether each unit sold has a
 * serial number are fixed once it is created: stock and sales already
 * counted would change meaning. Its base unit and whether it is stocked
 * may change only while nothing uses it.
 */

export const ITEM_KINDS = ['goods', 'service', 'kit'] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

/** How each unit sold is told apart, for goods that have a serial number. */
export const SERIAL_KINDS = ['IMEI', 'SERIAL_NUMBER', 'BARCODE'] as const;
export type SerialKind = (typeof SERIAL_KINDS)[number];

export const ITEM_RULES = {
  nameMaxLength: 200,
  descriptionMaxLength: 2000,
  maxPackagings: 10,
  packagingNameMaxLength: 50,
  /** The most a price or cost may be: 9,999,999,999 in the currency's units. */
  maxAmount: '9999999999',
  /** The most base units a packaging may hold. */
  maxPackagingQuantity: 1_000_000,
  maxKitParts: 50,
  /** The most of one part a kit may hold, with up to three decimals. */
  maxPartQuantity: '9999999',
  partQuantityDecimals: 3,
} as const;

/**
 * A part of a kit (ADR 0039): another item, and its variant when it has
 * variants, in a quantity of its base unit. Selling the kit takes its
 * parts' stock; the kit holds none.
 */
export interface KitPart {
  itemId: string;
  variantId: string | null;
  /** A decimal: "2", or "0.5" of a part sold by weight. */
  quantity: string;
}

/** A packaging of an item: a carton of 48 pieces, with its own barcode and price if it has them. */
export interface Packaging {
  /** "Carton", "Paquet de 12". Unique within the item. */
  name: string;
  /** How many base units it holds: a whole number, 2 or more. */
  quantity: number;
  barcode: string | null;
  /** Its own price; null means quantity × the item's price. */
  price: string | null;
}

export interface ItemFields {
  name: string;
  description: string | null;
  categoryId: string | null;
  brandId: string | null;
  modelId: string | null;
  /** The base unit: "system:piece", or a unit of the business. */
  unitId: string;
  barcode: string | null;
  /** In the business's currency, as an exact decimal. */
  price: string;
  cost: string | null;
  taxCode: string;
  tracksStock: boolean;
  packagings: Packaging[];
  /** A kit's parts, in order; empty for goods and services. */
  parts: KitPart[];
}

export interface Item extends ItemFields {
  id: string;
  kind: ItemKind;
  sku: string;
  serial: SerialKind | null;
  status: CatalogStatus;
  version: number;
}

/** What the country pack and the business say an item may hold. */
export interface ItemRules {
  /** The business's currency: prices have at most its decimals. */
  currency: string;
  /** The tax codes of the pack. */
  taxCodes: readonly string[];
  /** The code a new item gets when none is chosen. */
  defaultTaxCode: string;
}

const invalid = (field: string, reason: string): Result<never> =>
  err(fieldInvalid(field, reason));

/** An amount: a decimal string, not negative, with no more decimals than the currency has. */
export const parseAmount = (
  field: string,
  value: unknown,
  currency: string,
): Result<string> => {
  if (typeof value !== 'string') return invalid(field, 'invalid');
  const amount = Decimal.parse(value.trim());
  if (!amount.ok) return invalid(field, 'invalid');
  if (amount.value.isNegative()) return invalid(field, 'negative');
  const code = parseCurrencyCode(currency);
  const decimals = code.ok ? minorUnitsOf(code.value) : 2;
  if (amount.value.decimalPlaces() > decimals)
    return invalid(field, 'too_precise');
  if (amount.value.greaterThan(ITEM_RULES.maxAmount))
    return invalid(field, 'too_large');
  return ok(amount.value.toFixed(decimals));
};

const parseOptionalAmount = (
  field: string,
  value: unknown,
  currency: string,
): Result<string | null> =>
  value === undefined || value === null || value === ''
    ? ok(null)
    : parseAmount(field, value, currency);

const parseRef = (field: string, value: unknown): Result<string | null> => {
  if (value === undefined || value === null || value === '') return ok(null);
  return typeof value === 'string' && value.length <= 64
    ? ok(value)
    : invalid(field, 'invalid');
};

const parsePackagings = (
  value: unknown,
  currency: string,
): Result<Packaging[]> => {
  if (value === undefined || value === null) return ok([]);
  if (!Array.isArray(value)) return invalid('packagings', 'invalid');
  if (value.length > ITEM_RULES.maxPackagings)
    return invalid('packagings', 'too_many');
  const packagings: Packaging[] = [];
  for (const raw of value as Record<string, unknown>[]) {
    if (typeof raw !== 'object' || raw === null)
      return invalid('packagings', 'invalid');
    const name = parseName(
      'packagings.name',
      raw['name'],
      ITEM_RULES.packagingNameMaxLength,
    );
    if (!name.ok) return name;
    const quantity = raw['quantity'];
    if (
      typeof quantity !== 'number' ||
      !Number.isInteger(quantity) ||
      quantity < 2 ||
      quantity > ITEM_RULES.maxPackagingQuantity
    ) {
      return invalid('packagings.quantity', 'invalid');
    }
    const barcode = parseBarcode('packagings.barcode', raw['barcode']);
    if (!barcode.ok) return barcode;
    const price = parseOptionalAmount(
      'packagings.price',
      raw['price'],
      currency,
    );
    if (!price.ok) return price;
    packagings.push({
      name: name.value,
      quantity,
      barcode: barcode.value,
      price: price.value,
    });
  }
  const keys = packagings.map((each) => nameKeyOf(each.name));
  if (new Set(keys).size !== keys.length)
    return invalid('packagings.name', 'repeated');
  return ok(packagings);
};

/** Every barcode an item carries, its own and its packagings'. */
export const barcodesOf = (
  item: Pick<ItemFields, 'barcode' | 'packagings'>,
): string[] => [
  ...(item.barcode === null ? [] : [item.barcode]),
  ...item.packagings.flatMap((each) =>
    each.barcode === null ? [] : [each.barcode],
  ),
];

/** A new item: what it is, its fields, its code if the merchant gave one, and its serial kind. */
export interface NewItemInput {
  kind: ItemKind;
  fields: ItemFields;
  /** Null when HK is to make one. */
  sku: string | null;
  serial: SerialKind | null;
}

const parseParts = (value: unknown, kind: ItemKind): Result<KitPart[]> => {
  if (value === undefined || value === null) {
    return kind === 'kit' ? invalid('parts', 'required') : ok([]);
  }
  if (!Array.isArray(value)) return invalid('parts', 'invalid');
  if (kind !== 'kit') {
    return value.length === 0 ? ok([]) : invalid('parts', 'not_a_kit');
  }
  if (value.length === 0) return invalid('parts', 'required');
  if (value.length > ITEM_RULES.maxKitParts)
    return invalid('parts', 'too_many');
  const parts: KitPart[] = [];
  for (const raw of value as Record<string, unknown>[]) {
    if (typeof raw !== 'object' || raw === null)
      return invalid('parts', 'invalid');
    const itemId = parseRef('parts.itemId', raw['itemId']);
    if (!itemId.ok) return itemId;
    if (itemId.value === null) return invalid('parts.itemId', 'required');
    const variantId = parseRef('parts.variantId', raw['variantId']);
    if (!variantId.ok) return variantId;
    const text = raw['quantity'];
    const quantity =
      typeof text === 'string' ? Decimal.parse(text.trim()) : null;
    if (
      !quantity?.ok ||
      !quantity.value.isPositive() ||
      quantity.value.decimalPlaces() > ITEM_RULES.partQuantityDecimals ||
      quantity.value.greaterThan(ITEM_RULES.maxPartQuantity)
    ) {
      return invalid('parts.quantity', 'invalid');
    }
    parts.push({
      itemId: itemId.value,
      variantId: variantId.value,
      quantity: quantity.value.toString(),
    });
  }
  const keys = parts.map((part) => `${part.itemId}/${part.variantId ?? ''}`);
  if (new Set(keys).size !== keys.length) return invalid('parts', 'repeated');
  return ok(parts);
};

const parseFieldsOf = (
  raw: Record<string, unknown>,
  rules: ItemRules,
  kind: ItemKind,
): Result<ItemFields> => {
  const name = parseName('name', raw['name'], ITEM_RULES.nameMaxLength);
  if (!name.ok) return name;
  const description = parseOptionalText(
    'description',
    raw['description'],
    ITEM_RULES.descriptionMaxLength,
  );
  if (!description.ok) return description;
  const refs: Record<string, string | null> = {};
  for (const field of ['categoryId', 'brandId', 'modelId', 'unitId'] as const) {
    const ref = parseRef(field, raw[field]);
    if (!ref.ok) return ref;
    refs[field] = ref.value;
  }
  if (refs['modelId'] !== null && refs['brandId'] === null) {
    return invalid('brandId', 'required');
  }
  const barcode = parseBarcode('barcode', raw['barcode']);
  if (!barcode.ok) return barcode;
  const price = parseAmount('price', raw['price'], rules.currency);
  if (!price.ok) return price;
  const cost = parseOptionalAmount('cost', raw['cost'], rules.currency);
  if (!cost.ok) return cost;
  const taxCode =
    raw['taxCode'] === undefined ? rules.defaultTaxCode : raw['taxCode'];
  if (typeof taxCode !== 'string' || !rules.taxCodes.includes(taxCode)) {
    return invalid('taxCode', 'invalid');
  }
  const tracks = raw['tracksStock'];
  if (tracks !== undefined && typeof tracks !== 'boolean')
    return invalid('tracksStock', 'invalid');
  const packagings = parsePackagings(raw['packagings'], rules.currency);
  if (!packagings.ok) return packagings;
  // A service or a kit is never stocked, and is not packed.
  if (kind !== 'goods' && packagings.value.length > 0)
    return invalid('packagings', kind);
  const parts = parseParts(raw['parts'], kind);
  if (!parts.ok) return parts;
  const fields: ItemFields = {
    name: name.value,
    description: description.value,
    categoryId: refs['categoryId'] ?? null,
    brandId: refs['brandId'] ?? null,
    modelId: refs['modelId'] ?? null,
    unitId:
      refs['unitId'] ??
      (kind === 'service' ? 'system:service' : 'system:piece'),
    barcode: barcode.value,
    price: price.value,
    cost: cost.value,
    taxCode,
    tracksStock: kind === 'goods' ? (tracks ?? true) : false,
    packagings: packagings.value,
    parts: parts.value,
  };
  const codes = barcodesOf(fields);
  if (new Set(codes).size !== codes.length)
    return invalid('barcode', 'repeated');
  return ok(fields);
};

/**
 * A new item. Goods are stocked unless told otherwise, in pieces unless
 * given a unit; a service is never stocked, is counted in services, and
 * has no serial number. A serial number needs stocked goods.
 */
export const parseNewItem = (
  input: unknown,
  rules: ItemRules,
): Result<NewItemInput> => {
  const raw = (input ?? {}) as Record<string, unknown>;
  const kind = raw['kind'] ?? 'goods';
  if (!ITEM_KINDS.includes(kind as ItemKind)) return invalid('kind', 'invalid');
  const fields = parseFieldsOf(raw, rules, kind as ItemKind);
  if (!fields.ok) return fields;
  const sku = parseSku(raw['sku']);
  if (!sku.ok) return sku;
  const serial = raw['serial'] ?? null;
  if (serial !== null && !SERIAL_KINDS.includes(serial as SerialKind)) {
    return invalid('serial', 'invalid');
  }
  if (serial !== null && (kind !== 'goods' || !fields.value.tracksStock)) {
    return invalid('serial', 'needs_stocked_goods');
  }
  return ok({
    kind: kind as ItemKind,
    fields: fields.value,
    sku: sku.value,
    serial: serial as SerialKind | null,
  });
};

const fixed = (field: string): DomainError =>
  new DomainError(
    CATALOG_ERRORS.ITEM_FIXED,
    'This cannot change once the item exists.',
    {
      kind: 'conflict',
      details: { field },
    },
  );

/**
 * A change to an item: the fields it names, the others kept. Its kind, its
 * serial kind and its code never change (a code given to an item that had
 * none is not a change: every item has one). Its unit and whether it is
 * stocked change only while nothing uses it.
 */
export const planItemChange = (
  item: Item,
  changes: unknown,
  rules: ItemRules,
  inUse: boolean,
): Result<{ item: Item; changed: string[] }> => {
  if (item.status === 'ARCHIVED') {
    return err(
      new DomainError(
        CATALOG_ERRORS.ITEM_ARCHIVED,
        'An archived item is not edited. Restore it first.',
        {
          kind: 'conflict',
        },
      ),
    );
  }
  if (typeof changes !== 'object' || changes === null)
    return invalid('changes', 'invalid');
  const raw = changes as Record<string, unknown>;
  for (const field of ['kind', 'serial'] as const) {
    if (field in raw && raw[field] !== item[field]) return err(fixed(field));
  }
  if ('sku' in raw) {
    const sku = parseSku(raw['sku']);
    if (!sku.ok) return sku;
    // The same code in other letters, or a blank, keeps it.
    if (sku.value !== null && sku.value !== item.sku) return err(fixed('sku'));
  }
  const merged = { ...item, ...raw };
  const fields = parseFieldsOf(merged, rules, item.kind);
  if (!fields.ok) return fields;
  const next: Item = { ...item, ...fields.value };
  if (
    inUse &&
    (next.unitId !== item.unitId || next.tracksStock !== item.tracksStock)
  ) {
    return err(
      new DomainError(
        CATALOG_ERRORS.ITEM_IN_USE,
        'The item is in use: its unit and stock keeping stay.',
        {
          kind: 'conflict',
          details: { reason: 'measure_fixed' },
        },
      ),
    );
  }
  // A kit's recipe is fixed once it is sold (decided by Henson): past sales
  // and the stock they took stay explained. A new recipe is a new kit.
  if (inUse && JSON.stringify(next.parts) !== JSON.stringify(item.parts)) {
    return err(
      new DomainError(
        CATALOG_ERRORS.ITEM_IN_USE,
        'The kit has been sold: its parts stay. Make a new kit instead.',
        { kind: 'conflict', details: { reason: 'parts_fixed' } },
      ),
    );
  }
  if (next.serial !== null && !next.tracksStock) {
    return invalid('tracksStock', 'needs_stock_for_serial');
  }
  const changed = (Object.keys(fields.value) as (keyof ItemFields)[]).filter(
    (field) => JSON.stringify(next[field]) !== JSON.stringify(item[field]),
  );
  return ok({ item: next, changed });
};

/** An item is deleted only when nothing ever used it; otherwise it is archived. */
export const judgeItemDelete = (inUse: boolean): Result<true> =>
  inUse
    ? err(
        new DomainError(
          CATALOG_ERRORS.ITEM_IN_USE,
          'The item is in use: archive it instead.',
          {
            kind: 'conflict',
            details: { reason: 'delete' },
          },
        ),
      )
    : ok(true);

/**
 * The margin on a price, in percent with one decimal: what is left of the
 * price once the cost is paid. Null without a price or a cost to compare.
 */
export const marginOf = (price: string, cost: string | null): string | null => {
  if (cost === null) return null;
  const sell = Decimal.from(price);
  const buy = Decimal.from(cost);
  if (!sell.isPositive() || !buy.isPositive()) return null;
  return sell
    .minus(buy)
    .dividedBy(sell)
    .times('100')
    .round(1, 'HALF_UP')
    .toFixed(1);
};
