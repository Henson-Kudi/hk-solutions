import {
  TAX_STANDING_ERRORS,
  type CountryProducts,
  type PriceBook,
  type TaxStanding,
  type UsageCounts,
} from '@hk/core/billing/domain';
import { Decimal, DomainError } from '@hk/platform/universal';
import { BILLING_APP_ERRORS } from './billing';
import type {
  BillingAudit,
  BillingAuditEvent,
  BillingClock,
  BillingPolicyReader,
  BillingUnitOfWork,
  BusinessProfile,
  BusinessProfiles,
  BusinessScope,
  ChargeRepository,
  CreditEntry,
  CreditLedger,
  PaymentLog,
  PaymentRecord,
  PriceBookStore,
  RenewalNote,
  RenewalNotes,
  StoredCharge,
  StoredSubscription,
  SubscriptionClaims,
  SubscriptionRepository,
  TaxStandingStore,
  TrialStarter,
  UsageReader,
} from './ports';

/**
 * Billing in memory, FOR TESTS: it passes the conformance suites like
 * every other storage.
 */

const keyOf = (scope: BusinessScope): string =>
  `${scope.tenantId}/${scope.businessId}`;

/** Everything billing keeps for one business. */
interface Book {
  subscription: StoredSubscription | null;
  charges: StoredCharge[];
  credit: CreditEntry[];
  payments: PaymentRecord[];
}

export interface InMemoryBillingStore {
  priceBooks: PriceBookStore;
  subscriptions: SubscriptionRepository;
  charges: ChargeRepository;
  credit: CreditLedger;
  payments: PaymentLog;
  unitOfWork: BillingUnitOfWork;
  /** Global, like on PostgreSQL: written in a business's unit of work, and undone with it. */
  renewals: RenewalNotes;
  /** HK's own, in no business: written in a system unit of work, read in either. */
  taxStandings: TaxStandingStore;
}

export const createInMemoryBillingStore = (): InMemoryBillingStore => {
  let books: PriceBook[] = [];
  let standings: TaxStanding[] = [];
  let held: Record<string, Book> = {};
  let notes: Record<string, RenewalNote> = {};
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
  const taken = (what: string): DomainError =>
    conflict('BILLING_FIELD_INVALID', `The ${what} exists.`);
  const system = (what: string): void => {
    if (!inSystem) throw outside(what);
  };
  const here = (what: string): Book => {
    if (!place) throw outside(what);
    return (held[keyOf(place)] ??= {
      subscription: null,
      charges: [],
      credit: [],
      payments: [],
    });
  };

  const taxStandings: TaxStandingStore = {
    insertStanding: async (standing) => {
      system('insertStanding');
      if (
        standings.some(
          (other) =>
            other.country === standing.country &&
            new Date(other.from).getTime() ===
              new Date(standing.from).getTime(),
        )
      ) {
        throw conflict(
          TAX_STANDING_ERRORS.EXISTS,
          'The country has a standing from that instant.',
        );
      }
      standings.push(copy(standing));
    },
    standingsOf: async (country) => {
      if (!inSystem && !place) throw outside('standingsOf');
      return copy(
        standings
          .filter((standing) => standing.country === country)
          .sort(
            (a, b) => new Date(a.from).getTime() - new Date(b.from).getTime(),
          ),
      );
    },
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
    getSubscription: async () => copy(here('getSubscription').subscription),
    insertSubscription: async (stored) => {
      const book = here('insertSubscription');
      if (book.subscription) {
        throw conflict(
          BILLING_APP_ERRORS.SUBSCRIPTION_EXISTS,
          'The business already has a subscription.',
        );
      }
      book.subscription = copy(stored);
    },
    saveSubscription: async (stored) => {
      const book = here('saveSubscription');
      if (book.subscription?.version !== stored.version) {
        throw conflict(
          BILLING_APP_ERRORS.CHANGED_MEANWHILE,
          'Someone else changed it first.',
        );
      }
      book.subscription = { ...copy(stored), version: stored.version + 1 };
      return copy(book.subscription);
    },
  };

  const charges: ChargeRepository = {
    insertCharge: async (stored) => {
      const book = here('insertCharge');
      if (book.charges.some((other) => other.charge.id === stored.charge.id)) {
        throw taken('charge');
      }
      book.charges.push(copy(stored));
    },
    findCharge: async (chargeId) =>
      copy(
        here('findCharge').charges.find(
          (each) => each.charge.id === chargeId,
        ) ?? null,
      ),
    findOpenCharge: async () =>
      copy(
        here('findOpenCharge').charges.find(
          (each) =>
            each.charge.status === 'OPEN' && each.charge.kind !== 'addition',
        ) ?? null,
      ),
    findOpenAddition: async () =>
      copy(
        here('findOpenAddition').charges.find(
          (each) =>
            each.charge.status === 'OPEN' && each.charge.kind === 'addition',
        ) ?? null,
      ),
    saveCharge: async (charge, was) => {
      const stored = here('saveCharge').charges.find(
        (each) => each.charge.id === charge.id,
      );
      if (stored && stored.charge.status !== was) {
        throw conflict(
          BILLING_APP_ERRORS.CHANGED_MEANWHILE,
          'Someone else changed it first.',
        );
      }
      if (stored) {
        // Only how it stands: its amounts and terms never change.
        stored.charge.status = charge.status;
        stored.charge.paidAt = charge.paidAt;
      }
    },
    listCharges: async () =>
      copy(
        [...here('listCharges').charges].sort((a, b) =>
          a.charge.issuedAt === b.charge.issuedAt
            ? a.charge.id < b.charge.id
              ? 1
              : -1
            : a.charge.issuedAt < b.charge.issuedAt
              ? 1
              : -1,
        ),
      ),
  };

  const balanceOf = (
    entries: readonly CreditEntry[],
    currency: string,
  ): Decimal =>
    Decimal.sum(
      entries
        .filter((entry) => entry.currency === currency)
        .map((entry) => entry.amount),
    );

  const credit: CreditLedger = {
    balance: async (currency) =>
      balanceOf(here('balance').credit, currency).toString(),
    addEntry: async (entry) => {
      const book = here('addEntry');
      if (book.credit.some((other) => other.id === entry.id)) {
        throw taken('credit line');
      }
      if (
        balanceOf(book.credit, entry.currency).plus(entry.amount).isNegative()
      ) {
        throw conflict('BILLING_FIELD_INVALID', 'Credit cannot go below zero.');
      }
      book.credit.push(copy(entry));
    },
    listEntries: async () => copy(here('listEntries').credit),
  };

  const payments: PaymentLog = {
    findPayment: async (paymentId) =>
      copy(
        here('findPayment').payments.find(
          (record) => record.paymentId === paymentId,
        ) ?? null,
      ),
    insertPayment: async (record) => {
      const book = here('insertPayment');
      if (book.payments.some((other) => other.paymentId === record.paymentId)) {
        throw taken('payment');
      }
      book.payments.push(copy(record));
    },
  };

  /** The business whose work is running, when it is `scope`. */
  const mine = (scope: BusinessScope, what: string): string => {
    if (!place) throw outside(what);
    if (keyOf(place) !== keyOf(scope)) {
      throw new DomainError(
        BILLING_APP_ERRORS.SCOPE_MISMATCH,
        'The note is not about the business this work is running for.',
        { kind: 'invariant' },
      );
    }
    return keyOf(scope);
  };
  const timeOf = (instant: string): number => new Date(instant).getTime();

  const renewals: RenewalNotes = {
    noteDue: async (scope, dueAt) => {
      const key = mine(scope, 'noteDue');
      const note = notes[key];
      notes[key] = note
        ? {
            ...note,
            dueAt: timeOf(dueAt) < timeOf(note.dueAt) ? dueAt : note.dueAt,
            revision: note.revision + 1,
          }
        : { ...scope, dueAt, revision: 1 };
    },
    claimDue: async (now, limit, leaseUntil) => {
      const due = Object.entries(notes)
        .filter(([, note]) => timeOf(note.dueAt) <= timeOf(now))
        .sort(([keyA, a], [keyB, b]) =>
          timeOf(a.dueAt) === timeOf(b.dueAt)
            ? keyA < keyB
              ? -1
              : 1
            : timeOf(a.dueAt) - timeOf(b.dueAt),
        )
        .slice(0, limit);
      return due.map(([key, note]) => {
        const taken = {
          ...note,
          dueAt: leaseUntil,
          revision: note.revision + 1,
        };
        notes[key] = taken;
        return copy(taken);
      });
    },
    reschedule: async (taken, nextDueAt) => {
      const key = mine(
        { tenantId: taken.tenantId, businessId: taken.businessId },
        'reschedule',
      );
      const note = notes[key];
      if (!note || note.revision !== taken.revision) return false;
      if (nextDueAt === null) {
        delete notes[key];
      } else {
        notes[key] = { ...note, dueAt: nextDueAt, revision: note.revision + 1 };
      }
      return true;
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
      const notesBefore = copy(notes);
      place = scope;
      try {
        return await action();
      } catch (error) {
        held = before;
        notes = notesBefore;
        throw error;
      } finally {
        place = null;
      }
    },
    system: async (action) => {
      if (place || inSystem) throw nested();
      const before = copy(books);
      const standingsBefore = copy(standings);
      inSystem = true;
      try {
        return await action();
      } catch (error) {
        books = before;
        standings = standingsBefore;
        throw error;
      } finally {
        inSystem = false;
      }
    },
  };

  return {
    priceBooks,
    subscriptions,
    charges,
    credit,
    payments,
    unitOfWork,
    renewals,
    taxStandings,
  };
};

/** Businesses and their countries FOR TESTS. */
export const createFixedBusinessProfiles = (
  businesses: Readonly<Record<string, BusinessProfile>>,
  currencies: Readonly<Record<string, readonly string[]>>,
  /** What each country's pack offers (ADR 0144): none when left out. */
  products: Readonly<Record<string, CountryProducts>> = {},
): BusinessProfiles => ({
  profileOf: async (scope) => businesses[keyOf(scope)] ?? null,
  currenciesOf: async (country) => currencies[country] ?? [],
  productsOf: async (country) => products[country] ?? {},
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
          { kind: 'invariant' },
        );
      }
      asked.push({ product, days, included: { ...included } });
      if (options.tried?.includes(product)) {
        return { started: false, endsAt: null };
      }
      return {
        started: true,
        endsAt: new Date(
          new Date(clock.now()).getTime() + days * 86_400_000,
        ).toISOString(),
      };
    },
  };
};

/**
 * Entitlement claims FOR TESTS: it records what a paid subscription was
 * given, and throws the next time when told to.
 */
export const createRecordingClaims = (): SubscriptionClaims & {
  written: Parameters<SubscriptionClaims['setSubscription']>[0][];
  failNext(): void;
} => {
  const written: Parameters<SubscriptionClaims['setSubscription']>[0][] = [];
  let failing = false;
  return {
    written,
    failNext: () => {
      failing = true;
    },
    setSubscription: async (input) => {
      if (failing) {
        failing = false;
        throw new DomainError(
          'TEST_CLAIMS_FAILED',
          'The claims could not be written.',
          { kind: 'invariant' },
        );
      }
      written.push(JSON.parse(JSON.stringify(input)) as typeof input);
    },
  };
};

/** HK's settings FOR TESTS. */
export const createFixedBillingPolicy = (
  policy = {
    graceDays: 7,
    priceMoveNoticeDays: 30,
    renewalLeadDays: 7,
    chargeValidDays: 7,
    expiryMarginHours: 48,
  },
): BillingPolicyReader => ({ policy: async () => policy });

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
