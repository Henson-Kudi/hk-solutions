import { tenantColumns, tenantIsolation } from '@hk/platform/db';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  json,
  numeric,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type PgSchema,
} from 'drizzle-orm/pg-core';

/**
 * The billing tables (ADR 0046 to 0052).
 *
 *   export const billing = billingTables(core);
 *
 * ⚑ Money path. Needs Henson's line-by-line review: these rows are what
 * every business owes HK, and what it has paid.
 *
 * Four tables are tenant-scoped like every business table.
 * `billing_price_books` is NOT, on purpose: the books are HK's own price
 * lists, published for a country, and read before a business exists (the
 * marketing site's plan builder). A tenant's negotiated book is in the
 * same table and is read only by HK's code, in a system transaction.
 *
 * Amounts are numeric(20,4): exact, with room for a currency of four
 * decimals. No amount is ever a float.
 *
 * Documents (a price book, a charge's terms, what is pending) are `json`,
 * not `jsonb`: kept exactly as they were written, and never searched
 * inside. `jsonb` would reorder their keys.
 */

const amount = (name: string) => numeric(name, { precision: 20, scale: 4 });

export const billingTables = (schema: PgSchema) => {
  const priceBooks = schema.table(
    'billing_price_books',
    {
      /** HK's own id for the book, such as "book-cm-3". */
      id: text('id').primaryKey(),
      country: text('country').notNull(),
      /** Null for the country's public book; a tenant for a negotiated one. */
      tenantId: uuid('tenant_id'),
      version: integer('version').notNull(),
      currency: text('currency').notNull(),
      /** The whole book, as `parsePriceBook` read it. */
      body: json('body').notNull(),
      publishedAt: timestamp('published_at', { withTimezone: true })
        .notNull()
        .defaultNow(),
      /** HK's staff member. */
      publishedBy: uuid('published_by'),
    },
    (table) => [
      // Versions go in order, for a country's public books and for each tenant's.
      uniqueIndex('billing_price_books_public_uq')
        .on(table.country, table.version)
        .where(sql`${table.tenantId} is null`),
      uniqueIndex('billing_price_books_tenant_uq')
        .on(table.country, table.tenantId, table.version)
        .where(sql`${table.tenantId} is not null`),
      check(
        'billing_price_books_id',
        sql`char_length(${table.id}) between 1 and 100`,
      ),
      check(
        'billing_price_books_country',
        sql`${table.country} ~ '^[A-Z]{2}$'`,
      ),
      check(
        'billing_price_books_currency',
        sql`${table.currency} ~ '^[A-Z]{3}$'`,
      ),
      check('billing_price_books_version', sql`${table.version} >= 1`),
      // The columns say what the book says: they are how it is found.
      // "is not distinct from", so that a book with a field missing is
      // refused: "=" would compare with NULL, and a check passes on NULL.
      check(
        'billing_price_books_body',
        sql`json_typeof(${table.body}) = 'object'
          and ${table.body}->>'id' is not distinct from ${table.id}
          and ${table.body}->>'country' is not distinct from ${table.country}
          and ${table.body}->>'currency' is not distinct from ${table.currency}
          and ${table.body}->>'version' is not distinct from ${table.version}::text
          and ${table.body}->>'tenantId' is not distinct from ${table.tenantId}::text`,
      ),
    ],
  );

  const subscriptions = schema.table(
    'billing_subscriptions',
    {
      ...tenantColumns,
      /** The book it is priced from. Not a foreign key: a book is never deleted. */
      priceBookId: text('price_book_id').notNull(),
      priceBookVersion: integer('price_book_version').notNull(),
      /** ["sales", "inventory"]. */
      products: json('products').notNull(),
      cycle: text('cycle').notNull(),
      /** The day of the month its periods start on. */
      anchorDay: integer('anchor_day').notNull(),
      /** Null until the first payment. */
      periodStartsAt: timestamp('period_starts_at', { withTimezone: true }),
      periodEndsAt: timestamp('period_ends_at', { withTimezone: true }),
      /** { removeProducts, cycle, priceBook }: what waits for the next period. */
      pending: json('pending').notNull(),
      cancelled: boolean('cancelled').notNull(),
      /** When the trial it started with ends. Null when it had none. */
      trialEndsAt: timestamp('trial_ends_at', { withTimezone: true }),
    },
    (table) => [
      // A business has one subscription.
      unique('billing_subscriptions_business_uq').on(table.businessId),
      check(
        'billing_subscriptions_cycle',
        sql`${table.cycle} in ('monthly', 'yearly')`,
      ),
      check(
        'billing_subscriptions_anchor_day',
        sql`${table.anchorDay} between 1 and 31`,
      ),
      check(
        'billing_subscriptions_price_book',
        sql`char_length(${table.priceBookId}) between 1 and 100 and ${table.priceBookVersion} >= 1`,
      ),
      // A period has both ends, in order, or it has none.
      check(
        'billing_subscriptions_period',
        sql`(${table.periodStartsAt} is null and ${table.periodEndsAt} is null)
          or (${table.periodStartsAt} is not null and ${table.periodEndsAt} is not null
              and ${table.periodEndsAt} > ${table.periodStartsAt})`,
      ),
      check(
        'billing_subscriptions_products',
        sql`json_typeof(${table.products}) = 'array'`,
      ),
      check(
        'billing_subscriptions_pending',
        // coalesce: with the list missing, json_typeof gives NULL, and a
        // check passes on NULL.
        sql`json_typeof(${table.pending}) = 'object'
          and coalesce(json_typeof(${table.pending}->'removeProducts'), '') = 'array'`,
      ),
      check('billing_subscriptions_version', sql`${table.version} >= 1`),
      ...tenantIsolation('billing_subscriptions', table),
    ],
  );

  const charges = schema.table(
    'billing_charges',
    {
      ...tenantColumns,
      /** "first", "renewal", "restart" or "addition". */
      kind: text('kind').notNull(),
      currency: text('currency').notNull(),
      /** What it is for costs, before tax. */
      amount: amount('amount').notNull(),
      /**
       * The tax it was issued with (ADR 0128), fixed then. A charge issued
       * while HK had no standing in the business's country has no
       * treatment, no standing, no code and a tax of zero.
       */
      taxTreatment: text('tax_treatment'),
      taxStandingId: uuid('tax_standing_id'),
      taxCode: text('tax_code'),
      taxAmount: amount('tax_amount').notNull().default('0'),
      /** The amount and the tax: worked out by the database, never written. */
      total: amount('total').generatedAlwaysAs(sql`amount + tax_amount`),
      /** Credit used towards it when it was issued. */
      creditApplied: amount('credit_applied').notNull(),
      /** What must be paid: the total less the credit applied. */
      due: amount('due').notNull(),
      /** "OPEN", "PAID", "EXPIRED" or "CANCELLED". */
      status: text('status').notNull(),
      /** Who starts the payment: "manual" or "automatic". */
      collection: text('collection').notNull(),
      issuedAt: timestamp('issued_at', { withTimezone: true }).notNull(),
      expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
      paidAt: timestamp('paid_at', { withTimezone: true }),
      /** What paying it gives, fixed when it was issued (ADR 0050). Never updated. */
      terms: json('terms').notNull(),
    },
    (table) => [
      // So that a payment or a credit line can only name a charge of its own business.
      unique('billing_charges_business_id_uq').on(table.businessId, table.id),
      // At most one open charge for a period, and one open addition (ADR 0051).
      uniqueIndex('billing_charges_open_period_uq')
        .on(table.businessId)
        .where(sql`${table.status} = 'OPEN' and ${table.kind} <> 'addition'`),
      uniqueIndex('billing_charges_open_addition_uq')
        .on(table.businessId)
        .where(sql`${table.status} = 'OPEN' and ${table.kind} = 'addition'`),
      index('billing_charges_business_idx').on(
        table.businessId,
        table.issuedAt,
      ),
      check(
        'billing_charges_kind',
        sql`${table.kind} in ('first', 'renewal', 'restart', 'addition')`,
      ),
      check(
        'billing_charges_status',
        sql`${table.status} in ('OPEN', 'PAID', 'EXPIRED', 'CANCELLED')`,
      ),
      check(
        'billing_charges_collection',
        sql`${table.collection} in ('manual', 'automatic')`,
      ),
      check('billing_charges_currency', sql`${table.currency} ~ '^[A-Z]{3}$'`),
      // Nothing is negative, and what is due is what is left of the total
      // (the amount and its tax) after the credit (ADR 0128).
      check(
        'billing_charges_amounts',
        sql`${table.amount} >= 0 and ${table.taxAmount} >= 0
          and ${table.creditApplied} >= 0
          and ${table.due} = ${table.amount} + ${table.taxAmount} - ${table.creditApplied}
          and ${table.due} >= 0`,
      ),
      // No standing: no tax at all. Under a standing, only the standard
      // treatment charges tax, with the pack's code.
      check(
        'billing_charges_tax',
        sql`(${table.taxTreatment} is null and ${table.taxStandingId} is null
              and ${table.taxCode} is null and ${table.taxAmount} = 0)
          or (${table.taxTreatment} = 'standard' and ${table.taxStandingId} is not null
              and ${table.taxCode} is not null)
          or (${table.taxTreatment} in ('reverse_charge', 'not_liable')
              and ${table.taxStandingId} is not null
              and ${table.taxCode} is null and ${table.taxAmount} = 0)`,
      ),
      check(
        'billing_charges_expiry',
        sql`${table.expiresAt} > ${table.issuedAt}`,
      ),
      // Paid charges say when; no other does.
      check(
        'billing_charges_paid',
        sql`(${table.status} = 'PAID') = (${table.paidAt} is not null)`,
      ),
      check(
        'billing_charges_terms',
        sql`json_typeof(${table.terms}) = 'object'`,
      ),
      ...tenantIsolation('billing_charges', table),
    ],
  );

  const creditEntries = schema.table(
    'billing_credit_entries',
    {
      ...tenantColumns,
      currency: text('currency').notNull(),
      /** Signed: added to the credit, or taken from it. Never zero. */
      amount: amount('amount').notNull(),
      /** "payment_credited", "credit_applied" or "credit_returned". */
      reason: text('reason').notNull(),
      chargeId: uuid('charge_id'),
      /** The payment's id, from core/payments. */
      paymentId: text('payment_id'),
      /** When it happened, as billing's clock said. */
      at: timestamp('at', { withTimezone: true }).notNull(),
      /**
       * When the row was written, by the database's own clock at that
       * statement: the order of lines that share an `at`.
       */
      recordedAt: timestamp('recorded_at', { withTimezone: true })
        .notNull()
        .default(sql`clock_timestamp()`),
    },
    (table) => [
      index('billing_credit_entries_business_idx').on(
        table.businessId,
        table.currency,
        table.at,
      ),
      foreignKey({
        name: 'billing_credit_entries_charge_fk',
        columns: [table.businessId, table.chargeId],
        foreignColumns: [charges.businessId, charges.id],
      }),
      check(
        'billing_credit_entries_currency',
        sql`${table.currency} ~ '^[A-Z]{3}$'`,
      ),
      check(
        'billing_credit_entries_reason',
        sql`${table.reason} in ('payment_credited', 'credit_applied', 'credit_returned')`,
      ),
      // Credit applied to a charge is taken; everything else is added.
      check(
        'billing_credit_entries_sign',
        sql`${table.amount} <> 0 and (${table.reason} = 'credit_applied') = (${table.amount} < 0)`,
      ),
      // Only a credited payment names a payment.
      check(
        'billing_credit_entries_payment',
        sql`(${table.reason} = 'payment_credited') = (${table.paymentId} is not null)`,
      ),
      ...tenantIsolation('billing_credit_entries', table),
    ],
  );

  const payments = schema.table(
    'billing_payments',
    {
      ...tenantColumns,
      /** The payment's id, from core/payments: one payment is counted once. */
      paymentId: text('payment_id').notNull(),
      chargeId: uuid('charge_id').notNull(),
      amount: amount('amount').notNull(),
      currency: text('currency').notNull(),
      /** When the provider received the money. */
      receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
      /** "paid" or "credited". */
      outcome: text('outcome').notNull(),
      /** Why it was credited: "expired", "amount_mismatch" or "not_open". */
      reason: text('reason'),
    },
    (table) => [
      // The rule that counts a payment once, whatever arrives at the same moment.
      unique('billing_payments_payment_uq').on(
        table.businessId,
        table.paymentId,
      ),
      foreignKey({
        name: 'billing_payments_charge_fk',
        columns: [table.businessId, table.chargeId],
        foreignColumns: [charges.businessId, charges.id],
      }),
      check(
        'billing_payments_payment_id',
        sql`char_length(${table.paymentId}) between 1 and 200`,
      ),
      check('billing_payments_amount', sql`${table.amount} > 0`),
      check('billing_payments_currency', sql`${table.currency} ~ '^[A-Z]{3}$'`),
      check(
        'billing_payments_outcome',
        sql`${table.outcome} in ('paid', 'credited')`,
      ),
      // A credited payment says why; a payment that settled has no reason.
      check(
        'billing_payments_reason',
        sql`(${table.outcome} = 'credited') = (${table.reason} is not null)
          and (${table.reason} is null or ${table.reason} in ('expired', 'amount_mismatch', 'not_open'))`,
      ),
      ...tenantIsolation('billing_payments', table),
    ],
  );

  /**
   * When HK's renewals scheduler is next to look at each business
   * (ADR 0077). NOT tenant-scoped, on purpose, like `file_cleanups`
   * (ADR 0074): every other billing row is behind row-level security, so
   * core's worker could not otherwise find the businesses that are due. It
   * holds the least that says where to look and when: no amount, no
   * product, no status. It is written in the same tenant transaction as the
   * billing change it goes with, and only for that business. The
   * business's own rows, read inside it, decide what is done.
   */
  const renewals = schema.table(
    'billing_renewals',
    {
      tenantId: uuid('tenant_id').notNull(),
      businessId: uuid('business_id').notNull(),
      /** When to look at it; moved to the lease's end while a worker holds it. */
      dueAt: timestamp('due_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
      /** Moves on with every note, take and look (ADR 0077). */
      revision: integer('revision').notNull().default(1),
      createdAt: timestamp('created_at', { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      primaryKey({
        name: 'billing_renewals_pk',
        columns: [table.tenantId, table.businessId],
      }),
      index('billing_renewals_due_idx').on(table.dueAt, table.businessId),
      check('billing_renewals_revision', sql`${table.revision} >= 1`),
    ],
  );

  /**
   * HK's own standing for tax in each country (ADR 0127), from an instant
   * on. HK's, in no business, so outside row-level security like the price
   * books. Written once: a new standing, from a later instant, takes over,
   * and the database refuses to change or remove one (taxStandingWriteOnce
   * below). The tax number is an ID number: never logged.
   */
  const taxStandings = schema.table(
    'billing_tax_standings',
    {
      id: uuid('id').primaryKey(),
      country: text('country').notNull(),
      kind: text('kind').notNull(),
      /** HK's tax number there, when HK is registered; null otherwise. */
      taxNumber: text('tax_number'),
      validFrom: timestamp('valid_from', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
      /** HK's staff member. */
      setBy: uuid('set_by').notNull(),
      setAt: timestamp('set_at', { withTimezone: true, precision: 3 })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      uniqueIndex('billing_tax_standings_country_from_uq').on(
        table.country,
        table.validFrom,
      ),
      check(
        'billing_tax_standings_kind',
        sql`${table.kind} in ('registered', 'by_customer', 'reverse_charge', 'not_liable')`,
      ),
      // A tax number exactly when HK is registered there.
      check(
        'billing_tax_standings_tax_number',
        sql`(${table.kind} in ('registered', 'by_customer')) = (${table.taxNumber} is not null)`,
      ),
    ],
  );

  return {
    priceBooks,
    subscriptions,
    charges,
    creditEntries,
    payments,
    renewals,
    taxStandings,
  };
};

export type BillingTables = ReturnType<typeof billingTables>;

/** The billing tables outside row-level security, on purpose, and the only ones. */
export const BILLING_GLOBAL_TABLES = [
  'billing_price_books',
  'billing_renewals',
  'billing_tax_standings',
] as const;

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

/**
 * The SQL that makes HK's tax standings write-once for the application
 * (ADR 0127): a standing once set is how past charges were taxed. It goes
 * into the migration that creates the table. Needs Henson's line-by-line
 * review.
 */
export const taxStandingWriteOnceStatements = (roles: {
  schema: string;
  appRole: string;
}): string[] => {
  if (!IDENTIFIER.test(roles.schema) || !IDENTIFIER.test(roles.appRole)) {
    throw new Error('Schema and role names must be plain identifiers.');
  }
  return [
    `revoke update, delete, truncate on table ${roles.schema}.billing_tax_standings from ${roles.appRole}`,
  ];
};
