import { PRODUCT_KEYS, type ProductKey } from '@hk/contracts/product-manifest';
import {
  BILLING_ERRORS,
  offerOf,
  parsePriceBook,
  priceQuote,
  type BillingCycle,
  type Offer,
  type PriceBook,
  type Quote,
  type UsageCounts,
} from '@hk/core/billing/domain';
import {
  DomainError,
  type DomainErrorKind,
  type Result,
} from '@hk/platform/universal';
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
  RenewalNotes,
} from './ports';

/**
 * Billing's use cases, part 1 (ADR 0049): HK's price books, quotes, and
 * starting a subscription. ⚑ Money path.
 *
 * The rules were fixed, with their tests, before this code: see
 * billing.failure.spec.ts.
 */
export const BILLING_USE_CASES = {
  publishPriceBook: { name: 'core.billing.publish_price_book', offline: false },
  currentPriceBook: { name: 'core.billing.current_price_book', offline: false },
  quoteFor: { name: 'core.billing.quote_for', offline: false },
  quote: { name: 'core.billing.quote', offline: false },
  offer: { name: 'core.billing.offer', offline: false },
  startSubscription: {
    name: 'core.billing.start_subscription',
    offline: false,
  },
  getSubscription: { name: 'core.billing.get_subscription', offline: false },
} as const;

export const BILLING_APP_ERRORS = {
  ACCESS_DENIED: 'BILLING_ACCESS_DENIED',
  /** No price book is published for the country. */
  PRICE_BOOK_NOT_FOUND: 'BILLING_PRICE_BOOK_NOT_FOUND',
  PRICE_BOOK_EXISTS: 'BILLING_PRICE_BOOK_EXISTS',
  /** The business already has a subscription. */
  SUBSCRIPTION_EXISTS: 'BILLING_SUBSCRIPTION_EXISTS',
  BUSINESS_NOT_FOUND: 'BILLING_BUSINESS_NOT_FOUND',
  CHANGED_MEANWHILE: 'BILLING_CHANGED_MEANWHILE',
  /** A renewal note named a business other than the one the work runs for (ADR 0077). */
  SCOPE_MISMATCH: 'BILLING_SCOPE_MISMATCH',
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
  /**
   * When each business is next looked at by the renewals scheduler
   * (ADR 0077): every use case that changes a business notes it.
   */
  renewals: RenewalNotes;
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
   * What the business may choose, and at what price (ADR 0144). Needs
   * `billing:view`. From the book a quote would be priced from: the one
   * its subscription is on, else the current book of its tenant or its
   * country. Only what its country's pack offers (`offerOf`).
   *
   * - Rejects with BILLING_BUSINESS_NOT_FOUND when there is no such
   *   business, and with BILLING_PRICE_BOOK_NOT_FOUND when no book is
   *   published for its country.
   */
  offer(input: InBusiness): Promise<Offer>;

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

const failure = (
  code: string,
  message: string,
  kind: DomainErrorKind,
  details?: Record<string, string | number | boolean | null>,
): DomainError => new DomainError(code, message, { kind, details });

const valueOf = <T>(result: Result<T>): T => {
  if (!result.ok) throw result.error;
  return result.value;
};

export const createBilling = (options: BillingOptions): BillingService => {
  const {
    priceBooks,
    subscriptions,
    profiles,
    usage,
    trials,
    unitOfWork,
    newId,
    audit,
    renewals,
    clock,
  } = options;

  const denied = (): DomainError =>
    failure(
      BILLING_APP_ERRORS.ACCESS_DENIED,
      'You do not have access to do this.',
      'forbidden',
    );

  const need = (actor: Actor, permission: string): void => {
    if (!actor.isOwner && !actor.permissions.includes(permission))
      throw denied();
  };

  /** The book a tenant starts on: its negotiated one, else the country's public one. */
  const currentBook = (
    country: string,
    tenantId: string | null,
  ): Promise<PriceBook> =>
    unitOfWork.system(async () => {
      const book =
        (tenantId === null
          ? null
          : await priceBooks.latestBook(country, tenantId)) ??
        (await priceBooks.latestBook(country, null));
      if (!book) {
        throw failure(
          BILLING_APP_ERRORS.PRICE_BOOK_NOT_FOUND,
          'No price book is published for this country.',
          'not-found',
        );
      }
      return book;
    });

  const profileOf = async (scope: BusinessScope) => {
    const profile = await unitOfWork.tenant(scope, () =>
      profiles.profileOf(scope),
    );
    if (!profile) {
      throw failure(
        BILLING_APP_ERRORS.BUSINESS_NOT_FOUND,
        'There is no such business.',
        'not-found',
      );
    }
    return profile;
  };

  /** The book a business is quoted on: its subscription's, else the current one. */
  const quotedBook = async (
    scope: BusinessScope,
    country: string,
  ): Promise<PriceBook> => {
    const held = await unitOfWork.tenant(scope, () =>
      subscriptions.getSubscription(),
    );
    const onBook = held
      ? await unitOfWork.system(() =>
          priceBooks.findBook(held.subscription.priceBookId),
        )
      : null;
    return onBook ?? (await currentBook(country, scope.tenantId));
  };

  return {
    publishPriceBook: async ({ staff, book: input }) => {
      if (!staff.permissions.includes(BILLING_STAFF_PERMISSIONS.priceBooks)) {
        throw denied();
      }
      const book = valueOf(parsePriceBook(input));
      const currencies = await profiles.currenciesOf(book.country);
      if (!currencies.includes(book.currency)) {
        throw failure(
          BILLING_ERRORS.FIELD_INVALID,
          'A field is not valid.',
          'validation',
          {
            field: 'currency',
            reason: 'not_the_countrys',
          },
        );
      }
      return unitOfWork.system(async () => {
        const latest = await priceBooks.latestBook(book.country, book.tenantId);
        if (book.version !== (latest?.version ?? 0) + 1) {
          throw failure(
            BILLING_ERRORS.FIELD_INVALID,
            'A field is not valid.',
            'validation',
            {
              field: 'version',
              reason: 'not_next',
            },
          );
        }
        await priceBooks.insertBook(book);
        await audit?.record({
          scope: null,
          actorId: staff.staffId,
          actorType: 'staff',
          action: 'create',
          entityType: 'core.price_book',
          entityId: book.id,
          // Where it applies, never its prices: they are in the book itself.
          details: {
            country: book.country,
            currency: book.currency,
            version: book.version,
            tenantId: book.tenantId,
          },
        });
        return book;
      });
    },

    currentPriceBook: ({ country, tenantId }) => currentBook(country, tenantId),

    quoteFor: async ({ country, products, cycle, usage: counts }) =>
      valueOf(
        priceQuote(
          await currentBook(country, null),
          { products, cycle },
          counts,
        ),
      ),

    quote: async ({ scope, actor, products, cycle }) => {
      need(actor, BILLING_PERMISSIONS.view);
      const profile = await profileOf(scope);
      const book = await quotedBook(scope, profile.country);
      return valueOf(
        priceQuote(book, { products, cycle }, await usage.counts(scope)),
      );
    },

    offer: async ({ scope, actor }) => {
      need(actor, BILLING_PERMISSIONS.view);
      const profile = await profileOf(scope);
      const book = await quotedBook(scope, profile.country);
      return offerOf(book, await profiles.productsOf(profile.country));
    },

    startSubscription: async ({ scope, actor, products, cycle }) => {
      need(actor, BILLING_PERMISSIONS.manage);
      const profile = await profileOf(scope);
      const existing = await unitOfWork.tenant(scope, () =>
        subscriptions.getSubscription(),
      );
      if (existing) {
        throw failure(
          BILLING_APP_ERRORS.SUBSCRIPTION_EXISTS,
          'The business already has a subscription.',
          'conflict',
        );
      }
      const book = await currentBook(profile.country, scope.tenantId);
      // Checked as a quote is, before anything is written.
      valueOf(priceQuote(book, { products, cycle }, {}));
      const chosen = new Set<ProductKey>(products);
      const ordered = PRODUCT_KEYS.filter((product) => chosen.has(product));

      return unitOfWork.tenant(scope, async () => {
        await renewals.noteDue(scope, clock.now());
        const trialled: string[] = [];
        let trialEndsAt: string | null = null;
        if (book.trialDays > 0) {
          const wanted: {
            product: string;
            included: Readonly<Record<string, number>>;
          }[] = [
            { product: 'core', included: book.base.included },
            ...ordered.map((product) => ({
              product,
              included: book.products[product]?.included ?? {},
            })),
          ];
          for (const each of wanted) {
            const trial = await trials.startTrial({
              scope,
              product: each.product,
              days: book.trialDays,
              included: each.included,
            });
            if (trial.started) {
              trialled.push(each.product);
              trialEndsAt = trial.endsAt;
            }
          }
        }
        const stored: StoredSubscription = {
          subscription: {
            id: newId(),
            priceBookId: book.id,
            priceBookVersion: book.version,
            products: ordered,
            cycle,
            anchorDay: 1,
            period: null,
            pending: { removeProducts: [], cycle: null, priceBook: null },
            cancelled: false,
          },
          trialEndsAt,
          version: 1,
        };
        await subscriptions.insertSubscription(stored);
        await audit?.record({
          scope,
          actorId: actor.userId,
          actorType: 'user',
          action: 'create',
          entityType: 'core.subscription',
          entityId: stored.subscription.id,
          details: {
            priceBookId: book.id,
            priceBookVersion: book.version,
            products: ordered.join(','),
            cycle,
          },
        });
        return { stored, trialled };
      });
    },

    getSubscription: async ({ scope, actor }) => {
      need(actor, BILLING_PERMISSIONS.view);
      return unitOfWork.tenant(scope, () => subscriptions.getSubscription());
    },
  };
};
