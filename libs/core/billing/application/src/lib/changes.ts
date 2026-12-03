import type { ProductKey } from '@hk/contracts/product-manifest';
import type { BillingCycle, Collection } from '@hk/core/billing/domain';
import { DomainError } from '@hk/platform/universal';
import type { ChargingService } from './charging';
import type {
  Actor,
  BillingAudit,
  BillingClock,
  BillingPolicyReader,
  BillingUnitOfWork,
  BusinessScope,
  ChargeRepository,
  CreditLedger,
  PriceBookStore,
  StaffActor,
  StoredCharge,
  StoredSubscription,
  SubscriptionClaims,
  SubscriptionRepository,
  TrialStarter,
  UsageReader,
} from './ports';

/**
 * Billing's use cases, part 3 (ADR 0051): changing a subscription. Adding
 * and removing products, switching between monthly and yearly, cancelling
 * and resuming, and HK moving a subscription to new prices. ⚑ Money path.
 *
 * THIS FILE IS THE CONTRACT ONLY. Every use case rejects with
 * BILLING_NOT_IMPLEMENTED until the implementation PR, which makes the
 * tests in changes.failure.spec.ts pass without changing them.
 */
export const CHANGE_USE_CASES = {
  addProducts: { name: 'core.billing.add_products', offline: false },
  removeProducts: { name: 'core.billing.remove_products', offline: false },
  switchCycle: { name: 'core.billing.switch_cycle', offline: false },
  cancelSubscription: {
    name: 'core.billing.cancel_subscription',
    offline: false,
  },
  resumeSubscription: {
    name: 'core.billing.resume_subscription',
    offline: false,
  },
  movePrices: { name: 'core.billing.move_prices', offline: false },
} as const;

export const CHANGE_ERRORS = {
  NOT_IMPLEMENTED: 'BILLING_NOT_IMPLEMENTED',
  ACCESS_DENIED: 'BILLING_ACCESS_DENIED',
  SUBSCRIPTION_NOT_FOUND: 'BILLING_SUBSCRIPTION_NOT_FOUND',
  PRICE_BOOK_NOT_FOUND: 'BILLING_PRICE_BOOK_NOT_FOUND',
} as const;

export interface ChangesOptions {
  priceBooks: PriceBookStore;
  subscriptions: SubscriptionRepository;
  charges: ChargeRepository;
  credit: CreditLedger;
  claims: SubscriptionClaims;
  usage: UsageReader;
  trials: TrialStarter;
  policy: BillingPolicyReader;
  /** Issues the charge for a period again, after one was replaced. */
  charging: Pick<ChargingService, 'issuePeriodCharge'>;
  unitOfWork: BillingUnitOfWork;
  clock: BillingClock;
  /** Makes charge and credit-line ids: a UUID v7 generator in production. */
  newId: () => string;
  audit?: BillingAudit;
}

/** What a change did. */
export interface SubscriptionChange {
  /** The subscription as it stands after the change. */
  subscription: StoredSubscription;
  /** The charge to pay for added products, when there is one. */
  addition: StoredCharge | null;
  /**
   * The charge for the next period, issued again because the one that was
   * open no longer matched what the business chose. Null when none was open.
   */
  periodCharge: StoredCharge | null;
}

/**
 * Replacing the open charge for a period, which every change below does
 * when it changes what the next period holds (decided by Henson):
 *
 * - the open charge is cancelled, and the credit it had used given back,
 *   in the unit of work that saves the change;
 * - a new one is then issued, with the same `collection`, by
 *   `issuePeriodCharge`. Should that fail, no charge is open, and the next
 *   call to `issuePeriodCharge` issues it;
 * - a payment on its way for the cancelled charge becomes credit
 *   (ADR 0048).
 */
export interface ChangesService {
  /**
   * The owner adds products. Needs `billing:manage`.
   *
   * - Checked and priced by `planAddition` (ADR 0047), from the book the
   *   subscription is on, with what the business uses now on both sides:
   *   using more is not charged here but at the next renewal (decided by
   *   Henson).
   * - **While a paid period runs**, the business gets the products when
   *   it has paid for them (decided by Henson). An `addition` charge is
   *   issued for the days left, payable until the period ends, with the
   *   products on its terms; the subscription is not changed. It uses
   *   credit first: covered in full, it is paid at once and the products
   *   are given at once. `confirmPayment` gives them otherwise.
   * - An open addition charge is cancelled, its credit given back, and
   *   the new one is for its products and these together.
   * - When the days left cost nothing, the products are given at once,
   *   with no charge.
   * - **With no paid period running** (a trial, or a period that has
   *   ended), the products join the subscription at once and are on its
   *   next charge. The open charge for a period is replaced.
   * - A subscription that has never paid and whose trial still runs gets
   *   a trial of each product for the whole days the trial has left,
   *   counted up; a product tried before gets none (ADR 0045).
   * - Rejects with BILLING_SUBSCRIPTION_NOT_FOUND, and as `planAddition`
   *   refuses (a product it has, a requirement missing, not offered, a
   *   cancelled subscription).
   */
  addProducts(input: {
    scope: BusinessScope;
    actor: Actor;
    products: readonly ProductKey[];
    /** Who starts the payment of an addition charge. Default `manual`. */
    collection?: Collection;
  }): Promise<SubscriptionChange>;

  /**
   * The owner drops products, from the next period (`planRemoval`). Needs
   * `billing:manage`. The open charge for a period is replaced.
   */
  removeProducts(input: {
    scope: BusinessScope;
    actor: Actor;
    products: readonly ProductKey[];
  }): Promise<SubscriptionChange>;

  /**
   * The owner switches between monthly and yearly, from the next period
   * (`planCycleSwitch`). Needs `billing:manage`. The open charge for a
   * period is replaced, unless nothing changed.
   */
  switchCycle(input: {
    scope: BusinessScope;
    actor: Actor;
    cycle: BillingCycle;
  }): Promise<SubscriptionChange>;

  /**
   * The owner cancels: everything stays until the period ends, and
   * nothing is renewed (`planCancel`). Needs `billing:manage`.
   *
   * - Both open charges, for a period and for an addition, are cancelled
   *   and their credit given back. None is issued again.
   * - Cancelling twice changes nothing.
   */
  cancelSubscription(input: {
    scope: BusinessScope;
    actor: Actor;
  }): Promise<SubscriptionChange>;

  /**
   * The owner undoes a cancellation. Needs `billing:manage`. No charge is
   * issued here: `issuePeriodCharge` issues the next one when it is due
   * or asked for.
   */
  resumeSubscription(input: {
    scope: BusinessScope;
    actor: Actor;
  }): Promise<SubscriptionChange>;

  /**
   * HK moves a business to another price book from an instant it chooses
   * (`planPriceMove`, ADR 0047). Needs the staff permission
   * `platform:billing.price_books`.
   *
   * - Rejects with BILLING_PRICE_BOOK_NOT_FOUND for a book that is not
   *   published, and as `planPriceMove` refuses (another country or
   *   currency, not a later version, notice too short).
   * - No charge is replaced: an open charge is paid as issued, and the
   *   move waits for the renewal after it (ADR 0050).
   */
  movePrices(input: {
    staff: StaffActor;
    scope: BusinessScope;
    priceBookId: string;
    /** From when the new prices apply. */
    from: string;
  }): Promise<SubscriptionChange>;
}

const notImplemented = (): Promise<never> =>
  Promise.reject(
    new DomainError(CHANGE_ERRORS.NOT_IMPLEMENTED, 'Not built yet.', {
      kind: 'invariant',
    }),
  );

export const createChanges: (
  options: ChangesOptions,
) => ChangesService = () => ({
  addProducts: notImplemented,
  removeProducts: notImplemented,
  switchCycle: notImplemented,
  cancelSubscription: notImplemented,
  resumeSubscription: notImplemented,
  movePrices: notImplemented,
});
