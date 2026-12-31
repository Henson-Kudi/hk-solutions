import {
  BILLING_APP_ERRORS,
  type BillingUnitOfWork,
  type ChargeRepository,
  type ChargeTerms,
  type CreditEntry,
  type CreditLedger,
  type PaymentLog,
  type PaymentRecord,
  type PriceBookStore,
  type StoredCharge,
  type StoredSubscription,
  type SubscriptionRepository,
  type TaxStandingStore,
} from '@hk/core/billing/application';
import {
  CHARGE_ERRORS,
  TAX_STANDING_ERRORS,
  type Charge,
  type ChargeTaxTreatment,
  type ChargeStatus,
  type PriceBook,
  type Subscription,
  type TaxStanding,
} from '@hk/core/billing/domain';
import {
  ScopedRepository,
  requireOpenTransaction,
  requireSystemTransaction,
  requireTenantContext,
  runWithTenantContext,
  takeAdvisoryLock,
  withSystemTransaction,
  withTenantTransaction,
  type Database,
  type Row,
  type TenantTable,
} from '@hk/platform/db';
import {
  Decimal,
  DomainError,
  currencyCode,
  minorUnitsOf,
} from '@hk/platform/universal';
import { and, asc, desc, eq, isNull, ne, sql, type SQL } from 'drizzle-orm';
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
 */

const conflict = (code: string, message: string): DomainError =>
  new DomainError(code, message, { kind: 'conflict' });

const exists = (what: string) => (): DomainError =>
  conflict(CHARGE_ERRORS.FIELD_INVALID, `The ${what} exists.`);

const bookExists = (): DomainError =>
  conflict(BILLING_APP_ERRORS.PRICE_BOOK_EXISTS, 'The price book exists.');

const subscriptionExists = (): DomainError =>
  conflict(
    BILLING_APP_ERRORS.SUBSCRIPTION_EXISTS,
    'The business already has a subscription.',
  );

const changedMeanwhile = (): DomainError =>
  conflict(
    BILLING_APP_ERRORS.CHANGED_MEANWHILE,
    'Someone else changed it first.',
  );

/** What each unique rule means when it refuses a row. */
const REFUSALS: Readonly<Record<string, () => DomainError>> = {
  billing_price_books_pkey: bookExists,
  billing_price_books_public_uq: bookExists,
  billing_price_books_tenant_uq: bookExists,
  billing_subscriptions_pkey: subscriptionExists,
  billing_subscriptions_business_uq: subscriptionExists,
  billing_charges_pkey: exists('charge'),
  // Two requests issued a charge at the same moment: the other one won.
  billing_charges_open_period_uq: changedMeanwhile,
  billing_charges_open_addition_uq: changedMeanwhile,
  billing_credit_entries_pkey: exists('credit line'),
  billing_payments_payment_uq: exists('payment'),
  billing_tax_standings_pkey: exists('tax standing'),
  billing_tax_standings_country_from_uq: () =>
    conflict(
      TAX_STANDING_ERRORS.EXISTS,
      'The country has a standing from that instant.',
    ),
};

const refusedBy = (error: unknown): string | null => {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    const { code, constraint, cause } = current as {
      code?: unknown;
      constraint?: unknown;
      cause?: unknown;
    };
    if (code === '23505' && typeof constraint === 'string') return constraint;
    current = cause;
  }
  return null;
};

/** Runs an insert, and says what a unique rule that refused it means. */
const refusing = async (insert: () => Promise<unknown>): Promise<void> => {
  try {
    await insert();
  } catch (error) {
    const refusal = REFUSALS[refusedBy(error) ?? ''];
    if (refusal) throw refusal();
    throw error;
  }
};

/** A numeric column as the domain writes amounts: in the currency's minor units. */
const amountOf = (value: string, currency: string): string =>
  Decimal.from(value).toFixed(minorUnitsOf(currencyCode(currency)));

const instant = (value: Date): string => value.toISOString();
const instantOrNull = (value: Date | null): string | null =>
  value === null ? null : value.toISOString();

class Rows<Table extends TenantTable> extends ScopedRepository<Table> {
  constructor(table: Table) {
    super(table);
  }
  get tx() {
    return this.transaction;
  }
  get it(): Table {
    return this.table;
  }
  where(condition?: SQL): SQL {
    return this.scope(condition);
  }
  stamp() {
    const context = requireTenantContext();
    return {
      tenantId: context.tenantId,
      businessId: context.businessId,
      createdBy: context.userId ?? null,
    };
  }
}

export class PgPriceBookStore implements PriceBookStore {
  constructor(private readonly tables: BillingTables) {}

  async insertBook(book: PriceBook): Promise<void> {
    const { priceBooks } = this.tables;
    await refusing(() =>
      requireSystemTransaction().insert(priceBooks).values({
        id: book.id,
        country: book.country,
        tenantId: book.tenantId,
        version: book.version,
        currency: book.currency,
        body: book,
      }),
    );
  }

  async findBook(id: string): Promise<PriceBook | null> {
    const { priceBooks } = this.tables;
    const [row] = await requireSystemTransaction()
      .select({ body: priceBooks.body })
      .from(priceBooks)
      .where(eq(priceBooks.id, id))
      .limit(1);
    return row ? (row.body as PriceBook) : null;
  }

  async latestBook(
    country: string,
    tenantId: string | null,
  ): Promise<PriceBook | null> {
    const { priceBooks } = this.tables;
    const [row] = await requireSystemTransaction()
      .select({ body: priceBooks.body })
      .from(priceBooks)
      .where(
        and(
          eq(priceBooks.country, country),
          tenantId === null
            ? isNull(priceBooks.tenantId)
            : eq(priceBooks.tenantId, tenantId),
        ),
      )
      .orderBy(desc(priceBooks.version))
      .limit(1);
    return row ? (row.body as PriceBook) : null;
  }
}

/**
 * HK's tax standings (ADR 0127). Written in a system transaction; read in
 * either kind, since a charge reads its country's standing inside the
 * business's transaction. The table is outside row-level security: it is
 * HK's, in no business.
 */
export class PgTaxStandingStore implements TaxStandingStore {
  constructor(private readonly tables: BillingTables) {}

  async insertStanding(standing: TaxStanding): Promise<void> {
    const { taxStandings } = this.tables;
    await refusing(() =>
      requireSystemTransaction()
        .insert(taxStandings)
        .values({
          id: standing.id,
          country: standing.country,
          kind: standing.kind,
          taxNumber: standing.taxNumber,
          validFrom: new Date(standing.from),
          setBy: standing.setBy,
          setAt: new Date(standing.setAt),
        }),
    );
  }

  async standingsOf(country: string): Promise<TaxStanding[]> {
    const { taxStandings } = this.tables;
    const rows = await requireOpenTransaction()
      .select()
      .from(taxStandings)
      .where(eq(taxStandings.country, country))
      .orderBy(asc(taxStandings.validFrom));
    return rows.map((row) => ({
      id: row.id,
      country: row.country,
      kind: row.kind as TaxStanding['kind'],
      taxNumber: row.taxNumber,
      from: instant(row.validFrom),
      setBy: row.setBy,
      setAt: instant(row.setAt),
    }));
  }
}

type SubscriptionRow = Row<BillingTables['subscriptions']>;

const storedOf = (row: SubscriptionRow): StoredSubscription => ({
  subscription: {
    id: row.id,
    priceBookId: row.priceBookId,
    priceBookVersion: row.priceBookVersion,
    products: row.products as Subscription['products'],
    cycle: row.cycle as Subscription['cycle'],
    anchorDay: row.anchorDay,
    period:
      row.periodStartsAt && row.periodEndsAt
        ? {
            startsAt: instant(row.periodStartsAt),
            endsAt: instant(row.periodEndsAt),
          }
        : null,
    pending: row.pending as Subscription['pending'],
    cancelled: row.cancelled,
  },
  trialEndsAt: instantOrNull(row.trialEndsAt),
  version: row.version,
});

/** The columns a subscription's own fields are kept in. */
const columnsOf = (stored: StoredSubscription) => {
  const { subscription } = stored;
  return {
    priceBookId: subscription.priceBookId,
    priceBookVersion: subscription.priceBookVersion,
    products: subscription.products,
    cycle: subscription.cycle,
    anchorDay: subscription.anchorDay,
    periodStartsAt: subscription.period
      ? new Date(subscription.period.startsAt)
      : null,
    periodEndsAt: subscription.period
      ? new Date(subscription.period.endsAt)
      : null,
    pending: subscription.pending,
    cancelled: subscription.cancelled,
    trialEndsAt:
      stored.trialEndsAt === null ? null : new Date(stored.trialEndsAt),
  };
};

export class PgSubscriptionRepository implements SubscriptionRepository {
  private readonly rows: Rows<BillingTables['subscriptions']>;

  constructor(tables: BillingTables) {
    this.rows = new Rows(tables.subscriptions);
  }

  async getSubscription(): Promise<StoredSubscription | null> {
    const [row] = await this.rows.tx
      .select()
      .from(this.rows.it)
      .where(this.rows.where())
      .limit(1);
    return row ? storedOf(row as SubscriptionRow) : null;
  }

  async insertSubscription(stored: StoredSubscription): Promise<void> {
    await refusing(() =>
      this.rows.tx.insert(this.rows.it).values({
        ...this.rows.stamp(),
        ...columnsOf(stored),
        id: stored.subscription.id,
        version: stored.version,
      }),
    );
  }

  async saveSubscription(
    stored: StoredSubscription,
  ): Promise<StoredSubscription> {
    const table = this.rows.it;
    // Saved only when nobody else saved since it was read.
    const rows = await this.rows.tx
      .update(table)
      .set({
        ...columnsOf(stored),
        version: stored.version + 1,
        updatedAt: sql`now()`,
      })
      .where(
        this.rows.where(
          and(
            eq(table.id, stored.subscription.id),
            eq(table.version, stored.version),
          ),
        ),
      )
      .returning();
    const [row] = rows as SubscriptionRow[];
    if (!row) throw changedMeanwhile();
    return storedOf(row);
  }
}

type ChargeRow = Row<BillingTables['charges']>;

const chargeOf = (row: ChargeRow): StoredCharge => ({
  charge: {
    id: row.id,
    kind: row.kind as Charge['kind'],
    currency: row.currency,
    amount: amountOf(row.amount, row.currency),
    creditApplied: amountOf(row.creditApplied, row.currency),
    due: amountOf(row.due, row.currency),
    status: row.status as Charge['status'],
    collection: row.collection as Charge['collection'],
    issuedAt: instant(row.issuedAt),
    expiresAt: instant(row.expiresAt),
    paidAt: instantOrNull(row.paidAt),
    // Only a charge issued under a standing has a tax (ADR 0128).
    ...(row.taxTreatment === null || row.taxStandingId === null
      ? {}
      : {
          tax: {
            treatment: row.taxTreatment as ChargeTaxTreatment,
            standingId: row.taxStandingId,
            taxCode: row.taxCode,
            amount: amountOf(row.taxAmount, row.currency),
            total: amountOf(row.total ?? row.amount, row.currency),
          },
        }),
  },
  terms: row.terms as ChargeTerms,
});

export class PgChargeRepository implements ChargeRepository {
  private readonly rows: Rows<BillingTables['charges']>;

  constructor(tables: BillingTables) {
    this.rows = new Rows(tables.charges);
  }

  private async select(condition?: SQL): Promise<StoredCharge[]> {
    const table = this.rows.it;
    const rows = await this.rows.tx
      .select()
      .from(table)
      .where(this.rows.where(condition))
      .orderBy(desc(table.issuedAt), desc(table.id));
    return (rows as ChargeRow[]).map(chargeOf);
  }

  async insertCharge(stored: StoredCharge): Promise<void> {
    const { charge } = stored;
    await refusing(() =>
      this.rows.tx.insert(this.rows.it).values({
        ...this.rows.stamp(),
        id: charge.id,
        kind: charge.kind,
        currency: charge.currency,
        amount: charge.amount,
        taxTreatment: charge.tax?.treatment ?? null,
        taxStandingId: charge.tax?.standingId ?? null,
        taxCode: charge.tax?.taxCode ?? null,
        taxAmount: charge.tax?.amount ?? '0',
        creditApplied: charge.creditApplied,
        due: charge.due,
        status: charge.status,
        collection: charge.collection,
        issuedAt: new Date(charge.issuedAt),
        expiresAt: new Date(charge.expiresAt),
        paidAt: charge.paidAt === null ? null : new Date(charge.paidAt),
        terms: stored.terms,
      }),
    );
  }

  async findCharge(chargeId: string): Promise<StoredCharge | null> {
    return (await this.select(eq(this.rows.it.id, chargeId)))[0] ?? null;
  }

  async findOpenCharge(): Promise<StoredCharge | null> {
    const table = this.rows.it;
    return (
      (
        await this.select(
          and(eq(table.status, 'OPEN'), ne(table.kind, 'addition')),
        )
      )[0] ?? null
    );
  }

  async findOpenAddition(): Promise<StoredCharge | null> {
    const table = this.rows.it;
    return (
      (
        await this.select(
          and(eq(table.status, 'OPEN'), eq(table.kind, 'addition')),
        )
      )[0] ?? null
    );
  }

  async saveCharge(charge: Charge, was: ChargeStatus): Promise<void> {
    const table = this.rows.it;
    // Only how it stands: its amounts and terms never change.
    const saved = await this.rows.tx
      .update(table)
      .set({
        status: charge.status,
        paidAt: charge.paidAt === null ? null : new Date(charge.paidAt),
        updatedAt: sql`now()`,
        version: sql`${table.version} + 1`,
      })
      .where(
        this.rows.where(and(eq(table.id, charge.id), eq(table.status, was))),
      )
      .returning({ id: table.id });
    if (saved.length === 0 && (await this.findCharge(charge.id))) {
      throw changedMeanwhile();
    }
  }

  listCharges(): Promise<StoredCharge[]> {
    return this.select();
  }
}

type CreditRow = Row<BillingTables['creditEntries']>;

export class PgCreditLedger implements CreditLedger {
  private readonly rows: Rows<BillingTables['creditEntries']>;

  constructor(tables: BillingTables) {
    this.rows = new Rows(tables.creditEntries);
  }

  private async total(currency: string): Promise<Decimal> {
    const table = this.rows.it;
    const [row] = await this.rows.tx
      .select({ total: sql<string>`coalesce(sum(${table.amount}), 0)` })
      .from(table)
      .where(this.rows.where(eq(table.currency, currency)));
    return Decimal.from(row?.total ?? '0');
  }

  async balance(currency: string): Promise<string> {
    return (await this.total(currency)).toString();
  }

  async addEntry(entry: CreditEntry): Promise<void> {
    const table = this.rows.it;
    const stamp = this.rows.stamp();
    // One change at a time to a business's credit in a currency, so that
    // two that each fit cannot together take it below zero.
    await takeAdvisoryLock(
      this.rows.tx,
      table,
      `billing:credit:${stamp.businessId}:${entry.currency}`,
    );
    if ((await this.total(entry.currency)).plus(entry.amount).isNegative()) {
      throw conflict(
        CHARGE_ERRORS.FIELD_INVALID,
        'Credit cannot go below zero.',
      );
    }
    await refusing(() =>
      this.rows.tx.insert(table).values({
        ...stamp,
        id: entry.id,
        currency: entry.currency,
        amount: entry.amount,
        reason: entry.reason,
        chargeId: entry.chargeId,
        paymentId: entry.paymentId,
        at: new Date(entry.at),
      }),
    );
  }

  async listEntries(): Promise<CreditEntry[]> {
    const table = this.rows.it;
    const rows = await this.rows.tx
      .select()
      .from(table)
      .where(this.rows.where())
      .orderBy(asc(table.at), asc(table.recordedAt), asc(table.id));
    return (rows as CreditRow[]).map((row) => ({
      id: row.id,
      currency: row.currency,
      amount: amountOf(row.amount, row.currency),
      reason: row.reason as CreditEntry['reason'],
      chargeId: row.chargeId,
      paymentId: row.paymentId,
      at: instant(row.at),
    }));
  }
}

type PaymentRow = Row<BillingTables['payments']>;

export class PgPaymentLog implements PaymentLog {
  private readonly rows: Rows<BillingTables['payments']>;

  /** `newId` makes each record's row id: a UUID v7 generator in production. */
  constructor(
    tables: BillingTables,
    private readonly newId: () => string,
  ) {
    this.rows = new Rows(tables.payments);
  }

  async findPayment(paymentId: string): Promise<PaymentRecord | null> {
    const table = this.rows.it;
    const [found] = await this.rows.tx
      .select()
      .from(table)
      .where(this.rows.where(eq(table.paymentId, paymentId)))
      .limit(1);
    if (!found) return null;
    const row = found as PaymentRow;
    return {
      paymentId: row.paymentId,
      chargeId: row.chargeId,
      amount: amountOf(row.amount, row.currency),
      currency: row.currency,
      receivedAt: instant(row.receivedAt),
      outcome: row.outcome as PaymentRecord['outcome'],
      reason: row.reason as PaymentRecord['reason'],
    };
  }

  async insertPayment(record: PaymentRecord): Promise<void> {
    await refusing(() =>
      this.rows.tx.insert(this.rows.it).values({
        ...this.rows.stamp(),
        id: this.newId(),
        paymentId: record.paymentId,
        chargeId: record.chargeId,
        amount: record.amount,
        currency: record.currency,
        receivedAt: new Date(record.receivedAt),
        outcome: record.outcome,
        reason: record.reason,
      }),
    );
  }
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
