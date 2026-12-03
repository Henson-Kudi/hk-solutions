import type { Collection } from '@hk/core/billing/domain';
import { DomainError } from '@hk/platform/universal';
import type {
  Actor,
  BillingAudit,
  BillingClock,
  BillingPolicyReader,
  BillingUnitOfWork,
  BusinessProfiles,
  BusinessScope,
  ChargeRepository,
  CreditEntry,
  CreditLedger,
  PaymentLog,
  PaymentRecord,
  PriceBookStore,
  StoredCharge,
  StoredSubscription,
  SubscriptionClaims,
  SubscriptionRepository,
  UsageReader,
} from './ports';

/**
 * Billing's use cases, part 2 (ADR 0050): issuing a charge for a period,
 * and what a confirmed payment does. ⚑ Money path: this is where a
 * payment becomes access.
 *
 * THIS FILE IS THE CONTRACT ONLY. Every use case rejects with
 * BILLING_NOT_IMPLEMENTED until the implementation PR, which makes the
 * tests in charging.failure.spec.ts pass without changing them.
 */
export const CHARGING_USE_CASES = {
  issuePeriodCharge: {
    name: 'core.billing.issue_period_charge',
    offline: false,
  },
  confirmPayment: { name: 'core.billing.confirm_payment', offline: false },
  sweepCharges: { name: 'core.billing.sweep_charges', offline: false },
  getAccount: { name: 'core.billing.get_account', offline: false },
} as const;

export const CHARGING_ERRORS = {
  NOT_IMPLEMENTED: 'BILLING_NOT_IMPLEMENTED',
  ACCESS_DENIED: 'BILLING_ACCESS_DENIED',
  SUBSCRIPTION_NOT_FOUND: 'BILLING_SUBSCRIPTION_NOT_FOUND',
  CHARGE_NOT_FOUND: 'BILLING_CHARGE_NOT_FOUND',
  /** The renewal charge of a period is not issued before its lead days. */
  CHARGE_TOO_EARLY: 'BILLING_CHARGE_TOO_EARLY',
  /** The payment's id was confirmed before, for another charge or amount. */
  PAYMENT_MISMATCH: 'BILLING_PAYMENT_MISMATCH',
} as const;

export interface ChargingOptions {
  priceBooks: PriceBookStore;
  subscriptions: SubscriptionRepository;
  charges: ChargeRepository;
  credit: CreditLedger;
  payments: PaymentLog;
  claims: SubscriptionClaims;
  profiles: BusinessProfiles;
  usage: UsageReader;
  policy: BillingPolicyReader;
  unitOfWork: BillingUnitOfWork;
  clock: BillingClock;
  /** Makes charge and credit-line ids: a UUID v7 generator in production. */
  newId: () => string;
  audit?: BillingAudit;
}

/** What a confirmed payment did. */
export interface ConfirmedPayment {
  record: PaymentRecord;
  /** True when this payment was confirmed before: nothing was done again. */
  replayed: boolean;
  /** The subscription as it stands, with its new period when the payment settled a charge. */
  subscription: StoredSubscription;
}

/** What a business owes and has, for its billing screen. */
export interface BillingAccount {
  subscription: StoredSubscription | null;
  /** The charge waiting to be paid, if any. */
  openCharge: StoredCharge | null;
  /** Its credit, by currency: only those with a balance. */
  credit: Readonly<Record<string, string>>;
  /** Every charge, newest first. */
  charges: readonly StoredCharge[];
  creditEntries: readonly CreditEntry[];
}

export interface ChargingService {
  /**
   * Issues the charge for the business's next period, or returns the one
   * already open. Called by HK's scheduler when a renewal comes due, and by
   * the app when the owner chooses to pay.
   *
   * - What the business had ended at its period's end, or its trial's end
   *   when it never paid. Issued before that end plus the grace, the charge
   *   is a `renewal`: for a first payment after a trial too. Issued after,
   *   or when the business had neither, it is a `restart` or a `first`
   *   (ADR 0047, ADR 0048).
   * - Its amount, its price book and its terms are `planRenewal`'s, paid
   *   now, with what the business uses now. They are stored with the
   *   charge and never worked out again.
   * - It uses the business's credit first, with a line in its credit for
   *   what was used. Covered in full, it is paid at once, and what it gives
   *   is given at once, as if paid now.
   * - A renewal charge of a paid period is not issued before the period's
   *   lead days (BILLING_CHARGE_TOO_EARLY). A first payment during a trial
   *   may be made at any time.
   * - An open charge whose time has passed is expired first, its credit
   *   given back, and a new one issued.
   * - Rejects with BILLING_SUBSCRIPTION_NOT_FOUND, and as `planRenewal`
   *   refuses (a cancelled subscription within its grace).
   */
  issuePeriodCharge(input: {
    scope: BusinessScope;
    /** Who starts the payment. Default `manual`. */
    collection?: Collection;
  }): Promise<StoredCharge>;

  /**
   * core/payments tells billing a payment was received.
   *
   * - One payment is counted once: a `paymentId` confirmed before returns
   *   what it did then, `replayed`, and does nothing. The same id for
   *   another charge or amount is refused (BILLING_PAYMENT_MISMATCH).
   * - `settleCharge` (ADR 0048) decides. Paid: the subscription gets the
   *   charge's terms and its new period, counted from when the money was
   *   received; its entitlement claims are written for `core` and each
   *   product, for that period. Credited: the whole payment becomes
   *   credit, with a line saying why.
   * - Changes asked for after the charge was issued stay pending: the
   *   charge is paid as issued.
   * - Everything is one unit of work: the charge, the subscription, the
   *   claims, the credit and the payment's record are all written, or none
   *   is, so that a confirmation that fails can be sent again.
   * - Rejects with BILLING_CHARGE_NOT_FOUND, and as `settleCharge` refuses
   *   (another currency, an amount that is not one).
   */
  confirmPayment(input: {
    scope: BusinessScope;
    chargeId: string;
    paymentId: string;
    amount: string;
    currency: string;
    /** When the provider received the money. */
    receivedAt: string;
  }): Promise<ConfirmedPayment>;

  /**
   * Expires the business's open charge when its time has passed, and gives
   * back the credit it had used. Returns the charge it expired, or null.
   */
  sweepCharges(input: { scope: BusinessScope }): Promise<StoredCharge | null>;

  /** What the business owes and has. Needs `billing:view`. */
  getAccount(input: {
    scope: BusinessScope;
    actor: Actor;
  }): Promise<BillingAccount>;
}

const notImplemented = (): Promise<never> =>
  Promise.reject(
    new DomainError(CHARGING_ERRORS.NOT_IMPLEMENTED, 'Not built yet.', {
      kind: 'invariant',
    }),
  );

export const createCharging: (
  options: ChargingOptions,
) => ChargingService = () => ({
  issuePeriodCharge: notImplemented,
  confirmPayment: notImplemented,
  sweepCharges: notImplemented,
  getAccount: notImplemented,
});
