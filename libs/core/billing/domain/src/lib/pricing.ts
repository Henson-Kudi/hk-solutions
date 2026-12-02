import {
  PRODUCT_KEYS,
  findMissingRequirements,
  isProductKey,
  type ProductKey,
} from '@hk/contracts/product-manifest';
import { isCountryCode } from '@hk/country-packs/kernel';
import {
  Decimal,
  DomainError,
  err,
  minorUnitsOf,
  ok,
  parseCurrencyCode,
  type Result,
} from '@hk/platform/universal';

/**
 * What a business pays (ADR 0046). ⚑ Money path.
 *
 * The rules were fixed, with their tests, before this code: see
 * pricing.failure.spec.ts and pricing.property.spec.ts.
 *
 * A PRICE BOOK is what HK offers in one country and currency: a base fee
 * per business, a monthly price per product, what each includes, and the
 * price of each extra. A QUOTE is what one selection costs, computed by
 * one pure function so that the marketing site, onboarding, settings and
 * HK's admin always show the same number.
 *
 * Every amount is a decimal string in the currency's minor units (XAF has
 * none, AED has two). No JS number ever holds money.
 */

export const BILLING_ERRORS = {
  /** A field of a price book, a selection or a usage is not valid. Details name it. */
  FIELD_INVALID: 'BILLING_FIELD_INVALID',
  /** The selection names a product the price book does not offer. */
  PRODUCT_NOT_OFFERED: 'BILLING_PRODUCT_NOT_OFFERED',
  /** The selection lacks a product another one needs. */
  REQUIREMENT_MISSING: 'BILLING_REQUIREMENT_MISSING',
} as const;

export const BILLING_CYCLES = ['monthly', 'yearly'] as const;
export type BillingCycle = (typeof BILLING_CYCLES)[number];

/** How much of each meter is included: { users: 5 }. */
export type Included = Readonly<Record<string, number>>;

/**
 * The price of extras of one meter, per extra, per month. Tiers are
 * graduated over the EXTRA units: the first `upTo` extras at one price,
 * the next at another. The last tier has `upTo: null`.
 */
export interface MeterTier {
  upTo: number | null;
  unitPrice: string;
}

export interface ProductPrice {
  monthly: string;
  included: Included;
}

/** Products that cost less together: "Retail: sales + inventory + pos". */
export interface Bundle {
  key: string;
  products: readonly ProductKey[];
  /** "10" for ten per cent off the monthly prices of its products. */
  discountPercent: string;
}

export interface PriceBook {
  id: string;
  /** "CM", "AE". */
  country: string;
  /** "XAF", "AED". */
  currency: string;
  /** A subscription stays on the version it started with until HK moves it. */
  version: number;
  /** Null for the public book; a tenant's id for a negotiated one. */
  tenantId: string | null;
  /** The platform fee per business, and what core includes (users, branches). */
  base: ProductPrice;
  products: Partial<Readonly<Record<ProductKey, ProductPrice>>>;
  meters: Readonly<Record<string, readonly MeterTier[]>>;
  bundles: readonly Bundle[];
  /** Months charged for a year: 10 for "pay 10, get 12". */
  yearlyMonthsCharged: number;
  trialDays: number;
}

export interface Selection {
  products: readonly ProductKey[];
  cycle: BillingCycle;
}

/** What is used of each meter now: { users: 7 }. */
export type UsageCounts = Readonly<Record<string, number>>;

export interface QuoteLine {
  kind: 'base' | 'product' | 'extra' | 'bundle';
  /** "base", a product key, a meter, or a bundle's key. */
  key: string;
  /** 1, or the number of extras. */
  quantity: number;
  /** Per month. Negative for a bundle's discount. */
  amount: string;
}

export interface Quote {
  currency: string;
  cycle: BillingCycle;
  /** In order: the base, products in catalog order, bundles, extras by meter name. */
  lines: readonly QuoteLine[];
  /** The sum of the lines: what one month costs. */
  monthly: string;
  /** Months the period covers: 1 or 12. */
  periodMonths: number;
  /** Months charged for it: 1, or the book's yearlyMonthsCharged. */
  monthsCharged: number;
  /** What the period costs: monthly × monthsCharged. */
  total: string;
  /** Everything the selection includes, meter by meter. */
  included: Included;
  /** How many of each meter are past what is included. */
  extras: Readonly<Record<string, number>>;
}

const invalid = <T>(field: string, reason: string): Result<T> =>
  err(
    new DomainError(BILLING_ERRORS.FIELD_INVALID, 'A field is not valid.', {
      kind: 'validation',
      details: { field, reason },
    }),
  );

const refusal = <T>(
  code: string,
  message: string,
  product: string,
): Result<T> =>
  err(
    new DomainError(code, message, {
      kind: 'validation',
      details: { product },
    }),
  );

const AMOUNT = /^\d+(\.\d+)?$/;
const METER = /^[a-z][a-z0-9_]{0,39}$/;
const KEY = /^[a-z][a-z0-9_]{0,39}$/;

/** A non-negative amount in the currency's minor units, or null. */
const amountOf = (value: unknown, minor: number): Decimal | null => {
  if (typeof value !== 'string' || !AMOUNT.test(value)) return null;
  const amount = Decimal.from(value);
  return amount.decimalPlaces() <= minor ? amount : null;
};

const isWhole = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= min &&
  value <= max;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const includedOf = (value: unknown): Included | null => {
  if (!isRecord(value)) return null;
  const included: Record<string, number> = {};
  for (const [meter, quantity] of Object.entries(value)) {
    if (!METER.test(meter) || !isWhole(quantity, 0, 1_000_000)) return null;
    included[meter] = quantity;
  }
  return included;
};

/**
 * A price book as HK's staff wrote it. Refused (BILLING_FIELD_INVALID,
 * details.field and details.reason) when:
 *
 * - an amount is not a decimal string in the currency's minor units, or is
 *   negative;
 * - a meter's tiers do not rise, or the last is not open-ended, or a meter
 *   is included somewhere and has no price;
 * - a bundle names a product the book does not offer, names fewer than two,
 *   repeats one, has a discount not between 0 and 100 exclusive, or takes
 *   off more than its cheapest product costs (so adding the product that
 *   completes a bundle never makes the total lower);
 * - yearlyMonthsCharged is not 1 to 12, or trialDays not 0 to 366;
 * - the country is not one HK serves, or the currency is not a three-letter
 *   code. Whether the currency is the country's own is the country pack's
 *   to say: the use case that stores a book asks it.
 */
export const parsePriceBook = (input: unknown): Result<PriceBook> => {
  if (!isRecord(input)) return invalid('book', 'invalid');
  if (typeof input['id'] !== 'string' || input['id'] === '')
    return invalid('id', 'invalid');
  if (!isCountryCode(input['country'])) return invalid('country', 'invalid');
  const currency =
    typeof input['currency'] === 'string'
      ? parseCurrencyCode(input['currency'])
      : null;
  if (!currency?.ok) return invalid('currency', 'invalid');
  const minor = minorUnitsOf(currency.value);
  if (!isWhole(input['version'], 1, 1_000_000))
    return invalid('version', 'invalid');
  const tenantId = input['tenantId'] ?? null;
  if (tenantId !== null && (typeof tenantId !== 'string' || tenantId === ''))
    return invalid('tenantId', 'invalid');

  const priceOf = (value: unknown, field: string): Result<ProductPrice> => {
    if (!isRecord(value)) return invalid(field, 'amount_invalid');
    const monthly = amountOf(value['monthly'], minor);
    if (!monthly) return invalid(field, 'amount_invalid');
    const included = includedOf(value['included']);
    if (!included) return invalid(field, 'included_invalid');
    return ok({ monthly: monthly.toFixed(minor), included });
  };

  const base = priceOf(input['base'], 'base');
  if (!base.ok) return base;

  if (!isRecord(input['products']))
    return invalid('products', 'product_invalid');
  const products: Partial<Record<ProductKey, ProductPrice>> = {};
  for (const [key, value] of Object.entries(input['products'])) {
    if (!isProductKey(key)) return invalid('products', 'product_invalid');
    const price = priceOf(value, 'products');
    if (!price.ok) return price;
    products[key] = price.value;
  }

  if (!isRecord(input['meters'])) return invalid('meters', 'tiers_invalid');
  const meters: Record<string, MeterTier[]> = {};
  for (const [meter, value] of Object.entries(input['meters'])) {
    if (!METER.test(meter) || !Array.isArray(value) || value.length === 0)
      return invalid('meters', 'tiers_invalid');
    const tiers: MeterTier[] = [];
    let previous = 0;
    for (const [index, raw] of value.entries()) {
      if (!isRecord(raw)) return invalid('meters', 'tiers_invalid');
      const last = index === value.length - 1;
      const upTo = raw['upTo'];
      if (last ? upTo !== null : !isWhole(upTo, previous + 1, 1_000_000))
        return invalid('meters', 'tiers_invalid');
      const unitPrice = amountOf(raw['unitPrice'], minor);
      if (!unitPrice) return invalid('meters', 'amount_invalid');
      tiers.push({
        upTo: last ? null : (upTo as number),
        unitPrice: unitPrice.toFixed(minor),
      });
      if (!last) previous = upTo as number;
    }
    meters[meter] = tiers;
  }
  for (const price of [base.value, ...Object.values(products)]) {
    for (const meter of Object.keys(price?.included ?? {})) {
      if (!(meter in meters)) return invalid('meters', 'price_missing');
    }
  }

  if (!Array.isArray(input['bundles'])) return invalid('bundles', 'invalid');
  const bundles: Bundle[] = [];
  for (const raw of input['bundles']) {
    if (
      !isRecord(raw) ||
      typeof raw['key'] !== 'string' ||
      !KEY.test(raw['key'])
    )
      return invalid('bundles', 'invalid');
    if (bundles.some((other) => other.key === raw['key']))
      return invalid('bundles', 'repeated');
    const named = raw['products'];
    if (!Array.isArray(named) || named.length < 2)
      return invalid('bundles', 'too_few');
    if (new Set(named).size !== named.length)
      return invalid('bundles', 'repeated');
    if (
      !named.every(
        (product) => isProductKey(product) && products[product] !== undefined,
      )
    ) {
      return invalid('bundles', 'product_not_offered');
    }
    const percent =
      typeof raw['discountPercent'] === 'string' &&
      AMOUNT.test(raw['discountPercent'])
        ? Decimal.from(raw['discountPercent'])
        : null;
    if (!percent || !percent.isPositive() || !percent.lessThan('100'))
      return invalid('bundles', 'discount_invalid');
    const prices = (named as ProductKey[]).map((product) =>
      Decimal.from(products[product]?.monthly ?? '0'),
    );
    const discount = Decimal.sum(prices)
      .times(percent)
      .dividedBy('100')
      .round(minor, 'HALF_UP');
    if (
      discount.greaterThan(
        Decimal.min(prices[0] ?? Decimal.ZERO, ...prices.slice(1)),
      )
    ) {
      return invalid('bundles', 'discount_too_large');
    }
    bundles.push({
      key: raw['key'],
      products: named as ProductKey[],
      discountPercent: raw['discountPercent'] as string,
    });
  }

  if (!isWhole(input['yearlyMonthsCharged'], 1, 12))
    return invalid('yearlyMonthsCharged', 'invalid');
  if (!isWhole(input['trialDays'], 0, 366))
    return invalid('trialDays', 'invalid');

  return ok({
    id: input['id'],
    country: input['country'],
    currency: currency.value,
    version: input['version'],
    tenantId,
    base: base.value,
    products,
    meters,
    bundles,
    yearlyMonthsCharged: input['yearlyMonthsCharged'],
    trialDays: input['trialDays'],
  });
};

/** A book's currency, already checked when the book was read. */
const currencyOf = (currency: string) => {
  const parsed = parseCurrencyCode(currency);
  if (!parsed.ok) throw parsed.error;
  return parsed.value;
};

/**
 * What a selection costs.
 *
 * - The base fee is always charged.
 * - Each selected product is charged its monthly price. A product not in
 *   the book is refused (BILLING_PRODUCT_NOT_OFFERED); a selection lacking
 *   a requirement is refused (BILLING_REQUIREMENT_MISSING); a product
 *   named twice counts once.
 * - Included quantities add up over the base and the selected products.
 * - Each meter used past what is included is charged per extra, by the
 *   meter's tiers. Usage of a meter the book does not price is ignored.
 *   Usage that is not a whole number from 0 is refused.
 * - Bundles: of those whose products are all selected, taken in the book's
 *   order, each applies unless it shares a product with one already
 *   applied. Its discount is its percentage of its products' monthly
 *   prices, rounded half up to the minor unit.
 * - Yearly: the period is 12 months and `monthsCharged` of them are paid.
 *
 * The answer does not depend on the order products or usage are given in.
 */
export const priceQuote = (
  book: PriceBook,
  selection: Selection,
  usage: UsageCounts,
): Result<Quote> => {
  if (!(BILLING_CYCLES as readonly unknown[]).includes(selection.cycle))
    return invalid('cycle', 'invalid');
  for (const used of Object.values(usage)) {
    if (!isWhole(used, 0, Number.MAX_SAFE_INTEGER))
      return invalid('usage', 'invalid');
  }
  const chosen = new Set(selection.products);
  for (const product of chosen) {
    if (book.products[product] === undefined) {
      return refusal(
        BILLING_ERRORS.PRODUCT_NOT_OFFERED,
        'The price book does not offer this product.',
        product,
      );
    }
  }
  const missing = findMissingRequirements([...chosen])[0];
  if (missing) {
    return refusal(
      BILLING_ERRORS.REQUIREMENT_MISSING,
      'The selection lacks a product another one needs.',
      missing.product,
    );
  }

  const minor = minorUnitsOf(currencyOf(book.currency));
  const text = (amount: Decimal): string => amount.toFixed(minor);
  const ordered = PRODUCT_KEYS.filter((product) => chosen.has(product));
  const priced = ordered.map((product) => ({
    product,
    price: book.products[product] as ProductPrice,
  }));

  const lines: QuoteLine[] = [
    {
      kind: 'base',
      key: 'base',
      quantity: 1,
      amount: text(Decimal.from(book.base.monthly)),
    },
  ];
  for (const { product, price } of priced) {
    lines.push({
      kind: 'product',
      key: product,
      quantity: 1,
      amount: text(Decimal.from(price.monthly)),
    });
  }

  const taken = new Set<ProductKey>();
  for (const bundle of book.bundles) {
    if (!bundle.products.every((product) => chosen.has(product))) continue;
    if (bundle.products.some((product) => taken.has(product))) continue;
    for (const product of bundle.products) taken.add(product);
    const together = Decimal.sum(
      bundle.products.map((product) => book.products[product]?.monthly ?? '0'),
    );
    const discount = together
      .times(bundle.discountPercent)
      .dividedBy('100')
      .round(minor, 'HALF_UP');
    lines.push({
      kind: 'bundle',
      key: bundle.key,
      quantity: 1,
      amount: text(discount.negated()),
    });
  }

  const included: Record<string, number> = {};
  for (const price of [book.base, ...priced.map((each) => each.price)]) {
    for (const [meter, quantity] of Object.entries(price.included)) {
      included[meter] = (included[meter] ?? 0) + quantity;
    }
  }

  const extras: Record<string, number> = {};
  for (const meter of Object.keys(book.meters).sort()) {
    const extra = Math.max(0, (usage[meter] ?? 0) - (included[meter] ?? 0));
    if (extra === 0) continue;
    let remaining = extra;
    let previous = 0;
    let amount = Decimal.ZERO;
    for (const tier of book.meters[meter] ?? []) {
      const units =
        tier.upTo === null
          ? remaining
          : Math.min(remaining, tier.upTo - previous);
      amount = amount.plus(
        Decimal.from(tier.unitPrice).times(Decimal.fromInteger(units)),
      );
      remaining -= units;
      if (tier.upTo !== null) previous = tier.upTo;
      if (remaining === 0) break;
    }
    extras[meter] = extra;
    lines.push({
      kind: 'extra',
      key: meter,
      quantity: extra,
      amount: text(amount),
    });
  }

  const monthly = Decimal.sum(lines.map((line) => line.amount));
  const yearly = selection.cycle === 'yearly';
  const monthsCharged = yearly ? book.yearlyMonthsCharged : 1;
  return ok({
    currency: book.currency,
    cycle: selection.cycle,
    lines,
    monthly: text(monthly),
    periodMonths: yearly ? 12 : 1,
    monthsCharged,
    total: text(monthly.times(Decimal.fromInteger(monthsCharged))),
    included,
    extras,
  });
};

/**
 * The part of an amount owed for the days left of a period: something
 * added mid-period is charged only for what remains (decided by Henson).
 *
 * amount × daysLeft ÷ daysInPeriod, rounded DOWN to the minor unit: a
 * fraction of a franc is never charged. Refused when the amount is not in
 * minor units or is negative, when the days are not whole numbers, or when
 * daysLeft is outside 0 to daysInPeriod, or daysInPeriod is below 1, or
 * when the currency is not a three-letter code.
 */
export const prorate = (input: {
  amount: string;
  currency: string;
  daysLeft: number;
  daysInPeriod: number;
}): Result<string> => {
  const currency =
    typeof input.currency === 'string'
      ? parseCurrencyCode(input.currency)
      : null;
  if (!currency?.ok) return invalid('currency', 'invalid');
  const minor = minorUnitsOf(currency.value);
  const amount = amountOf(input.amount, minor);
  if (!amount) return invalid('amount', 'invalid');
  if (
    !isWhole(input.daysInPeriod, 1, 100_000) ||
    !isWhole(input.daysLeft, 0, input.daysInPeriod)
  ) {
    return invalid('days', 'invalid');
  }
  return ok(
    amount
      .times(Decimal.fromInteger(input.daysLeft))
      .dividedBy(Decimal.fromInteger(input.daysInPeriod))
      .round(minor, 'DOWN')
      .toFixed(minor),
  );
};
