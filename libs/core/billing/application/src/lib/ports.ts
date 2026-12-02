import type {
  PriceBook,
  Subscription,
  UsageCounts,
} from '@hk/core/billing/domain';

/** One business of one account. */
export interface BusinessScope {
  tenantId: string;
  businessId: string;
}

/** Who is acting in a business, as the gateway established it. */
export interface Actor {
  userId: string;
  isOwner: boolean;
  permissions: readonly string[];
}

/** A member of HK's own staff, as the admin gateway established them. */
export interface StaffActor {
  staffId: string;
  permissions: readonly string[];
}

/**
 * Runs work as one unit: `tenant` inside one business, `system` for what
 * belongs to no business (HK's price books).
 */
export interface BillingUnitOfWork {
  tenant<T>(scope: BusinessScope, action: () => Promise<T>): Promise<T>;
  system<T>(action: () => Promise<T>): Promise<T>;
}

/**
 * HK's price books: what it offers, in every version it ever offered. A
 * book is never changed once published: a subscription keeps pointing at
 * the version it is on. Every implementation passes
 * priceBookStoreConformance. Calls run inside BillingUnitOfWork.system.
 */
export interface PriceBookStore {
  /**
   * Rejects with BILLING_PRICE_BOOK_EXISTS when the id is taken, or the
   * country and tenant already have this version.
   */
  insertBook(book: PriceBook): Promise<void>;
  findBook(id: string): Promise<PriceBook | null>;
  /**
   * The highest version for a country: the public books when `tenantId`
   * is null, that tenant's negotiated books otherwise.
   */
  latestBook(
    country: string,
    tenantId: string | null,
  ): Promise<PriceBook | null>;
}

/** A subscription as stored, with what billing keeps beside it. */
export interface StoredSubscription {
  subscription: Subscription;
  /** When its trials end; null when it never had one. */
  trialEndsAt: string | null;
  version: number;
}

/**
 * The subscription of the current business: it has one, or none. Every
 * implementation passes subscriptionRepositoryConformance. Calls run
 * inside BillingUnitOfWork.tenant.
 */
export interface SubscriptionRepository {
  getSubscription(): Promise<StoredSubscription | null>;
  /** Rejects with BILLING_SUBSCRIPTION_EXISTS when the business has one. */
  insertSubscription(stored: StoredSubscription): Promise<void>;
  /** At its next version, or BILLING_CHANGED_MEANWHILE. */
  saveSubscription(stored: StoredSubscription): Promise<StoredSubscription>;
}

/** What billing needs to know of a business. On the server: core/tenancy and its country pack. */
export interface BusinessProfile {
  /** "CM", "AE". */
  country: string;
  /** The business's time zone, "Africa/Douala": its country's when it set none. */
  timeZone: string;
}

export interface BusinessProfiles {
  /** Null when there is no such business. Called inside BillingUnitOfWork.tenant. */
  profileOf(scope: BusinessScope): Promise<BusinessProfile | null>;
  /** The currencies a country's businesses keep their books in: ["XAF"]. Empty for a country HK does not serve. */
  currenciesOf(country: string): Promise<readonly string[]>;
}

/** What a business uses of each meter now. On the server, each product counts its own. */
export interface UsageReader {
  counts(scope: BusinessScope): Promise<UsageCounts>;
}

/**
 * Starting trials: core/entitlements (ADR 0045). A business tries each
 * product once: `started` is false when it already had.
 */
export interface TrialStarter {
  startTrial(input: {
    scope: BusinessScope;
    /** A product key, or "core". */
    product: string;
    days: number;
    included: Readonly<Record<string, number>>;
  }): Promise<{ started: boolean; endsAt: string | null }>;
}

export interface BillingClock {
  /** The server's time now, ISO 8601. */
  now(): string;
}

/** A change to what HK offers or a business pays, for the audit trail. */
export interface BillingAuditEvent {
  /** The business concerned; null for HK's price books. */
  scope: BusinessScope | null;
  /** The person in the business, HK's staff member, or null. */
  actorId: string | null;
  action: 'create' | 'update';
  entityType: string;
  entityId: string;
  details: Record<string, string | number | boolean | null>;
}

export interface BillingAudit {
  record(event: BillingAuditEvent): Promise<void>;
}
