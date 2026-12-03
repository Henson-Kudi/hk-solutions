import type {
  BillingUnitOfWork,
  ChargeRepository,
  CreditLedger,
  PaymentLog,
  PriceBookStore,
  SubscriptionRepository,
} from '@hk/core/billing/application';
import {
  runWithTenantContext,
  withSystemTransaction,
  withTenantTransaction,
  type Database,
} from '@hk/platform/db';
import { DomainError } from '@hk/platform/universal';
import type { BillingTables } from './schema';

/**
 * Billing on PostgreSQL (ADR 0052). ⚑ Money path.
 *
 * Price books are HK's, read and written in a system transaction. A
 * business's subscription, charges, credit and payments go through
 * ScopedRepository inside a tenant transaction.
 *
 * The database itself keeps a business to one subscription, one open
 * charge for a period, one open addition, and one record of each payment:
 * of two requests at the same moment, one is refused.
 *
 * THESE REPOSITORIES ARE THE CONTRACT ONLY. Every method rejects with
 * BILLING_NOT_IMPLEMENTED until the implementation PR, which makes the
 * tests in pg-billing.spec.ts pass without changing them. The unit of work
 * is real: the tests of the tables use it.
 *
 * What a unique rule means when it refuses a row:
 * - a price book's id or version: BILLING_PRICE_BOOK_EXISTS;
 * - a business's second subscription: BILLING_SUBSCRIPTION_EXISTS;
 * - a second open charge for a period, or a second open addition:
 *   BILLING_CHANGED_MEANWHILE, since another request issued it first;
 * - a charge's, a credit line's or a payment's id: BILLING_FIELD_INVALID.
 */

const notImplemented = (): Promise<never> =>
  Promise.reject(
    new DomainError('BILLING_NOT_IMPLEMENTED', 'Not built yet.', {
      kind: 'invariant',
    }),
  );

export class PgPriceBookStore implements PriceBookStore {
  constructor(protected readonly tables: BillingTables) {}
  insertBook = notImplemented;
  findBook = notImplemented;
  latestBook = notImplemented;
}

export class PgSubscriptionRepository implements SubscriptionRepository {
  constructor(protected readonly tables: BillingTables) {}
  getSubscription = notImplemented;
  insertSubscription = notImplemented;
  /** Saved only when nobody else saved since it was read: BILLING_CHANGED_MEANWHILE otherwise. */
  saveSubscription = notImplemented;
}

export class PgChargeRepository implements ChargeRepository {
  constructor(protected readonly tables: BillingTables) {}
  insertCharge = notImplemented;
  findCharge = notImplemented;
  findOpenCharge = notImplemented;
  findOpenAddition = notImplemented;
  saveCharge = notImplemented;
  listCharges = notImplemented;
}

export class PgCreditLedger implements CreditLedger {
  constructor(protected readonly tables: BillingTables) {}
  balance = notImplemented;
  /**
   * One change at a time to a business's credit in a currency, so that two
   * that each fit cannot together take it below zero.
   */
  addEntry = notImplemented;
  /** Oldest first: by `at`, then in the order they were written. */
  listEntries = notImplemented;
}

export class PgPaymentLog implements PaymentLog {
  /** `newId` makes each record's row id: a UUID v7 generator in production. */
  constructor(
    protected readonly tables: BillingTables,
    protected readonly newId: () => string,
  ) {}
  findPayment = notImplemented;
  insertPayment = notImplemented;
}

/**
 * The billing unit of work on PostgreSQL. `tenant` sets the tenant context
 * and opens a tenant transaction (or joins the one open for the same
 * business); `system` opens a transaction with no tenant.
 */
export const createPgBillingUnitOfWork = (
  database: Database,
): BillingUnitOfWork => ({
  tenant: (scope, action) =>
    runWithTenantContext(
      { tenantId: scope.tenantId, businessId: scope.businessId },
      () => withTenantTransaction(database, action),
    ),
  system: (action) => withSystemTransaction(database, action),
});
