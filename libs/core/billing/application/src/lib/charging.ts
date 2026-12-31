import {
  chargeAt,
  chargeExpiryOf,
  issueCharge,
  nextRenewalCheck,
  planRenewal,
  renewalIssueAt,
  settleCharge,
  timingOf,
  type ChargeKind,
  type Collection,
  type PriceBook,
  type Subscription,
} from '@hk/core/billing/domain';
import {
  cancelStoredCharge,
  claimItemsOf,
  giveWithinPeriod,
  changedMeanwhile,
} from './internal';
import {
  Decimal,
  DomainError,
  type DomainErrorKind,
  type Result,
} from '@hk/platform/universal';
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
  UsageReader,
} from './ports';
import { taxOfCharge } from './tax-of-charge';

/**
 * Billing's use cases, part 2 (ADR 0050): issuing a charge for a period,
 * and what a confirmed payment does. ⚑ Money path: this is where a
 * payment becomes access.
 *
 * The rules were fixed, with their tests, before this code: see
 * charging.failure.spec.ts.
 */
export const CHARGING_USE_CASES = {
  issuePeriodCharge: {
    name: 'core.billing.issue_period_charge',
    offline: false,
  },
  confirmPayment: { name: 'core.billing.confirm_payment', offline: false },
  sweepCharges: { name: 'core.billing.sweep_charges', offline: false },
  renewDue: { name: 'core.billing.renew_due', offline: false },
  getAccount: { name: 'core.billing.get_account', offline: false },
} as const;

export const CHARGING_ERRORS = {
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
}

/** What one look of the renewals scheduler did (ADR 0077). */
export interface RenewalOutcome {
  /** The open charges it expired, their credit given back. */
  expired: readonly StoredCharge[];
  /** The renewal charge it issued, if it issued one. */
  issued: StoredCharge | null;
  /** When the business is next to be looked at; null when nothing is coming. */
  nextDueAt: string | null;
  /** False when the note was changed while it looked: it is kept, and looked at again. */
  rescheduled: boolean;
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
  /** The charge for a period waiting to be paid, if any. */
  openCharge: StoredCharge | null;
  /** The charge for added products waiting to be paid, if any (ADR 0051). */
  openAddition: StoredCharge | null;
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
   * - Refused with BILLING_CHANGED_MEANWHILE, and nothing written, when the
   *   subscription changed since it was read (ADR 0102).
   * - Rejects with BILLING_SUBSCRIPTION_NOT_FOUND, and as `planRenewal`
   *   refuses (a cancelled subscription within its grace).
   */
  issuePeriodCharge(input: {
    scope: BusinessScope;
    /**
     * The person who asks, who needs `billing:manage` and is named in the
     * audit trail. Left out when HK asks, or billing itself.
     */
    actor?: Actor;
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
   * - A charge for a period that is paid, by money or by credit, cancels an
   *   open addition, which was for the days left of the period before, and
   *   gives its credit back (ADR 0102).
   * - Everything is one unit of work: the charge, the subscription, the
   *   claims, the credit and the payment's record are all written, or none
   *   is, so that a confirmation that fails can be sent again.
   * - An `addition` charge that is paid (ADR 0051) gives the business the
   *   products on it for the rest of its period: the subscription gets
   *   them, its period does not move, and its claims are written again for
   *   that period. An open charge for the next period is then cancelled,
   *   its credit given back, and issued again with them.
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
   * Expires the business's open charges when their time has passed, and
   * gives back the credit they had used. Returns the charge for a period
   * it expired; else the addition it expired; else null.
   */
  sweepCharges(input: { scope: BusinessScope }): Promise<StoredCharge | null>;

  /**
   * HK's renewals scheduler looks at a business it took a note of
   * (ADR 0077). Reads the price books, the usage and the business's time
   * zone first, then, in one unit of work of the business:
   *
   * - expires each open charge whose expiry, and the margin after it, have
   *   passed, as `nextRenewalCheck` says, and gives back the credit it had
   *   used;
   * - issues the renewal charge when `nextRenewalCheck` says so, as
   *   `issuePeriodCharge` issues it, `manual` until core/payments: paid at
   *   once, with its period given, when credit covers it;
   * - issues nothing else: a restart after the grace, and the first charge
   *   of a trial, are the owner's to ask for;
   * - saves the note's next time, or removes it, unless the note changed
   *   meanwhile.
   *
   * Should anything fail, nothing it did is kept, and the note stays due
   * when its lease ends.
   */
  renewDue(input: { note: RenewalNote }): Promise<RenewalOutcome>;

  /** What the business owes and has. Needs `billing:view`. */
  getAccount(input: {
    scope: BusinessScope;
    actor: Actor;
  }): Promise<BillingAccount>;
}

const failure = (
  code: string,
  message: string,
  kind: DomainErrorKind,
): DomainError => new DomainError(code, message, { kind });

const valueOf = <T>(result: Result<T>): T => {
  if (!result.ok) throw result.error;
  return result.value;
};

export const createCharging = (options: ChargingOptions): ChargingService => {
  const {
    priceBooks,
    subscriptions,
    charges,
    credit,
    payments,
    claims,
    profiles,
    usage,
    policy,
    unitOfWork,
    clock,
    newId,
    audit,
    renewals,
    taxStandings,
    taxRates,
  } = options;

  const bookOf = async (id: string): Promise<PriceBook> => {
    const book = await unitOfWork.system(() => priceBooks.findBook(id));
    if (!book) {
      throw failure(
        'BILLING_PRICE_BOOK_NOT_FOUND',
        'The price book was not found.',
        'not-found',
      );
    }
    return book;
  };

  /** The book a new start is priced from: the tenant's negotiated one, else the public one. */
  const currentBook = (country: string, tenantId: string): Promise<PriceBook> =>
    unitOfWork.system(async () => {
      const book =
        (await priceBooks.latestBook(country, tenantId)) ??
        (await priceBooks.latestBook(country, null));
      if (!book) {
        throw failure(
          'BILLING_PRICE_BOOK_NOT_FOUND',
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
        'BILLING_BUSINESS_NOT_FOUND',
        'There is no such business.',
        'not-found',
      );
    }
    return profile;
  };

  /** Expires a charge whose time has passed, and gives back the credit it had used. Inside a tenant unit of work. */
  const expireIfDue = async (
    stored: StoredCharge,
    now: string,
  ): Promise<StoredCharge | null> => {
    const stands = valueOf(chargeAt({ charge: stored.charge, now }));
    if (stands.charge.status === stored.charge.status) return null;
    await charges.saveCharge(stands.charge, stored.charge.status);
    if (Decimal.from(stands.creditReturned).isPositive()) {
      await credit.addEntry({
        id: newId(),
        currency: stored.charge.currency,
        amount: stands.creditReturned,
        reason: 'credit_returned',
        chargeId: stored.charge.id,
        paymentId: null,
        at: now,
      });
    }
    return { ...stored, charge: stands.charge };
  };

  /**
   * Gives a paid charge's terms to the subscription, with its period counted
   * from `paidAt`, and writes its claims. Inside a tenant unit of work.
   */
  const give = async (
    scope: BusinessScope,
    stored: StoredSubscription,
    paid: StoredCharge,
    paidAt: string,
    book: PriceBook,
    timeZone: string,
    graceDays: number,
  ): Promise<StoredSubscription> => {
    const { terms } = paid;
    const before = stored.subscription;
    // The charge's own terms, as issued: nothing is worked out again but the period.
    const asIssued: Subscription = {
      ...before,
      priceBookId: terms.priceBookId,
      priceBookVersion: terms.priceBookVersion,
      products: terms.products,
      cycle: terms.cycle,
      pending: { removeProducts: [], cycle: null, priceBook: null },
      cancelled: false,
    };
    const plan = valueOf(
      planRenewal({
        subscription: asIssued,
        trialEndsAt: stored.trialEndsAt,
        paidAt,
        held: book,
        current: book,
        usage: terms.usage,
        policy: { graceDays, priceMoveNoticeDays: 0 },
        timeZone,
      }),
    );
    // What was asked after the charge was issued stays pending.
    const kept = new Set(terms.products);
    const move = before.pending.priceBook;
    const subscription: Subscription = {
      ...plan.subscription,
      pending: {
        removeProducts: before.pending.removeProducts.filter((product) =>
          kept.has(product),
        ),
        cycle:
          before.pending.cycle === terms.cycle ? null : before.pending.cycle,
        priceBook: move && move.id === terms.priceBookId ? null : move,
      },
    };
    const saved = await subscriptions.saveSubscription({
      ...stored,
      subscription,
    });
    // An open addition was for the days left of the period before (ADR 0102).
    const addition = await charges.findOpenAddition();
    if (addition) {
      await cancelStoredCharge(
        { charges, credit, newId },
        addition,
        clock.now(),
      );
    }
    const period = subscription.period;
    if (period) {
      await claims.setSubscription({
        scope,
        items: claimItemsOf(book, terms.products, period),
      });
    }
    return saved;
  };

  const issuePeriodCharge: ChargingService['issuePeriodCharge'] = async ({
    scope,
    actor,
    collection = 'manual',
  }) => {
    if (
      actor &&
      !actor.isOwner &&
      !actor.permissions.includes('billing:manage')
    ) {
      throw failure(
        CHARGING_ERRORS.ACCESS_DENIED,
        'You do not have access to do this.',
        'forbidden',
      );
    }
    const profile = await profileOf(scope);
    const settings = await policy.policy();
    const now = clock.now();
    const stored = await unitOfWork.tenant(scope, () =>
      subscriptions.getSubscription(),
    );
    if (!stored) {
      throw failure(
        CHARGING_ERRORS.SUBSCRIPTION_NOT_FOUND,
        'The business has no subscription.',
        'not-found',
      );
    }
    const { subscription } = stored;
    const held = await bookOf(subscription.priceBookId);
    const current = await currentBook(profile.country, scope.tenantId);
    const counts = await usage.counts(scope);

    return unitOfWork.tenant(scope, async () => {
      await renewals.noteDue(scope, now);
      const open = await charges.findOpenCharge();
      if (open && !(await expireIfDue(open, now))) return open;
      // The note is held: what is read now stands until this is done.
      const standing = await subscriptions.getSubscription();
      if (standing?.version !== stored.version) throw changedMeanwhile();

      const previousEndsAt = subscription.period?.endsAt ?? stored.trialEndsAt;
      const timing = valueOf(
        timingOf({
          previousEndsAt,
          paidAt: now,
          graceDays: settings.graceDays,
        }),
      );
      const kind: ChargeKind =
        timing.kind === 'renewal'
          ? 'renewal'
          : previousEndsAt === null
            ? 'first'
            : 'restart';
      if (kind === 'renewal' && subscription.period) {
        const from = valueOf(
          renewalIssueAt({
            periodEndsAt: subscription.period.endsAt,
            renewalLeadDays: settings.renewalLeadDays,
          }),
        );
        if (new Date(now).getTime() < new Date(from).getTime()) {
          throw failure(
            CHARGING_ERRORS.CHARGE_TOO_EARLY,
            'The renewal charge is not issued yet.',
            'conflict',
          );
        }
      }
      return (
        await issueInside({
          scope,
          stored,
          kind,
          previousEndsAt,
          collection,
          now,
          settings,
          timeZone: profile.timeZone,
          country: profile.country,
          hasTaxNumber: profile.hasTaxNumber ?? false,
          held,
          current,
          counts,
          actorId: actor?.userId ?? null,
        })
      ).charge;
    });
  };

  /**
   * Issues the charge for the next period, inside the business's unit of
   * work: what `issuePeriodCharge` and `renewDue` both issue. Returns the
   * subscription as it stands after, with its next period when credit paid
   * the charge in full.
   */
  const issueInside = async (input: {
    scope: BusinessScope;
    stored: StoredSubscription;
    kind: ChargeKind;
    previousEndsAt: string | null;
    collection: Collection;
    now: string;
    settings: Awaited<ReturnType<BillingPolicyReader['policy']>>;
    timeZone: string;
    /** The business's country, and whether it has a tax number (ADR 0128). */
    country: string;
    hasTaxNumber: boolean;
    held: PriceBook;
    current: PriceBook;
    counts: Awaited<ReturnType<UsageReader['counts']>>;
    actorId: string | null;
  }): Promise<{ charge: StoredCharge; subscription: StoredSubscription }> => {
    const {
      scope,
      stored,
      kind,
      previousEndsAt,
      collection,
      now,
      settings,
      timeZone,
      country,
      hasTaxNumber,
      held,
      current,
      counts,
      actorId,
    } = input;
    const { subscription } = stored;
    const plan = valueOf(
      planRenewal({
        subscription,
        trialEndsAt: stored.trialEndsAt,
        paidAt: now,
        held,
        current,
        usage: counts,
        policy: settings,
        timeZone,
      }),
    );
    const book = plan.priceBook.id === held.id ? held : current;
    const expiresAt = valueOf(
      chargeExpiryOf({
        kind,
        issuedAt: now,
        previousEndsAt,
        periodEndsAt: null,
        policy: settings,
      }),
    );
    const tax = await taxOfCharge(
      { taxStandings, taxRates },
      {
        country,
        timeZone,
        hasTaxNumber,
        currency: book.currency,
        net: plan.quote.total,
        issuedAt: now,
      },
    );
    const issued = valueOf(
      issueCharge({
        id: newId(),
        kind,
        currency: book.currency,
        amount: plan.quote.total,
        tax,
        credit: await credit.balance(book.currency),
        collection,
        issuedAt: now,
        expiresAt,
      }),
    );
    const charge: StoredCharge = {
      charge: issued.charge,
      terms: {
        priceBookId: book.id,
        priceBookVersion: book.version,
        products: plan.subscription.products,
        cycle: plan.subscription.cycle,
        usage: counts,
        quote: plan.quote,
      },
    };
    await charges.insertCharge(charge);
    if (Decimal.from(issued.charge.creditApplied).isPositive()) {
      await credit.addEntry({
        id: newId(),
        currency: book.currency,
        amount: Decimal.from(issued.charge.creditApplied).negated().toString(),
        reason: 'credit_applied',
        chargeId: issued.charge.id,
        paymentId: null,
        at: now,
      });
    }
    // Covered by credit: what it gives is given now.
    let saved = stored;
    if (issued.charge.status === 'PAID') {
      saved = await give(
        scope,
        stored,
        charge,
        now,
        book,
        timeZone,
        settings.graceDays,
      );
    }
    await audit?.record({
      scope,
      actorId,
      actorType: actorId === null ? 'system' : 'user',
      action: 'create',
      entityType: 'core.charge',
      entityId: issued.charge.id,
      details: { kind, collection, status: issued.charge.status },
    });
    return { charge, subscription: saved };
  };

  return {
    issuePeriodCharge,

    renewDue: async ({ note }) => {
      const scope = { tenantId: note.tenantId, businessId: note.businessId };
      const settings = await policy.policy();
      const now = clock.now();
      const found = await unitOfWork.tenant(scope, () =>
        subscriptions.getSubscription(),
      );
      if (!found) {
        const rescheduled = await unitOfWork.tenant(scope, () =>
          renewals.reschedule(note, null),
        );
        return { expired: [], issued: null, nextDueAt: null, rescheduled };
      }
      const profile = await profileOf(scope);
      const held = await bookOf(found.subscription.priceBookId);
      const current = await currentBook(profile.country, scope.tenantId);
      const counts = await usage.counts(scope);
      const rules = {
        graceDays: settings.graceDays,
        renewalLeadDays: settings.renewalLeadDays,
        expiryMarginHours: settings.expiryMarginHours,
      };
      return unitOfWork.tenant(scope, async () => {
        let stored = (await subscriptions.getSubscription()) ?? found;
        const open = [
          await charges.findOpenCharge(),
          await charges.findOpenAddition(),
        ].filter((each): each is StoredCharge => each !== null);
        const factsOf = (charged: readonly StoredCharge[]) => ({
          period: stored.subscription.period,
          cancelled: stored.subscription.cancelled,
          openCharges: charged.map(({ charge }) => ({
            id: charge.id,
            kind: charge.kind,
            expiresAt: charge.expiresAt,
          })),
          now,
          policy: rules,
        });
        const check = valueOf(nextRenewalCheck(factsOf(open)));
        const expired: StoredCharge[] = [];
        for (const each of open) {
          if (!check.expire.includes(each.charge.id)) continue;
          const done = await expireIfDue(each, now);
          if (done) expired.push(done);
        }
        let left = open.filter(
          (each) => !check.expire.includes(each.charge.id),
        );
        let issued: StoredCharge | null = null;
        if (check.issueRenewal && stored.subscription.period) {
          const made = await issueInside({
            scope,
            stored,
            kind: 'renewal',
            previousEndsAt: stored.subscription.period.endsAt,
            collection: 'manual',
            now,
            settings,
            timeZone: profile.timeZone,
            country: profile.country,
            hasTaxNumber: profile.hasTaxNumber ?? false,
            held,
            current,
            counts,
            actorId: null,
          });
          issued = made.charge;
          stored = made.subscription;
          if (issued.charge.status === 'OPEN') left = [...left, issued];
        }
        const next = valueOf(nextRenewalCheck(factsOf(left)));
        const rescheduled = await renewals.reschedule(note, next.nextAt);
        return { expired, issued, nextDueAt: next.nextAt, rescheduled };
      });
    },

    confirmPayment: async (input) => {
      const { scope } = input;
      const profile = await profileOf(scope);
      const settings = await policy.policy();

      // One payment is counted once.
      const seen = await unitOfWork.tenant(scope, async () => {
        const record = await payments.findPayment(input.paymentId);
        return record
          ? { record, stored: await subscriptions.getSubscription() }
          : null;
      });
      if (seen) {
        if (
          seen.record.chargeId !== input.chargeId ||
          seen.record.amount !== input.amount ||
          seen.record.currency !== input.currency
        ) {
          throw failure(
            CHARGING_ERRORS.PAYMENT_MISMATCH,
            'This payment was confirmed before, for something else.',
            'conflict',
          );
        }
        if (!seen.stored) {
          throw failure(
            CHARGING_ERRORS.SUBSCRIPTION_NOT_FOUND,
            'The business has no subscription.',
            'not-found',
          );
        }
        return {
          record: seen.record,
          replayed: true,
          subscription: seen.stored,
        };
      }

      const found = await unitOfWork.tenant(scope, () =>
        charges.findCharge(input.chargeId),
      );
      if (!found) {
        throw failure(
          CHARGING_ERRORS.CHARGE_NOT_FOUND,
          'The charge was not found.',
          'not-found',
        );
      }
      const book = await bookOf(found.terms.priceBookId);

      // Who was to start the payment of a charge for a period that was replaced.
      const replaced: { collection: Collection | null } = { collection: null };
      const confirmed = await unitOfWork.tenant(scope, async () => {
        await renewals.noteDue(scope, clock.now());
        const stored = await subscriptions.getSubscription();
        const paid = await charges.findCharge(input.chargeId);
        if (!stored || !paid) {
          throw failure(
            CHARGING_ERRORS.SUBSCRIPTION_NOT_FOUND,
            'The business has no subscription.',
            'not-found',
          );
        }
        const settlement = valueOf(
          settleCharge({
            charge: paid.charge,
            payment: {
              amount: input.amount,
              currency: input.currency,
              receivedAt: input.receivedAt,
            },
          }),
        );
        await charges.saveCharge(settlement.charge, paid.charge.status);
        let subscription = stored;
        const { period } = stored.subscription;
        if (
          settlement.outcome === 'paid' &&
          paid.charge.kind === 'addition' &&
          period
        ) {
          // The products, for the rest of the period: it does not move.
          subscription = await giveWithinPeriod(
            { subscriptions, claims },
            scope,
            stored,
            { ...stored.subscription, products: paid.terms.products },
            book,
            period,
          );
          // The charge for the next period no longer matches: replaced.
          const open = await charges.findOpenCharge();
          if (open) {
            await cancelStoredCharge(
              { charges, credit, newId },
              open,
              clock.now(),
            );
            replaced.collection = open.charge.collection;
          }
        } else if (settlement.outcome === 'paid') {
          subscription = await give(
            scope,
            stored,
            { ...paid, charge: settlement.charge },
            settlement.charge.paidAt ?? input.receivedAt,
            book,
            profile.timeZone,
            settings.graceDays,
          );
        } else {
          // A charge found expired gives back the credit it had used, on its own line.
          const returned =
            settlement.reason === 'expired'
              ? Decimal.from(paid.charge.creditApplied)
              : Decimal.ZERO;
          if (returned.isPositive()) {
            await credit.addEntry({
              id: newId(),
              currency: paid.charge.currency,
              amount: returned.toString(),
              reason: 'credit_returned',
              chargeId: paid.charge.id,
              paymentId: null,
              at: clock.now(),
            });
          }
          await credit.addEntry({
            id: newId(),
            currency: paid.charge.currency,
            amount: Decimal.from(settlement.credit).minus(returned).toString(),
            reason: 'payment_credited',
            chargeId: paid.charge.id,
            paymentId: input.paymentId,
            at: clock.now(),
          });
        }
        const record: PaymentRecord = {
          paymentId: input.paymentId,
          chargeId: input.chargeId,
          amount: input.amount,
          currency: input.currency,
          receivedAt: input.receivedAt,
          outcome: settlement.outcome,
          reason: settlement.outcome === 'paid' ? null : settlement.reason,
        };
        await payments.insertPayment(record);
        await audit?.record({
          scope,
          actorId: null,
          actorType: 'system',
          action: 'create',
          entityType: 'core.payment',
          entityId: input.paymentId,
          details: {
            chargeId: input.chargeId,
            outcome: record.outcome,
            reason: record.reason,
          },
        });
        return { record, replayed: false, subscription };
      });
      if (replaced.collection) {
        await issuePeriodCharge({ scope, collection: replaced.collection });
      }
      return confirmed;
    },

    sweepCharges: ({ scope }) =>
      unitOfWork.tenant(scope, async () => {
        const now = clock.now();
        const open = await charges.findOpenCharge();
        const addition = await charges.findOpenAddition();
        const expired = open ? await expireIfDue(open, now) : null;
        const lapsed = addition ? await expireIfDue(addition, now) : null;
        return expired ?? lapsed;
      }),

    getAccount: async ({ scope, actor }) => {
      if (!actor.isOwner && !actor.permissions.includes('billing:view')) {
        throw failure(
          CHARGING_ERRORS.ACCESS_DENIED,
          'You do not have access to do this.',
          'forbidden',
        );
      }
      return unitOfWork.tenant(scope, async () => {
        const creditEntries = await credit.listEntries();
        const balances: Record<string, string> = {};
        for (const currency of new Set(
          creditEntries.map((entry) => entry.currency),
        )) {
          const balance = await credit.balance(currency);
          if (Decimal.from(balance).isPositive()) balances[currency] = balance;
        }
        return {
          subscription: await subscriptions.getSubscription(),
          openCharge: await charges.findOpenCharge(),
          openAddition: await charges.findOpenAddition(),
          credit: balances,
          charges: await charges.listCharges(),
          creditEntries,
        };
      });
    },
  };
};
