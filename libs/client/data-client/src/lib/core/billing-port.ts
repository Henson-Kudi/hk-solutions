import {
  CORE_BILLING_ROUTES,
  offerView,
  quoteView,
  type OfferView,
  type QuoteQuery,
  type QuoteView,
} from '@hk/contracts/core-api';
import type { ApiClient, Place } from '../api-client';

/** Products to price, and how often they would be paid for. */
export type Selection = QuoteQuery;

/**
 * What a business may have of HK's products, and what it would pay (ADR
 * 0101, ADR 0144). Both need `billing:view`; the owner needs nothing.
 *
 * Each method rejects with an ApiProblem when refused, and with an
 * ApiUnreachable when no answer came.
 */
export interface BillingPort {
  /**
   * The products it may choose, at what price, and the trial. Refused with
   * BILLING_PRICE_BOOK_NOT_FOUND (404) where HK sells nothing yet.
   */
  offer(place: Place, signal?: AbortSignal): Promise<OfferView>;
  /**
   * What a selection would cost, with what the business uses now. Refused
   * with BILLING_PRODUCT_NOT_OFFERED or BILLING_REQUIREMENT_MISSING (422).
   */
  quote(
    place: Place,
    selection: Selection,
    signal?: AbortSignal,
  ): Promise<QuoteView>;
}

/** The port over the gateway, for the web. */
export function httpBilling(client: ApiClient): BillingPort {
  return {
    offer: (place, signal) =>
      client.call(
        { method: 'GET', path: CORE_BILLING_ROUTES.offer, signal },
        offerView,
        { place },
      ),
    quote: (place, { products, cycle }, signal) =>
      client.call(
        {
          method: 'GET',
          path: CORE_BILLING_ROUTES.quote,
          query: { products: products.join(','), cycle },
          signal,
        },
        quoteView,
        { place },
      ),
  };
}
