import type { ProductKey } from '@hk/contracts/product-manifest';
import type {
  BillingCycle,
  Charge,
  CountryProducts,
  ChargeStatus,
  PriceBook,
  Quote,
  StandardTax,
  Subscription,
  TaxStanding,
  UsageCounts,
} from '@hk/core/billing/domain';
import type { Result } from '@hk/platform/universal';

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

/**
 * HK's tax standings, by country (ADR 0127): HK's own, in no business.
 * Every implementation passes taxStandingStoreConformance.
 *
 * Written in a system unit of work. Read in either kind: a charge for a
 * business reads its country's standing inside that business's unit of
 * work.
 */
export interface TaxStandingStore {
  /**
   * Rejects with BILLING_TAX_STANDING_EXISTS when the country already has a
   * standing from that instant. A standing is never changed: a new one, from
   * a later instant, takes over.
   */
  insertStanding(standing: TaxStanding): Promise<void>;
  /** Every standing of the country, the earliest `from` first. */
  standingsOf(country: string): Promise<TaxStanding[]>;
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
  /**
   * Whether its registration holds its country's tax number (NIU, TRN):
   * under a `by_customer` standing it then accounts for the tax itself
   * (ADR 0128). Absent means no.
   */
  hasTaxNumber?: boolean;
}

/**
 * The standard tax on a net amount, as the business's country pack works
 * it out, with its rate on the day and its rounding (ADR 0128). The pack's
 * refusal (RATE_NOT_IN_EFFECT when no rate covers the day) is the answer.
 */
export interface ChargeTaxRates {
  standardTax(input: {
    country: string;
    currency: string;
    /** In the currency's minor units. */
    net: string;
    /** The tax point: the issue day where the business is, "YYYY-MM-DD". */
    date: string;
  }): Result<StandardTax>;
}

export interface BusinessProfiles {
  /** Null when there is no such business. Called inside BillingUnitOfWork.tenant. */
  profileOf(scope: BusinessScope): Promise<BusinessProfile | null>;
  /** The currencies a country's businesses keep their books in: ["XAF"]. Empty for a country HK does not serve. */
  currenciesOf(country: string): Promise<readonly string[]>;
  /**
   * The products a country's pack offers, AVAILABLE or BETA (ADR 0144).
   * Empty for a country HK does not serve.
   */
  productsOf(country: string): Promise<CountryProducts>;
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

/**
 * What paying a charge gives, fixed when the charge is issued (ADR 0050):
 * a charge is paid as issued, so nothing here is worked out again when the
 * money arrives. For an `addition` charge (ADR 0051), `products` is every
 * product the business has once it is paid, and `quote` is what its
 * period costs with them.
 */
export interface ChargeTerms {
  priceBookId: string;
  priceBookVersion: number;
  products: readonly ProductKey[];
  cycle: BillingCycle;
  /** What the business used when it was issued: the extras it pays for. */
  usage: UsageCounts;
  quote: Quote;
}

export interface StoredCharge {
  charge: Charge;
  terms: ChargeTerms;
}

/**
 * The charges of the current business. Every implementation passes
 * chargeRepositoryConformance. Calls run inside BillingUnitOfWork.tenant.
 */
export interface ChargeRepository {
  /** Rejects with BILLING_FIELD_INVALID when the id is taken. */
  insertCharge(stored: StoredCharge): Promise<void>;
  findCharge(chargeId: string): Promise<StoredCharge | null>;
  /**
   * The business's open charge for a period (`first`, `renewal` or
   * `restart`), if it has one: there is at most one. Never an `addition`.
   */
  findOpenCharge(): Promise<StoredCharge | null>;
  /** The business's open `addition` charge, if it has one: there is at most one. */
  findOpenAddition(): Promise<StoredCharge | null>;
  /**
   * Saves how a charge stands: its status and when it was paid. Its terms
   * never change. Only while its stored status is still `was`, the status
   * it was read with: otherwise BILLING_CHANGED_MEANWHILE, so that an
   * expiry and a payment that meet cannot both count (ADR 0077). Saving a
   * charge the business does not have does nothing.
   */
  saveCharge(charge: Charge, was: ChargeStatus): Promise<void>;
  /** Every charge, newest first. */
  listCharges(): Promise<StoredCharge[]>;
}

/** A business that HK's renewals scheduler is to look at (ADR 0077). */
export interface RenewalNote {
  tenantId: string;
  businessId: string;
  /** When it is to be looked at. Once taken, when its lease ends. */
  dueAt: string;
  /**
   * Moves on with every note, take and look. A look saves the next time
   * only when the note is still at the revision it was taken at.
   */
  revision: number;
}

/**
 * When each business is next to be looked at by the renewals scheduler:
 * one note per business, in a table that belongs to no business, so that
 * core's worker finds them (ADR 0077). A note is only a reminder: the
 * business's own records decide what is done. Every implementation passes
 * renewalNotesConformance.
 */
export interface RenewalNotes {
  /**
   * The business is to be looked at by `dueAt`. A note due earlier is kept
   * as it is. Inside BillingUnitOfWork.tenant for that business, in the
   * unit of work of the change; refused with BILLING_SCOPE_MISMATCH for
   * any other business.
   */
  noteDue(scope: BusinessScope, dueAt: string): Promise<void>;
  /**
   * Takes up to `limit` notes due at `now`, earliest first, and moves each
   * one's due time to `leaseUntil`, so that no other worker takes it
   * meanwhile. One another worker is taking at the same moment is skipped,
   * not waited for. Runs on its own, in no unit of work.
   */
  claimDue(
    now: string,
    limit: number,
    leaseUntil: string,
  ): Promise<RenewalNote[]>;
  /**
   * After a look: the next time the business is due, or null to remove its
   * note. Only when the note is still at the revision it was taken at, and
   * true then; a note changed meanwhile is kept as it is, and false is
   * answered. Inside BillingUnitOfWork.tenant for the note's business;
   * refused with BILLING_SCOPE_MISMATCH for any other.
   */
  reschedule(taken: RenewalNote, nextDueAt: string | null): Promise<boolean>;
}

/** Why a business's credit changed. */
export type CreditReason =
  /** A payment that did not settle its charge. */
  | 'payment_credited'
  /** Credit used towards a charge when it was issued. Negative. */
  | 'credit_applied'
  /** Credit given back by a charge that expired or was cancelled. */
  | 'credit_returned';

export interface CreditEntry {
  id: string;
  currency: string;
  /** Signed: what was added to the credit, or taken from it. */
  amount: string;
  reason: CreditReason;
  chargeId: string | null;
  paymentId: string | null;
  at: string;
}

/**
 * The credit of the current business: a line for every change, and a
 * balance that is their sum. Every implementation passes
 * creditLedgerConformance. Calls run inside BillingUnitOfWork.tenant.
 */
export interface CreditLedger {
  /** The balance in a currency: "0" when it has none. Never negative. */
  balance(currency: string): Promise<string>;
  /** Rejects with BILLING_FIELD_INVALID when the id is taken, or the balance would go below zero. */
  addEntry(entry: CreditEntry): Promise<void>;
  /** Every line, oldest first. */
  listEntries(): Promise<CreditEntry[]>;
}

/** A confirmed payment, and what it did. */
export interface PaymentRecord {
  /** The payment's id, from core/payments: one payment is counted once. */
  paymentId: string;
  chargeId: string;
  amount: string;
  currency: string;
  receivedAt: string;
  outcome: 'paid' | 'credited';
  /** Why it was credited; null when it settled its charge. */
  reason: 'expired' | 'amount_mismatch' | 'not_open' | null;
}

/**
 * The payments billing has been told of. Every implementation passes
 * paymentLogConformance. Calls run inside BillingUnitOfWork.tenant.
 */
export interface PaymentLog {
  findPayment(paymentId: string): Promise<PaymentRecord | null>;
  /** Rejects with BILLING_FIELD_INVALID when the payment was recorded already. */
  insertPayment(record: PaymentRecord): Promise<void>;
}

/**
 * Writing what a paid subscription gives: core/entitlements (ADR 0045).
 * Called inside BillingUnitOfWork.tenant, in the unit of work that marks
 * the charge paid.
 */
export interface SubscriptionClaims {
  setSubscription(input: {
    scope: BusinessScope;
    items: readonly {
      /** A product key, or "core". */
      product: string;
      included: Readonly<Record<string, number>>;
      startsAt: string;
      endsAt: string;
    }[];
  }): Promise<void>;
}

/** HK's settings that billing reads: the grace is entitlements' (ADR 0045). */
export interface BillingPolicyReader {
  policy(): Promise<{
    graceDays: number;
    priceMoveNoticeDays: number;
    renewalLeadDays: number;
    chargeValidDays: number;
    expiryMarginHours: number;
  }>;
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
  /**
   * Who `actorId` is: a person in the business, a member of HK's staff
   * (ADR 0125), or the system itself (billing's worker, a provider's
   * notice), when `actorId` is null.
   */
  actorType: 'user' | 'staff' | 'system';
  action: 'create' | 'update';
  entityType: string;
  entityId: string;
  details: Record<string, string | number | boolean | null>;
}

export interface BillingAudit {
  record(event: BillingAuditEvent): Promise<void>;
}
