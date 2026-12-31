import type { ProductKey } from '@hk/contracts/product-manifest';
import {
  chargeExpiryOf,
  issueCharge,
  planAddition,
  planCancel,
  planCycleSwitch,
  planPriceMove,
  planRemoval,
  type BillingCycle,
  type Collection,
  type PriceBook,
  type Subscription,
} from '@hk/core/billing/domain';
import {
  Decimal,
  DomainError,
  type DomainErrorKind,
} from '@hk/platform/universal';
import { BILLING_PERMISSIONS, BILLING_STAFF_PERMISSIONS } from './billing';
import type { ChargingService } from './charging';
import {
  cancelStoredCharge,
  changedMeanwhile,
  giveWithinPeriod,
  valueOf,
} from './internal';
import type {
  Actor,
  BillingAudit,
  BillingClock,
  BillingPolicyReader,
  BillingUnitOfWork,
  BusinessProfiles,
  BusinessScope,
  ChargeRepository,
  ChargeTaxRates,
  CreditLedger,
  PriceBookStore,
  RenewalNotes,
  StaffActor,
  StoredCharge,
  StoredSubscription,
  SubscriptionClaims,
  SubscriptionRepository,
  TaxStandingStore,
  TrialStarter,
  UsageReader,
} from './ports';
import { taxOfCharge } from './tax-of-charge';

/**
 * Billing's use cases, part 3 (ADR 0051): changing a subscription. Adding
 * and removing products, switching between monthly and yearly, cancelling
 * and resuming, and HK moving a subscription to new prices. ⚑ Money path.
 *
 * The rules were fixed, with their tests, before this code: see
 * changes.failure.spec.ts.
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
  /**
   * When each business is next looked at by the renewals scheduler
   * (ADR 0077): every use case that changes a business notes it.
   */
  renewals: RenewalNotes;
  /**
   * HK's standings for tax, and the packs' rates (ADR 0128). Without both,
   * no charge carries tax.
   */
  taxStandings?: TaxStandingStore;
  taxRates?: ChargeTaxRates;
  /** A business's country and tax number, for the tax on an addition. */
  profiles?: BusinessProfiles;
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
   *   issued for the days left, payable until the period ends or the
   *   next one is paid for, with the
   *   products on its terms; the subscription is not changed. It uses
   *   credit first: covered in full, it is paid at once and the products
   *   are given at once. `confirmPayment` gives them otherwise.
   * - An open addition charge is cancelled, its credit given back, and
   *   the new one is for its products and these together.
   * - When the days left cost nothing, the products are given at once,
   *   with no charge, and those of an open addition with them: it is
   *   cancelled (ADR 0102).
   * - Refused with BILLING_CHANGED_MEANWHILE, and nothing written, when the
   *   subscription or the open addition changed since it was read
   *   (ADR 0102).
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
    /** The step-up that confirmed it, for the audit trail (ADR 0103). */
    stepUpId?: string;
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

const DAY_MS = 86_400_000;

const failure = (
  code: string,
  message: string,
  kind: DomainErrorKind,
): DomainError => new DomainError(code, message, { kind });

export const createChanges = (options: ChangesOptions): ChangesService => {
  const {
    priceBooks,
    subscriptions,
    charges,
    credit,
    claims,
    usage,
    trials,
    policy,
    charging,
    unitOfWork,
    clock,
    newId,
    audit,
    renewals,
    taxStandings,
    taxRates,
    profiles,
  } = options;
  const chargePorts = { charges, credit, newId };

  const need = (actor: Actor): void => {
    if (
      !actor.isOwner &&
      !actor.permissions.includes(BILLING_PERMISSIONS.manage)
    ) {
      throw failure(
        CHANGE_ERRORS.ACCESS_DENIED,
        'You do not have access to do this.',
        'forbidden',
      );
    }
  };

  const bookOf = async (id: string): Promise<PriceBook> => {
    const book = await unitOfWork.system(() => priceBooks.findBook(id));
    if (!book) {
      throw failure(
        CHANGE_ERRORS.PRICE_BOOK_NOT_FOUND,
        'The price book was not found.',
        'not-found',
      );
    }
    return book;
  };

  const storedOf = async (
    scope: BusinessScope,
  ): Promise<StoredSubscription> => {
    const stored = await unitOfWork.tenant(scope, () =>
      subscriptions.getSubscription(),
    );
    if (!stored) {
      throw failure(
        CHANGE_ERRORS.SUBSCRIPTION_NOT_FOUND,
        'The business has no subscription.',
        'not-found',
      );
    }
    return stored;
  };

  const same = (a: Subscription, b: Subscription): boolean =>
    JSON.stringify(a) === JSON.stringify(b);

  /** Cancels the open charge for a period; returns who was to start its payment. Inside a unit of work. */
  const cancelPeriodCharge = async (
    now: string,
  ): Promise<Collection | null> => {
    const open = await charges.findOpenCharge();
    if (!open) return null;
    await cancelStoredCharge(chargePorts, open, now);
    return open.charge.collection;
  };

  /**
   * Saves a changed subscription. With `replace`, the open charge for a
   * period is cancelled in the same unit of work, and issued again after it.
   */
  const apply = async (input: {
    scope: BusinessScope;
    stored: StoredSubscription;
    next: Subscription;
    actorId: string;
    actorType: 'user' | 'staff';
    details: Record<string, string>;
    replace: 'reissue' | 'cancel-all' | 'none';
    /** More to do in the unit of work, before the subscription is saved. */
    first?: () => Promise<void>;
    /** Saves the subscription itself, when more goes with it. */
    save?: () => Promise<StoredSubscription>;
  }): Promise<SubscriptionChange> => {
    const { scope, stored, next } = input;
    if (same(stored.subscription, next)) {
      return { subscription: stored, addition: null, periodCharge: null };
    }
    const now = clock.now();
    const done = await unitOfWork.tenant(scope, async () => {
      await renewals.noteDue(scope, now);
      await input.first?.();
      const saved = input.save
        ? await input.save()
        : await subscriptions.saveSubscription({
            ...stored,
            subscription: next,
          });
      const collection =
        input.replace === 'none' ? null : await cancelPeriodCharge(now);
      if (input.replace === 'cancel-all') {
        const addition = await charges.findOpenAddition();
        if (addition) await cancelStoredCharge(chargePorts, addition, now);
      }
      await audit?.record({
        scope,
        actorId: input.actorId,
        actorType: input.actorType,
        action: 'update',
        entityType: 'core.subscription',
        entityId: next.id,
        details: input.details,
      });
      return { saved, collection };
    });
    const periodCharge =
      input.replace === 'reissue' && done.collection
        ? await charging.issuePeriodCharge({
            scope,
            collection: done.collection,
          })
        : null;
    return { subscription: done.saved, addition: null, periodCharge };
  };

  return {
    addProducts: async ({ scope, actor, products, collection = 'manual' }) => {
      need(actor);
      const stored = await storedOf(scope);
      const { subscription } = stored;
      const now = clock.now();
      const book = await bookOf(subscription.priceBookId);
      const counts = await usage.counts(scope);
      const settings = await policy.policy();
      const { period } = subscription;
      const running =
        period !== null &&
        new Date(now).getTime() < new Date(period.endsAt).getTime();

      // An addition already asked for and not yet paid is asked for again, with these.
      const waiting = running
        ? await unitOfWork.tenant(scope, () => charges.findOpenAddition())
        : null;
      const has = new Set<ProductKey>(subscription.products);
      const wanted = [
        ...new Set([
          ...(waiting?.terms.products.filter((product) => !has.has(product)) ??
            []),
          ...products,
        ]),
      ];
      // Using more is not charged here: the same usage on both sides.
      const plan = valueOf(
        planAddition({
          subscription,
          addProducts: wanted,
          usageBefore: counts,
          usageAfter: counts,
          at: now,
          book,
        }),
      );
      const details = { change: 'add_products', products: products.join(',') };

      if (!running || !period) {
        // On trial, or its period has ended: on the subscription now, and on its next charge.
        const trialEnds =
          stored.trialEndsAt === null
            ? 0
            : new Date(stored.trialEndsAt).getTime();
        const daysLeft = Math.ceil(
          (trialEnds - new Date(now).getTime()) / DAY_MS,
        );
        return apply({
          scope,
          stored,
          next: plan.subscription,
          actorId: actor.userId,
          actorType: 'user',
          details,
          replace: 'reissue',
          first: async () => {
            if (daysLeft <= 0) return;
            for (const product of wanted) {
              await trials.startTrial({
                scope,
                product,
                days: daysLeft,
                included: book.products[product]?.included ?? {},
              });
            }
          },
        });
      }

      if (Decimal.from(plan.charge).isZero()) {
        // The days left cost nothing: given at once.
        return apply({
          scope,
          stored,
          next: plan.subscription,
          actorId: actor.userId,
          actorType: 'user',
          details,
          replace: 'reissue',
          // Its products are given with these: it is not to be paid.
          first: async () => {
            const open = await charges.findOpenAddition();
            if (open?.charge.id !== waiting?.charge.id)
              throw changedMeanwhile();
            if (open) await cancelStoredCharge(chargePorts, open, now);
          },
          save: () =>
            giveWithinPeriod(
              { subscriptions, claims },
              scope,
              stored,
              plan.subscription,
              book,
              period,
            ),
        });
      }

      const expiresAt = valueOf(
        chargeExpiryOf({
          kind: 'addition',
          issuedAt: now,
          previousEndsAt: null,
          periodEndsAt: period.endsAt,
          policy: settings,
        }),
      );
      const done = await unitOfWork.tenant(scope, async () => {
        await renewals.noteDue(scope, now);
        // The note is held: what is read now stands until this is done.
        const standing = await subscriptions.getSubscription();
        const open = await charges.findOpenAddition();
        if (
          standing?.version !== stored.version ||
          open?.charge.id !== waiting?.charge.id
        ) {
          throw changedMeanwhile();
        }
        if (open) await cancelStoredCharge(chargePorts, open, now);
        // The tax of HK's standing in the business's country (ADR 0128).
        const profile = await profiles?.profileOf(scope);
        const tax = profile
          ? await taxOfCharge(
              { taxStandings, taxRates },
              {
                country: profile.country,
                timeZone: profile.timeZone,
                hasTaxNumber: profile.hasTaxNumber ?? false,
                currency: book.currency,
                net: plan.charge,
                issuedAt: now,
              },
            )
          : null;
        const issued = valueOf(
          issueCharge({
            id: newId(),
            kind: 'addition',
            currency: book.currency,
            amount: plan.charge,
            tax,
            credit: await credit.balance(book.currency),
            collection,
            issuedAt: now,
            expiresAt,
          }),
        );
        const addition: StoredCharge = {
          charge: issued.charge,
          terms: {
            priceBookId: book.id,
            priceBookVersion: book.version,
            products: plan.subscription.products,
            cycle: subscription.cycle,
            usage: counts,
            quote: plan.after,
          },
        };
        await charges.insertCharge(addition);
        if (Decimal.from(issued.charge.creditApplied).isPositive()) {
          await credit.addEntry({
            id: newId(),
            currency: book.currency,
            amount: Decimal.from(issued.charge.creditApplied)
              .negated()
              .toString(),
            reason: 'credit_applied',
            chargeId: issued.charge.id,
            paymentId: null,
            at: now,
          });
        }
        // A product that was to be removed and is asked for again is kept: that costs nothing.
        const kept: Subscription = {
          ...subscription,
          pending: plan.subscription.pending,
        };
        let saved = same(kept, subscription)
          ? stored
          : await subscriptions.saveSubscription({
              ...stored,
              subscription: kept,
            });
        let replaced: Collection | null = null;
        if (issued.charge.status === 'PAID') {
          // Covered by credit: given now.
          saved = await giveWithinPeriod(
            { subscriptions, claims },
            scope,
            saved,
            plan.subscription,
            book,
            period,
          );
          replaced = await cancelPeriodCharge(now);
        }
        await audit?.record({
          scope,
          actorId: actor.userId,
          actorType: 'user',
          action: 'create',
          entityType: 'core.charge',
          entityId: issued.charge.id,
          details: {
            kind: 'addition',
            collection,
            status: issued.charge.status,
            products: products.join(','),
          },
        });
        return { saved, addition, replaced };
      });
      const periodCharge = done.replaced
        ? await charging.issuePeriodCharge({ scope, collection: done.replaced })
        : null;
      return {
        subscription: done.saved,
        addition: done.addition,
        periodCharge,
      };
    },

    removeProducts: async ({ scope, actor, products }) => {
      need(actor);
      const stored = await storedOf(scope);
      return apply({
        scope,
        stored,
        next: valueOf(
          planRemoval({
            subscription: stored.subscription,
            removeProducts: products,
          }),
        ),
        actorId: actor.userId,
        actorType: 'user',
        details: { change: 'remove_products', products: products.join(',') },
        replace: 'reissue',
      });
    },

    switchCycle: async ({ scope, actor, cycle }) => {
      need(actor);
      const stored = await storedOf(scope);
      return apply({
        scope,
        stored,
        next: valueOf(
          planCycleSwitch({ subscription: stored.subscription, cycle }),
        ),
        actorId: actor.userId,
        actorType: 'user',
        details: { change: 'switch_cycle', cycle },
        replace: 'reissue',
      });
    },

    cancelSubscription: async ({ scope, actor, stepUpId }) => {
      need(actor);
      const stored = await storedOf(scope);
      return apply({
        scope,
        stored,
        next: valueOf(planCancel({ subscription: stored.subscription })),
        actorId: actor.userId,
        actorType: 'user',
        details: {
          change: 'cancel',
          ...(stepUpId === undefined ? {} : { stepUpId }),
        },
        replace: 'cancel-all',
      });
    },

    resumeSubscription: async ({ scope, actor }) => {
      need(actor);
      const stored = await storedOf(scope);
      return apply({
        scope,
        stored,
        next: valueOf(
          planCancel({ subscription: stored.subscription, resume: true }),
        ),
        actorId: actor.userId,
        actorType: 'user',
        details: { change: 'resume' },
        replace: 'none',
      });
    },

    movePrices: async ({ staff, scope, priceBookId, from }) => {
      if (!staff.permissions.includes(BILLING_STAFF_PERMISSIONS.priceBooks)) {
        throw failure(
          CHANGE_ERRORS.ACCESS_DENIED,
          'You do not have access to do this.',
          'forbidden',
        );
      }
      const stored = await storedOf(scope);
      const held = await bookOf(stored.subscription.priceBookId);
      const to = await bookOf(priceBookId);
      const settings = await policy.policy();
      return apply({
        scope,
        stored,
        next: valueOf(
          planPriceMove({
            subscription: stored.subscription,
            held,
            to,
            from,
            now: clock.now(),
            policy: settings,
          }),
        ),
        actorId: staff.staffId,
        actorType: 'staff',
        details: { change: 'move_prices', priceBookId, from },
        replace: 'none',
      });
    },
  };
};
