import {
  PRODUCT_DEPENDENCIES,
  PRODUCT_KEYS,
  optionsOf,
  type ProductDependencies,
  type ProductKey,
} from '@hk/contracts/product-manifest';
import type { Bundle, Included, MeterTier, PriceBook } from './pricing';

/**
 * What a business may choose of HK's products, and at what price (ADR 0144):
 * what the products step of onboarding, the settings and the plan builder
 * list, before a selection is quoted.
 */

/** How far along a product is in a country: its pack says. */
export type OfferedStatus = 'AVAILABLE' | 'BETA';

/** The products a country's pack offers; one it does not list is not. */
export type CountryProducts = Partial<
  Readonly<Record<ProductKey, OfferedStatus>>
>;

export interface OfferedProduct {
  key: ProductKey;
  status: OfferedStatus;
  /** Per month. */
  monthly: string;
  included: Included;
}

export interface Offer {
  currency: string;
  /** The platform fee per business, and what core includes. */
  base: { monthly: string; included: Included };
  /** In catalog order. */
  products: readonly OfferedProduct[];
  /** Only those whose products are all offered. */
  bundles: readonly Bundle[];
  meters: Readonly<Record<string, readonly MeterTier[]>>;
  /** Months charged for a year: 10 for "pay 10, get 12". */
  yearlyMonthsCharged: number;
  /** How long a trial lasts. A product tried before has none. */
  trialDays: number;
}

/**
 * What a book offers in a country.
 *
 * - A product is offered when the book prices it, the country has it
 *   AVAILABLE or BETA, and what it requires can be had among the products
 *   offered: one that cannot, as Point of sale without Inventory, is left
 *   out, and so, in turn, is whatever needed it.
 * - Products come in catalog order (PRODUCT_KEYS), whatever the order of
 *   the book.
 * - A bundle is kept only when every one of its products is offered.
 *
 */
export const offerOf = (
  book: PriceBook,
  country: CountryProducts,
  dependencies: ProductDependencies = PRODUCT_DEPENDENCIES,
): Offer => {
  const statusOf = (key: ProductKey): OfferedStatus | null => {
    const status = country[key];
    return status === 'AVAILABLE' || status === 'BETA' ? status : null;
  };
  const offered = new Set(
    PRODUCT_KEYS.filter(
      (key) => book.products[key] !== undefined && statusOf(key) !== null,
    ),
  );
  // Leave out what cannot have its requirements, until nothing more goes.
  let changed = true;
  while (changed) {
    changed = false;
    for (const key of [...offered]) {
      const met = dependencies[key].every((requirement) =>
        optionsOf(requirement).some((option) => offered.has(option)),
      );
      if (!met) {
        offered.delete(key);
        changed = true;
      }
    }
  }
  const products: OfferedProduct[] = [];
  for (const key of PRODUCT_KEYS) {
    const price = book.products[key];
    const status = statusOf(key);
    if (!offered.has(key) || price === undefined || status === null) continue;
    products.push({
      key,
      status,
      monthly: price.monthly,
      included: price.included,
    });
  }
  return {
    currency: book.currency,
    base: { monthly: book.base.monthly, included: book.base.included },
    products,
    bundles: book.bundles.filter((bundle) =>
      bundle.products.every((key) => offered.has(key)),
    ),
    meters: book.meters,
    yearlyMonthsCharged: book.yearlyMonthsCharged,
    trialDays: book.trialDays,
  };
};
