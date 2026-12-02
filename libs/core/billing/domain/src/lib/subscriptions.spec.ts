import type { PriceBook } from './pricing';
import { CM_BOOK, CM_BOOK_V2, outcomeOf } from './pricing.fixtures';
import {
  SUBSCRIPTION_ERRORS,
  planPriceMove,
  planRenewal,
  type Subscription,
} from './subscriptions';

/**
 * ⚑ Money path: cases added with the implementation of subscriptions
 * (ADR 0047), after breaking the code on purpose showed one thing the
 * tests written first (subscriptions.failure.spec.ts,
 * subscriptions.property.spec.ts) did not pin down. Those files are
 * unchanged. Every price and id is invented.
 */

const subscription: Subscription = {
  id: 'sub-1',
  priceBookId: 'book-cm-1',
  priceBookVersion: 1,
  products: ['sales', 'inventory'],
  cycle: 'monthly',
  anchorDay: 15,
  period: {
    startsAt: '2026-03-15T08:00:00.000Z',
    endsAt: '2026-04-15T08:00:00.000Z',
  },
  pending: { removeProducts: [], cycle: null, priceBook: null },
  cancelled: false,
};

/** The same country as the Cameroon books, priced in another currency. */
const inEuros: PriceBook = {
  ...CM_BOOK_V2,
  id: 'book-cm-eur',
  currency: 'EUR',
};

describe('a price book of the same country in another currency', () => {
  it('is not one a subscription renews or restarts on', () => {
    const renew = (paidAt: string) =>
      outcomeOf(
        planRenewal({
          subscription,
          trialEndsAt: null,
          paidAt,
          held: CM_BOOK,
          current: inEuros,
          usage: {},
          policy: { graceDays: 7, priceMoveNoticeDays: 30 },
          timeZone: 'UTC',
        }),
      );
    // On time, and after the grace: a subscription never changes currency.
    expect(renew('2026-04-14T09:00:00.000Z')).toBe(
      SUBSCRIPTION_ERRORS.PRICE_BOOK_MISMATCH,
    );
    expect(renew('2026-05-25T12:30:00.000Z')).toBe(
      SUBSCRIPTION_ERRORS.PRICE_BOOK_MISMATCH,
    );
  });

  it('is not one HK can move a subscription to', () => {
    expect(
      outcomeOf(
        planPriceMove({
          subscription,
          held: CM_BOOK,
          to: inEuros,
          from: '2026-05-01T00:00:00.000Z',
          now: '2026-03-20T00:00:00.000Z',
          policy: { graceDays: 7, priceMoveNoticeDays: 30 },
        }),
      ),
    ).toBe(SUBSCRIPTION_ERRORS.PRICE_BOOK_MISMATCH);
  });
});
