import type { ProductKey } from '@hk/contracts/product-manifest';
import type {
  BillingCycle,
  PriceBook,
  Quote,
  UsageCounts,
} from '@hk/core/billing/domain';
import { DomainError } from '@hk/platform/universal';
import type {
  Actor,
  BillingAudit,
  BillingClock,
  BillingUnitOfWork,
  BusinessProfiles,
  BusinessScope,
  PriceBookStore,
  StaffActor,
  StoredSubscription,
  SubscriptionRepository,
  TrialStarter,
  UsageReader,
} from './ports';

/**
 * Billing's use cases, part 1 (ADR 0049): HK's price books, quotes, and
 * starting a subscription. ⚑ Money path.
 *
 * THIS FILE IS THE CONTRACT ONLY. Every use case rejects with
 * BILLING_NOT_IMPLEMENTED until the implementation PR, which makes the
 * tests in billing.failure.spec.ts pass without changing them.
 */
export const BILLING_USE_CASES = {
  publishPriceBook: { name: 'core.billing.publish_price_book', offline: false },
  currentPriceBook: { name: 'core.billing.current_price_book', offline: false },
  quoteFor: { name: 'core.billing.quote_for', offline: false },
  quote: { name: 'core.billing.quote', offline: false },
  startSubscription: {
    name: 'core.billing.start_subscription',
    offline: false,
  },
  getSubscription: { name: 'core.billing.get_subscription', offline: false },
} as const;

export const BILLING_APP_ERRORS = {
  NOT_IMPLEMENTED: 'BILLING_NOT_IMPLEMENTED',
  ACCESS_DENIED: 'BILLING_ACCESS_DENIED',
  /** No price book is published for the country. */
  PRICE_BOOK_NOT_FOUND: 'BILLING_PRICE_BOOK_NOT_FOUND',
  PRICE_BOOK_EXISTS: 'BILLING_PRICE_BOOK_EXISTS',
  /** The business already has a subscription. */
  SUBSCRIPTION_EXISTS: 'BILLING_SUBSCRIPTION_EXISTS',
  BUSINESS_NOT_FOUND: 'BILLING_BUSINESS_NOT_FOUND',
  CHANGED_MEANWHILE: 'BILLING_CHANGED_MEANWHILE',
} as const;

/** The permissions of billing (@hk/contracts/permissions). The owner needs none. */
export const BILLING_PERMISSIONS = {
  view: 'billing:view',
  manage: 'billing:manage',
} as const;

/** What HK's staff need, in HK's own admin. */
export const BILLING_STAFF_PERMISSIONS = {
  priceBooks: 'platform:billing.price_books',
} as const;

export interface BillingOptions {
  priceBooks: PriceBookStore;
  subscriptions: SubscriptionRepository;
  profiles: BusinessProfiles;
  usage: UsageReader;
  trials: TrialStarter;
  unitOfWork: BillingUnitOfWork;
  clock: BillingClock;
  /** Makes subscription ids: a UUID v7 generator in production. */
  newId: () => string;
  audit?: BillingAudit;
}

interface InBusiness {
  scope: BusinessScope;
  actor: Actor;
}

/** A subscription as started, and which products got a trial. */
export interface StartedSubscription {
  stored: StoredSubscription;
  /** The products now on trial: those the business had not tried before. */
  trialled: readonly string[];
}

export interface BillingService {
  /**
   * HK publishes a price book. Needs `platform:billing.price_books`.
   *
   * - The book is read by `parsePriceBook`, and refused as it refuses.
   * - Its currency must be one the country's businesses keep their books
   *   in (BILLING_FIELD_INVALID, currency not_the_countrys).
   * - Its version must be the next for its country and tenant: 1 for the
   *   first, then one more each time (BILLING_FIELD_INVALID, version
   *   not_next). A published book is never changed.
   * - Rejects with BILLING_PRICE_BOOK_EXISTS when the id is taken.
   */
  publishPriceBook(input: {
    staff: StaffActor;
    book: unknown;
  }): Promise<PriceBook>;

  /**
   * The book a new subscription starts on: the tenant's negotiated book
   * when it has one, the country's public book otherwise. Rejects with
   * BILLING_PRICE_BOOK_NOT_FOUND when the country has none.
   */
  currentPriceBook(input: {
    country: string;
    tenantId: string | null;
  }): Promise<PriceBook>;

  /**
   * What a selection costs in a country, for anyone: the marketing site's
   * plan builder. Priced from the public book. Refused as `priceQuote`
   * refuses.
   */
  quoteFor(input: {
    country: string;
    products: readonly ProductKey[];
    cycle: BillingCycle;
    usage: UsageCounts;
  }): Promise<Quote>;

  /**
   * What a selection costs this business, with what it uses now. Needs
   * `billing:view`. Priced from the book its subscription is on; from the
   * current book when it has none.
   */
  quote(
    input: InBusiness & {
      products: readonly ProductKey[];
      cycle: BillingCycle;
    },
  ): Promise<Quote>;

  /**
   * A business chooses its products. Needs `billing:manage`.
   *
   * - Rejects with BILLING_SUBSCRIPTION_EXISTS when it has a subscription,
   *   and with BILLING_BUSINESS_NOT_FOUND when there is no such business.
   * - The selection is checked as `priceQuote` checks it (offered,
   *   requirements, cycle) before anything is written.
   * - The subscription starts on the current book, with no paid period,
   *   its products in catalog order, and anchor day 1 until its first
   *   payment gives it one.
   * - When the book has trial days, a trial is started for `core` (with
   *   what the base includes) and for each product, in catalog order. A
   *   product the business has tried before gets none. `trialEndsAt` is
   *   when the trials started here end; null when none started.
   * - Everything is written in one unit of work: a failure leaves no
   *   subscription.
   */
  startSubscription(
    input: InBusiness & {
      products: readonly ProductKey[];
      cycle: BillingCycle;
    },
  ): Promise<StartedSubscription>;

  /** The business's subscription, or null. Needs `billing:view`. */
  getSubscription(input: InBusiness): Promise<StoredSubscription | null>;
}

const notImplemented = (): Promise<never> =>
  Promise.reject(
    new DomainError(BILLING_APP_ERRORS.NOT_IMPLEMENTED, 'Not built yet.', {
      kind: 'invariant',
    }),
  );

export const createBilling: (
  options: BillingOptions,
) => BillingService = () => ({
  publishPriceBook: notImplemented,
  currentPriceBook: notImplemented,
  quoteFor: notImplemented,
  quote: notImplemented,
  startSubscription: notImplemented,
  getSubscription: notImplemented,
});
