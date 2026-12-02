import {
  PRODUCT_KEYS,
  findMissingRequirements,
  type ProductKey,
} from '@hk/contracts/product-manifest';
import {
  Decimal,
  DomainError,
  daysBetween,
  daysInMonth,
  err,
  localDateOf,
  localDateParts,
  ok,
  toLocalDate,
  type LocalDate,
  type Result,
} from '@hk/platform/universal';
import {
  BILLING_CYCLES,
  priceQuote,
  prorate,
  type BillingCycle,
  type PriceBook,
  type Quote,
  type UsageCounts,
} from './pricing';

/**
 * What a business chose, and what each change to it costs (ADR 0047).
 * ⚑ Money path.
 *
 * The rules were fixed, with their tests, before this code: see
 * subscriptions.failure.spec.ts and subscriptions.property.spec.ts.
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

const DAY_MS = 86_400_000;

const invalid = <T>(field: string, reason: string): Result<T> =>
  err(
    new DomainError(
      SUBSCRIPTION_ERRORS.FIELD_INVALID,
      'A field is not valid.',
      {
        kind: 'validation',
        details: { field, reason },
      },
    ),
  );

const refusal = <T>(
  code: string,
  message: string,
  details: Record<string, string> = {},
): Result<T> =>
  err(new DomainError(code, message, { kind: 'conflict', details }));

/** The time of an ISO instant, or null. */
const timeOf = (value: unknown): number | null => {
  if (typeof value !== 'string') return null;
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? null : time;
};

const iso = (time: number): string => new Date(time).toISOString();

const isCycle = (value: unknown): value is BillingCycle =>
  (BILLING_CYCLES as readonly unknown[]).includes(value);

const inCatalogOrder = (products: Iterable<ProductKey>): ProductKey[] => {
  const chosen = new Set(products);
  return PRODUCT_KEYS.filter((product) => chosen.has(product));
};

const sameBook = (subscription: Subscription, book: PriceBook): boolean =>
  book.id === subscription.priceBookId &&
  book.version === subscription.priceBookVersion;

/** The date of an instant in a time zone, or null when the zone is not one. */
const dateIn = (time: number, timeZone: string): LocalDate | null => {
  try {
    return toLocalDate(new Date(time), timeZone);
  } catch {
    return null;
  }
};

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
export const periodEndOf = (input: {
  startsAt: string;
  cycle: BillingCycle;
  anchorDay: number;
  timeZone: string;
}): Result<string> => {
  const start = timeOf(input.startsAt);
  if (start === null) return invalid('startsAt', 'invalid');
  if (!isCycle(input.cycle)) return invalid('cycle', 'invalid');
  if (
    !Number.isInteger(input.anchorDay) ||
    input.anchorDay < 1 ||
    input.anchorDay > 31
  ) {
    return invalid('anchorDay', 'invalid');
  }
  const from =
    typeof input.timeZone === 'string' && input.timeZone !== ''
      ? dateIn(start, input.timeZone)
      : null;
  if (from === null) return invalid('timeZone', 'invalid');
  const parts = localDateParts(from);
  const months =
    parts.year * 12 + (parts.month - 1) + (input.cycle === 'yearly' ? 12 : 1);
  const year = Math.floor(months / 12);
  const month = (months % 12) + 1;
  const to = localDateOf(
    year,
    month,
    Math.min(input.anchorDay, daysInMonth(year, month)),
  );
  // The same time of day, as many whole days later as the dates are apart.
  return ok(iso(start + daysBetween(from, to) * DAY_MS));
};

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
export const timingOf = (input: {
  previousEndsAt: string | null;
  paidAt: string;
  graceDays: number;
}): Result<PaymentTiming> => {
  const paid = timeOf(input.paidAt);
  if (paid === null) return invalid('paidAt', 'invalid');
  if (!Number.isInteger(input.graceDays) || input.graceDays < 0) {
    return invalid('graceDays', 'invalid');
  }
  if (input.previousEndsAt === null)
    return ok({ kind: 'restart', startsAt: iso(paid) });
  const previous = timeOf(input.previousEndsAt);
  if (previous === null) return invalid('previousEndsAt', 'invalid');
  return paid < previous + input.graceDays * DAY_MS
    ? ok({ kind: 'renewal', startsAt: iso(previous) })
    : ok({ kind: 'restart', startsAt: iso(paid) });
};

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
export const planRenewal = (input: {
  subscription: Subscription;
  trialEndsAt: string | null;
  paidAt: string;
  held: PriceBook;
  current: PriceBook;
  usage: UsageCounts;
  policy: BillingPolicy;
  timeZone: string;
}): Result<RenewalPlan> => {
  const { subscription, held, current } = input;
  if (
    !sameBook(subscription, held) ||
    current.country !== held.country ||
    current.currency !== held.currency
  ) {
    return refusal(
      SUBSCRIPTION_ERRORS.PRICE_BOOK_MISMATCH,
      'The price books are not the subscription’s.',
    );
  }
  const previousEndsAt = subscription.period?.endsAt ?? input.trialEndsAt;
  const timing = timingOf({
    previousEndsAt,
    paidAt: input.paidAt,
    graceDays: input.policy.graceDays,
  });
  if (!timing.ok) return timing;
  const restart = timing.value.kind === 'restart';
  if (subscription.cancelled && !restart) {
    return refusal(
      SUBSCRIPTION_ERRORS.CANCELLED,
      'The subscription was cancelled: it is not renewed.',
    );
  }

  const leaving = new Set(subscription.pending.removeProducts);
  const products = subscription.products.filter(
    (product) => !leaving.has(product),
  );
  const cycle = subscription.pending.cycle ?? subscription.cycle;
  const move = subscription.pending.priceBook;
  const moveDue =
    move !== null &&
    move.id === current.id &&
    (timeOf(move.from) ?? Number.POSITIVE_INFINITY) <=
      (timeOf(timing.value.startsAt) ?? 0);
  const book = restart || moveDue ? current : held;

  // A renewal keeps its day of the month. A restart, and a first period
  // after a trial, take the day they start on.
  const startDate = dateIn(timeOf(timing.value.startsAt) ?? 0, input.timeZone);
  if (startDate === null) return invalid('timeZone', 'invalid');
  const anchorDay =
    subscription.period && !restart
      ? subscription.anchorDay
      : localDateParts(startDate).day;
  const endsAt = periodEndOf({
    startsAt: timing.value.startsAt,
    cycle,
    anchorDay,
    timeZone: input.timeZone,
  });
  if (!endsAt.ok) return endsAt;
  const quote = priceQuote(book, { products, cycle }, input.usage);
  if (!quote.ok) return quote;

  return ok({
    timing: timing.value,
    priceBook: { id: book.id, version: book.version },
    quote: quote.value,
    subscription: {
      ...subscription,
      priceBookId: book.id,
      priceBookVersion: book.version,
      products,
      cycle,
      anchorDay,
      period: { startsAt: timing.value.startsAt, endsAt: endsAt.value },
      pending: {
        removeProducts: [],
        cycle: null,
        priceBook: book === current ? null : move,
      },
      cancelled: false,
    },
  });
};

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
export const planAddition = (input: {
  subscription: Subscription;
  addProducts: readonly ProductKey[];
  usageBefore: UsageCounts;
  usageAfter: UsageCounts;
  at: string;
  book: PriceBook;
}): Result<AdditionPlan> => {
  const { subscription, book } = input;
  if (subscription.cancelled) {
    return refusal(
      SUBSCRIPTION_ERRORS.CANCELLED,
      'The subscription was cancelled.',
    );
  }
  if (!sameBook(subscription, book)) {
    return refusal(
      SUBSCRIPTION_ERRORS.PRICE_BOOK_MISMATCH,
      'The price book is not the subscription’s.',
    );
  }
  const at = timeOf(input.at);
  if (at === null) return invalid('at', 'invalid');
  const leaving = new Set(subscription.pending.removeProducts);
  for (const product of input.addProducts) {
    if (subscription.products.includes(product) && !leaving.has(product)) {
      return refusal(
        SUBSCRIPTION_ERRORS.PRODUCT_CONFLICT,
        'The business already has this product.',
        { product },
      );
    }
  }
  const products = inCatalogOrder([
    ...subscription.products,
    ...input.addProducts,
  ]);
  const before = priceQuote(
    book,
    { products: subscription.products, cycle: subscription.cycle },
    input.usageBefore,
  );
  if (!before.ok) return before;
  const after = priceQuote(
    book,
    { products, cycle: subscription.cycle },
    input.usageAfter,
  );
  if (!after.ok) return after;

  let daysLeft = 0;
  let daysInPeriod = 0;
  if (subscription.period) {
    const start = timeOf(subscription.period.startsAt) ?? 0;
    const end = timeOf(subscription.period.endsAt) ?? 0;
    daysInPeriod = Math.round((end - start) / DAY_MS);
    daysLeft = Math.min(
      daysInPeriod,
      Math.max(0, Math.floor((end - at) / DAY_MS)),
    );
  }
  const difference = Decimal.from(after.value.total).minus(before.value.total);
  const zero = prorate({
    amount: '0',
    currency: book.currency,
    daysLeft: 0,
    daysInPeriod: 1,
  });
  if (!zero.ok) return zero;
  let charge = zero.value;
  if (difference.isPositive() && daysInPeriod > 0) {
    const owed = prorate({
      amount: difference.toString(),
      currency: book.currency,
      daysLeft,
      daysInPeriod,
    });
    if (!owed.ok) return owed;
    charge = owed.value;
  }
  const added = new Set(input.addProducts);
  return ok({
    charge,
    daysLeft,
    daysInPeriod,
    before: before.value,
    after: after.value,
    subscription: {
      ...subscription,
      products,
      pending: {
        ...subscription.pending,
        removeProducts: subscription.pending.removeProducts.filter(
          (product) => !added.has(product),
        ),
      },
    },
  });
};

/**
 * Dropping products: they stay until the period ends, with no refund
 * (decided by Henson), and are not renewed.
 *
 * - Refused (BILLING_PRODUCT_CONFLICT) for a product the business does
 *   not have or has already asked to remove; (BILLING_PRODUCT_REQUIRED)
 *   when a product it keeps needs one removed; (BILLING_FIELD_INVALID)
 *   for none named.
 */
export const planRemoval = (input: {
  subscription: Subscription;
  removeProducts: readonly ProductKey[];
}): Result<Subscription> => {
  const { subscription } = input;
  if (input.removeProducts.length === 0)
    return invalid('removeProducts', 'required');
  const leaving = new Set(subscription.pending.removeProducts);
  for (const product of input.removeProducts) {
    if (!subscription.products.includes(product) || leaving.has(product)) {
      return refusal(
        SUBSCRIPTION_ERRORS.PRODUCT_CONFLICT,
        'The business does not have this product to remove.',
        { product },
      );
    }
  }
  for (const product of input.removeProducts) leaving.add(product);
  const staying = subscription.products.filter(
    (product) => !leaving.has(product),
  );
  const missing = findMissingRequirements(staying)[0];
  if (missing) {
    return refusal(
      SUBSCRIPTION_ERRORS.PRODUCT_REQUIRED,
      'A product that stays needs one removed.',
      { product: missing.product },
    );
  }
  return ok({
    ...subscription,
    pending: {
      ...subscription.pending,
      removeProducts: inCatalogOrder(leaving),
    },
  });
};

/**
 * Switching between monthly and yearly, from the next renewal (decided by
 * Henson). Choosing the cycle it is on clears a pending switch.
 */
export const planCycleSwitch = (input: {
  subscription: Subscription;
  cycle: BillingCycle;
}): Result<Subscription> => {
  if (!isCycle(input.cycle)) return invalid('cycle', 'invalid');
  return ok({
    ...input.subscription,
    pending: {
      ...input.subscription.pending,
      cycle: input.cycle === input.subscription.cycle ? null : input.cycle,
    },
  });
};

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
export const planPriceMove = (input: {
  subscription: Subscription;
  held: PriceBook;
  to: PriceBook;
  from: string;
  now: string;
  policy: BillingPolicy;
}): Result<Subscription> => {
  const { subscription, held, to } = input;
  const later =
    to.version > held.version || (to.tenantId !== null && to.id !== held.id);
  if (
    !sameBook(subscription, held) ||
    to.country !== held.country ||
    to.currency !== held.currency ||
    !later
  ) {
    return refusal(
      SUBSCRIPTION_ERRORS.PRICE_BOOK_MISMATCH,
      'The new price book is not a later one of the same country and currency.',
    );
  }
  const from = timeOf(input.from);
  if (from === null) return invalid('from', 'invalid');
  const now = timeOf(input.now);
  if (now === null) return invalid('now', 'invalid');
  if (from < now + input.policy.priceMoveNoticeDays * DAY_MS) {
    return refusal(
      SUBSCRIPTION_ERRORS.NOTICE_TOO_SHORT,
      'The move starts sooner than the notice owed.',
    );
  }
  return ok({
    ...subscription,
    pending: {
      ...subscription.pending,
      priceBook: { id: to.id, version: to.version, from: iso(from) },
    },
  });
};

/**
 * Cancelling: the subscription keeps everything until its period ends,
 * with no refund, and is not renewed. Cancelling twice changes nothing.
 * `resume` undoes it while the period runs.
 */
export const planCancel = (input: {
  subscription: Subscription;
  resume?: boolean;
}): Result<Subscription> =>
  ok({ ...input.subscription, cancelled: input.resume !== true });
