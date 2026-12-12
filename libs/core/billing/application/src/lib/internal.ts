import type { ProductKey } from '@hk/contracts/product-manifest';
import {
  cancelCharge,
  type Period,
  type PriceBook,
  type Subscription,
} from '@hk/core/billing/domain';
import { Decimal, DomainError, type Result } from '@hk/platform/universal';
import type {
  BusinessScope,
  ChargeRepository,
  CreditLedger,
  StoredCharge,
  StoredSubscription,
  SubscriptionClaims,
  SubscriptionRepository,
} from './ports';

/**
 * Steps that charging and changes share (ADR 0050, ADR 0051). Not exported
 * from the lib. Each runs inside a tenant unit of work.
 */

export const valueOf = <T>(result: Result<T>): T => {
  if (!result.ok) throw result.error;
  return result.value;
};

/**
 * What was read before a unit of work no longer stands (ADR 0102): the
 * change is refused, and whoever asked looks again.
 */
export const changedMeanwhile = (): DomainError =>
  new DomainError(
    'BILLING_CHANGED_MEANWHILE',
    'This was changed meanwhile. Load it again.',
    { kind: 'conflict' },
  );

/** Cancels an open charge, and gives back the credit it had used. */
export const cancelStoredCharge = async (
  ports: {
    charges: ChargeRepository;
    credit: CreditLedger;
    newId: () => string;
  },
  stored: StoredCharge,
  at: string,
): Promise<void> => {
  const cancelled = valueOf(cancelCharge({ charge: stored.charge }));
  await ports.charges.saveCharge(cancelled.charge, stored.charge.status);
  if (Decimal.from(cancelled.creditReturned).isPositive()) {
    await ports.credit.addEntry({
      id: ports.newId(),
      currency: stored.charge.currency,
      amount: cancelled.creditReturned,
      reason: 'credit_returned',
      chargeId: stored.charge.id,
      paymentId: null,
      at,
    });
  }
};

/** What a paid subscription gives for a period: `core` and each product. */
export const claimItemsOf = (
  book: PriceBook,
  products: readonly ProductKey[],
  period: Period,
) => [
  { product: 'core', included: book.base.included, ...period },
  ...products.map((product) => ({
    product,
    included: book.products[product]?.included ?? {},
    ...period,
  })),
];

/**
 * Saves a subscription whose products changed while its period runs, and
 * writes its claims again for that period.
 */
export const giveWithinPeriod = async (
  ports: { subscriptions: SubscriptionRepository; claims: SubscriptionClaims },
  scope: BusinessScope,
  stored: StoredSubscription,
  subscription: Subscription,
  book: PriceBook,
  period: Period,
): Promise<StoredSubscription> => {
  const saved = await ports.subscriptions.saveSubscription({
    ...stored,
    subscription,
  });
  await ports.claims.setSubscription({
    scope,
    items: claimItemsOf(book, subscription.products, period),
  });
  return saved;
};
