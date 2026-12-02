import type { ProductKey } from '@hk/contracts/product-manifest';
import { DomainError, err, type Result } from '@hk/platform/universal';
import type { BillingCycle, PriceBook, Quote, UsageCounts } from './pricing';

/**
 * What a business chose, and what each change to it costs (ADR 0047).
 * ⚑ Money path.
 *
 * THIS FILE IS THE CONTRACT ONLY. Every function answers
 * BILLING_NOT_IMPLEMENTED until the implementation PR, which makes the
 * tests in subscriptions.failure.spec.ts and subscriptions.property.spec.ts
 * pass without changing them.
 *
 * A SUBSCRIPTION is what one business chose: its products, its cycle, the
 * price book version it is on, and the period it has paid for. These
 * functions are pure: they say what a payment or a change gives and
 * costs. Storing it, taking the money (core/payments) and writing the
 * entitlement claims (ADR 0045) belong to the use cases.
 *
 * Every instant is ISO 8601. Days of the month are counted in the
 * BUSINESS'S OWN TIME ZONE (decided by Henson): a business in Douala that
 * pays at half past midnight on the 15th renews on the 15th, whatever the
 * date is in UTC then. The zone is an IANA name, "Africa/Douala", given by
 * the caller. Every amount is a decimal string in the currency's minor
 * units.
 */

export const SUBSCRIPTION_ERRORS = {
  NOT_IMPLEMENTED: 'BILLING_NOT_IMPLEMENTED',
  FIELD_INVALID: 'BILLING_FIELD_INVALID',
  /** The business already has the product, or does not have the one to remove. */
  PRODUCT_CONFLICT: 'BILLING_PRODUCT_CONFLICT',
  /** Another product the business keeps needs this one. Details name it. */
  PRODUCT_REQUIRED: 'BILLING_PRODUCT_REQUIRED',
  /** The new price book is not a later version of the same country and currency. */
  PRICE_BOOK_MISMATCH: 'BILLING_PRICE_BOOK_MISMATCH',
  /** The move starts sooner than the notice HK owes its customers. */
  NOTICE_TOO_SHORT: 'BILLING_NOTICE_TOO_SHORT',
  /** The subscription was cancelled: it ends with its period. */
  CANCELLED: 'BILLING_SUBSCRIPTION_CANCELLED',
} as const;

/** A paid period: from `startsAt`, up to and not including `endsAt`. */
export interface Period {
  startsAt: string;
  endsAt: string;
}

/** What takes effect at the next renewal, and not before. */
export interface PendingChange {
  /** Products to drop: a removal never refunds, it ends with the period. */
  removeProducts: readonly ProductKey[];
  /** The cycle to renew on, when the business switches. */
  cycle: BillingCycle | null;
  /** The price book HK is moving the business to, from this instant. */
  priceBook: { id: string; version: number; from: string } | null;
}

export interface Subscription {
  id: string;
  /** The price book the business is on: it keeps it until HK moves it. */
  priceBookId: string;
  priceBookVersion: number;
  products: readonly ProductKey[];
  cycle: BillingCycle;
  /**
   * The day of the month the subscription renews on, 1 to 31, in the
   * business's time zone, from its first paid period. A shorter month uses
   * its last day.
   */
  anchorDay: number;
  /** Null until the first payment: the business is on trials only. */
  period: Period | null;
  pending: PendingChange;
  /** True once cancelled: it ends with its period and is not renewed. */
  cancelled: boolean;
}

/** HK's settings that billing reads. */
export interface BillingPolicy {
  /** Days of full use after a period ends (ADR 0045). */
  graceDays: number;
  /** Days of notice before a move to a new price book starts. */
  priceMoveNoticeDays: number;
}

const notImplemented = <T>(): Result<T> =>
  err(
    new DomainError(SUBSCRIPTION_ERRORS.NOT_IMPLEMENTED, 'Not built yet.', {
      kind: 'invariant',
    }),
  );

/**
 * When a period that starts at `startsAt` ends: the same day of the next
 * month, or of the next year, in the business's time zone.
 *
 * - The start's date is taken in `timeZone`. The end is on `anchorDay` of
 *   the next month (or of the same month next year); a month without that
 *   day uses its last (anchored on the 31st: 31 Jan, 28 or 29 Feb, 31 Mar,
 *   30 Apr).
 * - A year from 29 February ends on 28 February, unless that year has a
 *   29th.
 * - The end is the start moved by the whole days between the two dates,
 *   so it falls at the same time of day. (Where clocks change for summer
 *   time, the local time of day may differ by that change.)
 * - Refused when `startsAt` is not an instant, the cycle is not one HK
 *   offers, `anchorDay` is not a whole number from 1 to 31, or `timeZone`
 *   is not an IANA time zone.
 */
export const periodEndOf: (input: {
  startsAt: string;
  cycle: BillingCycle;
  anchorDay: number;
  timeZone: string;
}) => Result<string> = () => notImplemented();

/** What a payment is: the next period of the same subscription, or a new start. */
export interface PaymentTiming {
  /**
   * `renewal`  paid before the period ended, or within the grace: the new
   *            period starts when the old one ended, so the overdue days
   *            are consumed (decided by Henson).
   * `restart`  paid after the grace, or with no period before: the period
   *            starts when it is paid. It is not a renewal: the CURRENT
   *            price book applies, not the version held (decided by
   *            Henson), and the anchor day becomes the day it is paid, in
   *            the business's time zone.
   */
  kind: 'renewal' | 'restart';
  startsAt: string;
}

/**
 * Whether a payment renews or restarts.
 *
 * - `previousEndsAt` is when what the business had ended: its paid
 *   period, or its trial when it never paid. Null when it had nothing.
 * - Paid at any time before `previousEndsAt + graceDays`: a renewal
 *   starting at `previousEndsAt`. Paid at that instant or later: a restart
 *   at `paidAt`.
 * - Refused when an instant is not one, or graceDays is not a whole number
 *   from 0.
 */
export const timingOf: (input: {
  previousEndsAt: string | null;
  paidAt: string;
  graceDays: number;
}) => Result<PaymentTiming> = () => notImplemented();

/** What a payment for the next period gives and costs. */
export interface RenewalPlan {
  timing: PaymentTiming;
  /** The price book it is priced from. */
  priceBook: { id: string; version: number };
  /** What the period costs. */
  quote: Quote;
  /** The subscription once paid: its new period, with its pending changes applied. */
  subscription: Subscription;
}

/**
 * The next period of a subscription, when it is paid at `paidAt`.
 *
 * - `previousEndsAt` for the timing is the subscription's period end, or
 *   `trialEndsAt` when it has no period yet.
 * - A renewal is priced from the book the subscription is on (`held`),
 *   unless a pending move has `from` at or before the new period's start:
 *   then from `current`, and the subscription moves to it.
 * - A restart is always priced from `current`, and moves to it.
 * - Pending removals and a pending cycle are applied first, on a renewal
 *   and on a restart alike, and cleared. A pending move that is not yet
 *   due stays pending.
 * - On a restart the anchor day becomes the day of `paidAt`. On the first
 *   payment of a subscription that had a trial, it is the day the trial
 *   ended. Both are days in `timeZone`.
 * - The period runs from the timing's start to `periodEndOf` it.
 * - Usage is charged as `priceQuote` does: extras past what is included.
 * - Refused (BILLING_SUBSCRIPTION_CANCELLED) for a cancelled subscription
 *   paid within its grace: it was not to be renewed. Paid after the grace
 *   it restarts, and is no longer cancelled.
 * - Refused (BILLING_PRICE_BOOK_MISMATCH) when `held` is not the book the
 *   subscription is on, or `current` is of another country or currency.
 * - Refused as `priceQuote` refuses: a product `current` no longer offers,
 *   a requirement missing after the removals.
 */
export const planRenewal: (input: {
  subscription: Subscription;
  trialEndsAt: string | null;
  paidAt: string;
  held: PriceBook;
  current: PriceBook;
  usage: UsageCounts;
  policy: BillingPolicy;
  /** The business's time zone: "Africa/Douala". */
  timeZone: string;
}) => Result<RenewalPlan> = () => notImplemented();

/** What adding something mid-period costs now. */
export interface AdditionPlan {
  /** What is owed now, for the days left of the period. Zero during a trial. */
  charge: string;
  /** Whole days left of the period, and its length in days. Both 0 when there is no period. */
  daysLeft: number;
  daysInPeriod: number;
  /** The quotes before and after, for the period. */
  before: Quote;
  after: Quote;
  subscription: Subscription;
}

/**
 * Adding products, or using more of a meter, at `at`.
 *
 * - The charge is the difference between what the period costs after and
 *   before, for the whole days left of it, by `prorate`: rounded down
 *   (decided by Henson: only the days left). Days left are the whole days
 *   from `at` to the period's end; a part of a day is not charged.
 * - Using less, or the same, costs nothing and refunds nothing: the
 *   charge is never negative.
 * - With no period (trials only), or once the period has ended, the
 *   charge is "0": extras during a trial are free (decided by Henson), and
 *   what is added is on the next invoice.
 * - Priced from `book`, which must be the book the subscription is on
 *   (BILLING_PRICE_BOOK_MISMATCH otherwise).
 * - A product added that is pending removal is no longer removed.
 * - Refused (BILLING_PRODUCT_CONFLICT) for a product the business has;
 *   (BILLING_SUBSCRIPTION_CANCELLED) for a cancelled subscription; and as
 *   `priceQuote` refuses (not offered, a requirement missing, bad usage).
 */
export const planAddition: (input: {
  subscription: Subscription;
  addProducts: readonly ProductKey[];
  usageBefore: UsageCounts;
  usageAfter: UsageCounts;
  at: string;
  book: PriceBook;
}) => Result<AdditionPlan> = () => notImplemented();

/**
 * Dropping products: they stay until the period ends, with no refund
 * (decided by Henson), and are not renewed.
 *
 * - Refused (BILLING_PRODUCT_CONFLICT) for a product the business does
 *   not have or has already asked to remove; (BILLING_PRODUCT_REQUIRED)
 *   when a product it keeps needs one removed; (BILLING_FIELD_INVALID)
 *   for none named.
 */
export const planRemoval: (input: {
  subscription: Subscription;
  removeProducts: readonly ProductKey[];
}) => Result<Subscription> = () => notImplemented();

/**
 * Switching between monthly and yearly, from the next renewal (decided by
 * Henson). Choosing the cycle it is on clears a pending switch.
 */
export const planCycleSwitch: (input: {
  subscription: Subscription;
  cycle: BillingCycle;
}) => Result<Subscription> = () => notImplemented();

/**
 * HK moving a subscription to a new price book, from an instant it
 * chooses (decided by Henson: a subscription keeps its version until HK
 * moves it, with notice).
 *
 * - The move applies at the first renewal starting at or after `from`.
 * - Refused (BILLING_PRICE_BOOK_MISMATCH) unless `to` is of the same
 *   country and currency as `held` and of a later version, or a
 *   negotiated book for a tenant; (BILLING_NOTICE_TOO_SHORT) when `from` is
 *   sooner than `now` plus the policy's notice days.
 * - A later move replaces a pending one.
 */
export const planPriceMove: (input: {
  subscription: Subscription;
  held: PriceBook;
  to: PriceBook;
  from: string;
  now: string;
  policy: BillingPolicy;
}) => Result<Subscription> = () => notImplemented();

/**
 * Cancelling: the subscription keeps everything until its period ends,
 * with no refund, and is not renewed. Cancelling twice changes nothing.
 * `resume` undoes it while the period runs.
 */
export const planCancel: (input: {
  subscription: Subscription;
  resume?: boolean;
}) => Result<Subscription> = () => notImplemented();
