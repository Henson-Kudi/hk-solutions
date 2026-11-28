import { tenantColumns } from '@hk/platform/db';
import {
  date,
  integer,
  numeric,
  text,
  uuid,
  type PgSchema,
} from 'drizzle-orm/pg-core';

/**
 * The ledger's tables.
 *
 *   export const ledger = ledgerTables(core);
 *
 * Needs Henson's line-by-line review, like every table definition that
 * becomes a migration.
 *
 * NOT YET TABLES TO USE. This is a money-path row (plan row 3.6), so its
 * failure-path tests were merged first. What is here is the columns only:
 * no unique index, no key, no check and no row-level security policy. The
 * failure-path tests in pg-ledger.failure.spec.ts name each of those and
 * fail until the implementation adds them.
 *
 * Amounts are numeric(20,4): exact, with room for a currency of four
 * decimals. Totals are numeric(24,4).
 *
 * Accounts, branches, contacts and the other dimensions are ids with no
 * foreign key. Branches and contacts belong to other services. Accounts
 * are core's own, in a table this lib does not define: the use cases check
 * every line against the chart before it is written.
 */
const amount = (name: string) => numeric(name, { precision: 20, scale: 4 });
const total = (name: string) => numeric(name, { precision: 24, scale: 4 });

export const ledgerTables = (schema: PgSchema) => {
  const fiscalYears = schema.table('fiscal_years', {
    ...tenantColumns,
    startDate: date('start_date', { mode: 'string' }).notNull(),
    endDate: date('end_date', { mode: 'string' }).notNull(),
  });

  const periods = schema.table('periods', {
    ...tenantColumns,
    fiscalYearId: uuid('fiscal_year_id').notNull(),
    /** 1 to 12, within its fiscal year. */
    index: integer('index').notNull(),
    startDate: date('start_date', { mode: 'string' }).notNull(),
    endDate: date('end_date', { mode: 'string' }).notNull(),
    /** "OPEN", "SOFT_CLOSED" or "CLOSED". */
    status: text('status').notNull(),
  });

  const journals = schema.table('journals', {
    ...tenantColumns,
    /** From the business's sequence for the journal type: "SALES-000042". */
    number: text('number').notNull(),
    journalType: text('journal_type').notNull(),
    postingDate: date('posting_date', { mode: 'string' }).notNull(),
    documentDate: date('document_date', { mode: 'string' }).notNull(),
    periodId: uuid('period_id').notNull(),
    sourceProduct: text('source_product').notNull(),
    sourceDocumentType: text('source_document_type').notNull(),
    sourceDocumentId: text('source_document_id').notNull(),
    /** The event, or the request, the journal was made from. One journal each. */
    eventId: text('event_id').notNull(),
    currency: text('currency').notNull(),
    exchangeRate: numeric('exchange_rate', {
      precision: 20,
      scale: 10,
    }).notNull(),
    /** The journal this one reverses. */
    reversalOf: uuid('reversal_of'),
  });

  const journalLines = schema.table('journal_lines', {
    ...tenantColumns,
    journalId: uuid('journal_id').notNull(),
    /** The line's place in its journal, from 1. */
    lineNo: integer('line_no').notNull(),
    accountId: uuid('account_id').notNull(),
    /** Functional currency. Exactly one of the two is above zero. */
    debit: amount('debit').notNull(),
    credit: amount('credit').notNull(),
    /** The document's currency, signed: positive for a debit. */
    amountTxn: amount('amount_txn').notNull(),
    /** Every line belongs to a branch. */
    branchId: uuid('branch_id').notNull(),
    departmentId: uuid('department_id'),
    projectId: uuid('project_id'),
    costCenterId: uuid('cost_center_id'),
    warehouseId: uuid('warehouse_id'),
    contactId: uuid('contact_id'),
    taxCode: text('tax_code'),
    taxBase: amount('tax_base'),
    paymentAllocationId: uuid('payment_allocation_id'),
    memo: text('memo'),
  });

  const postingExceptions = schema.table('posting_exceptions', {
    ...tenantColumns,
    eventId: text('event_id').notNull(),
    eventType: text('event_type').notNull(),
    reason: text('reason').notNull(),
    /** The intent line it is about, from 1, or null. */
    line: integer('line'),
    /** The kind of line or the role involved. Never an amount. */
    subject: text('subject'),
    /**
     * What the event asked for, so it can be tried again: JSON, kept as
     * the text it arrived as, so it is read back exactly.
     */
    intent: text('intent').notNull(),
    /** "OPEN" or "RESOLVED". */
    status: text('status').notNull(),
    /** The journal the event gave in the end. */
    journalId: uuid('journal_id'),
    attempts: integer('attempts').notNull(),
  });

  const accountBalances = schema.table('account_balances', {
    ...tenantColumns,
    accountId: uuid('account_id').notNull(),
    periodId: uuid('period_id').notNull(),
    branchId: uuid('branch_id').notNull(),
    /** The currency of the documents the lines came from. */
    currency: text('currency').notNull(),
    debit: total('debit').notNull(),
    credit: total('credit').notNull(),
    amountTxn: total('amount_txn').notNull(),
  });

  const journalSequences = schema.table('journal_sequences', {
    ...tenantColumns,
    journalType: text('journal_type').notNull(),
    /** The last number given. */
    lastNumber: integer('last_number').notNull(),
  });

  return {
    fiscalYears,
    periods,
    journals,
    journalLines,
    postingExceptions,
    accountBalances,
    journalSequences,
  };
};

export type LedgerTables = ReturnType<typeof ledgerTables>;
