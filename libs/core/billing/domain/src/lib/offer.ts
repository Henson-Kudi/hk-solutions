import {
  PRODUCT_DEPENDENCIES,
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
 * STUB until the code of ADR 0144: it offers nothing.
 */
export const offerOf = (
  book: PriceBook,
  country: CountryProducts,
  dependencies: ProductDependencies = PRODUCT_DEPENDENCIES,
): Offer => {
  void country;
  void dependencies;
  return {
    currency: book.currency,
    base: { monthly: book.base.monthly, included: book.base.included },
    products: [],
    bundles: [],
    meters: book.meters,
    yearlyMonthsCharged: book.yearlyMonthsCharged,
    trialDays: book.trialDays,
  };
};
