import type { ProductKey } from '@hk/contracts/product-manifest';
import { DomainError, err, type Result } from '@hk/platform/universal';

/**
 * What a business pays (ADR 0046). ⚑ Money path.
 *
 * THIS FILE IS THE CONTRACT ONLY. Every function answers
 * BILLING_NOT_IMPLEMENTED until the implementation PR, which makes the
 * tests in pricing.failure.spec.ts and pricing.property.spec.ts pass
 * without changing them.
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
  NOT_IMPLEMENTED: 'BILLING_NOT_IMPLEMENTED',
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

const notImplemented = <T>(): Result<T> =>
  err(
    new DomainError(BILLING_ERRORS.NOT_IMPLEMENTED, 'Not built yet.', {
      kind: 'invariant',
    }),
  );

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
export const parsePriceBook: (input: unknown) => Result<PriceBook> = () =>
  notImplemented();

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
export const priceQuote: (
  book: PriceBook,
  selection: Selection,
  usage: UsageCounts,
) => Result<Quote> = () => notImplemented();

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
export const prorate: (input: {
  amount: string;
  currency: string;
  daysLeft: number;
  daysInPeriod: number;
}) => Result<string> = () => notImplemented();
