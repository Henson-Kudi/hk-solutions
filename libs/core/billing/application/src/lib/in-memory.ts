import type { PriceBook, UsageCounts } from '@hk/core/billing/domain';
import { DomainError } from '@hk/platform/universal';
import { BILLING_APP_ERRORS } from './billing';
import type {
  BillingAudit,
  BillingAuditEvent,
  BillingClock,
  BillingUnitOfWork,
  BusinessProfile,
  BusinessProfiles,
  BusinessScope,
  PriceBookStore,
  StoredSubscription,
  SubscriptionRepository,
  TrialStarter,
  UsageReader,
} from './ports';

/**
 * Billing in memory, FOR TESTS: it passes the conformance suites like
 * every other storage.
 */

const keyOf = (scope: BusinessScope): string =>
  `${scope.tenantId}/${scope.businessId}`;

export interface InMemoryBillingStore {
  priceBooks: PriceBookStore;
  subscriptions: SubscriptionRepository;
  unitOfWork: BillingUnitOfWork;
}

export const createInMemoryBillingStore = (): InMemoryBillingStore => {
  let books: PriceBook[] = [];
  let held: Record<string, StoredSubscription> = {};
  let place: BusinessScope | null = null;
  let inSystem = false;
  const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

  const outside = (what: string): DomainError =>
    new DomainError('TRANSACTION_MISSING', 'Used outside its unit of work.', {
      kind: 'invariant',
      details: { what },
    });
  const conflict = (code: string, message: string): DomainError =>
    new DomainError(code, message, { kind: 'conflict' });
  const system = (what: string): void => {
    if (!inSystem) throw outside(what);
  };
  const tenant = (what: string): string => {
    if (!place) throw outside(what);
    return keyOf(place);
  };

  const priceBooks: PriceBookStore = {
    insertBook: async (book) => {
      system('insertBook');
      if (
        books.some(
          (other) =>
            other.id === book.id ||
            (other.country === book.country &&
              other.tenantId === book.tenantId &&
              other.version === book.version),
        )
      ) {
        throw conflict(
          BILLING_APP_ERRORS.PRICE_BOOK_EXISTS,
          'The price book exists.',
        );
      }
      books.push(copy(book));
    },
    findBook: async (id) => {
      system('findBook');
      return copy(books.find((book) => book.id === id) ?? null);
    },
    latestBook: async (country, tenantId) => {
      system('latestBook');
      const matching = books
        .filter(
          (book) => book.country === country && book.tenantId === tenantId,
        )
        .sort((a, b) => b.version - a.version);
      return copy(matching[0] ?? null);
    },
  };

  const subscriptions: SubscriptionRepository = {
    getSubscription: async () => copy(held[tenant('getSubscription')] ?? null),
    insertSubscription: async (stored) => {
      const key = tenant('insertSubscription');
      if (held[key]) {
        throw conflict(
          BILLING_APP_ERRORS.SUBSCRIPTION_EXISTS,
          'The business already has a subscription.',
        );
      }
      held[key] = copy(stored);
    },
    saveSubscription: async (stored) => {
      const key = tenant('saveSubscription');
      if (held[key]?.version !== stored.version) {
        throw conflict(
          BILLING_APP_ERRORS.CHANGED_MEANWHILE,
          'Someone else changed it first.',
        );
      }
      const saved = { ...copy(stored), version: stored.version + 1 };
      held[key] = saved;
      return copy(saved);
    },
  };

  const nested = (): DomainError =>
    new DomainError(
      'TRANSACTION_KIND_MISMATCH',
      'A unit of work of another kind is already open.',
      { kind: 'invariant' },
    );

  const unitOfWork: BillingUnitOfWork = {
    tenant: async (scope, action) => {
      if (inSystem) throw nested();
      if (place) {
        if (keyOf(place) !== keyOf(scope)) throw nested();
        return action();
      }
      const before = copy(held);
      place = scope;
      try {
        return await action();
      } catch (error) {
        held = before;
        throw error;
      } finally {
        place = null;
      }
    },
    system: async (action) => {
      if (place || inSystem) throw nested();
      const before = copy(books);
      inSystem = true;
      try {
        return await action();
      } catch (error) {
        books = before;
        throw error;
      } finally {
        inSystem = false;
      }
    },
  };

  return { priceBooks, subscriptions, unitOfWork };
};

/** Businesses and their countries FOR TESTS. */
export const createFixedBusinessProfiles = (
  businesses: Readonly<Record<string, BusinessProfile>>,
  currencies: Readonly<Record<string, readonly string[]>>,
): BusinessProfiles => ({
  profileOf: async (scope) => businesses[keyOf(scope)] ?? null,
  currenciesOf: async (country) => currencies[country] ?? [],
});

/** What a business uses FOR TESTS: set it as the test goes. */
export const createFixedUsage = (
  initial: UsageCounts = {},
): UsageReader & { set(counts: UsageCounts): void } => {
  let counts = initial;
  return {
    set: (next) => {
      counts = next;
    },
    counts: async () => counts,
  };
};

/**
 * Trials FOR TESTS: it records each one asked for, answers "already
 * tried" for the products in `tried`, and throws for the one in `failOn`.
 */
export const createFakeTrialStarter = (
  clock: BillingClock,
  options: { tried?: readonly string[]; failOn?: string } = {},
): TrialStarter & {
  asked: { product: string; days: number; included: Record<string, number> }[];
} => {
  const asked: {
    product: string;
    days: number;
    included: Record<string, number>;
  }[] = [];
  return {
    asked,
    startTrial: async ({ product, days, included }) => {
      if (product === options.failOn) {
        throw new DomainError(
          'TEST_TRIAL_FAILED',
          'The trial could not start.',
          {
            kind: 'invariant',
          },
        );
      }
      asked.push({ product, days, included: { ...included } });
      if (options.tried?.includes(product))
        return { started: false, endsAt: null };
      return {
        started: true,
        endsAt: new Date(
          new Date(clock.now()).getTime() + days * 86_400_000,
        ).toISOString(),
      };
    },
  };
};

/** A clock FOR TESTS that moves only when told. */
export const createFixedBillingClock = (
  start = '2026-03-15T09:00:00.000Z',
): BillingClock & { set(now: string): void } => {
  let current = start;
  return {
    now: () => current,
    set: (now) => {
      current = now;
    },
  };
};

export const createRecordingBillingAudit = (): BillingAudit & {
  events: BillingAuditEvent[];
} => {
  const events: BillingAuditEvent[] = [];
  return {
    events,
    record: async (event) => {
      events.push(event);
    },
  };
};
