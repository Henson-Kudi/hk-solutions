import { tenantColumns, tenantIsolation } from '@hk/platform/db';
import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  numeric,
  text,
  unique,
  uniqueIndex,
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
 * Every table is tenant-scoped: it has the tenant columns and the row-level
 * security policy, and is reached through ScopedRepository.
 *
 * `journals` and `journal_lines` are written once and never changed. The
 * tables cannot say that themselves: ledgerIntegrityStatements (integrity.ts)
 * takes UPDATE and DELETE away from the app role and adds the trigger that
 * refuses a journal whose debits and credits differ. Both belong in the
 * migration that creates these tables.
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
  const fiscalYears = schema.table(
    'fiscal_years',
    {
      ...tenantColumns,
      startDate: date('start_date', { mode: 'string' }).notNull(),
      endDate: date('end_date', { mode: 'string' }).notNull(),
    },
    (table) => [
      uniqueIndex('fiscal_years_business_start_uq').on(
        table.businessId,
        table.startDate,
      ),
      unique('fiscal_years_business_id_uq').on(table.businessId, table.id),
      // The first day of a month to the day before the same day a year on.
      check(
        'fiscal_years_span',
        sql`extract(day from ${table.startDate}) = 1 and ${table.endDate} = (${table.startDate} + interval '1 year' - interval '1 day')::date`,
      ),
      ...tenantIsolation('fiscal_years', table),
    ],
  );

  const periods = schema.table(
    'periods',
    {
      ...tenantColumns,
      fiscalYearId: uuid('fiscal_year_id').notNull(),
      /** 1 to 12, within its fiscal year. */
      index: integer('index').notNull(),
      startDate: date('start_date', { mode: 'string' }).notNull(),
      endDate: date('end_date', { mode: 'string' }).notNull(),
      /** "OPEN", "SOFT_CLOSED" or "CLOSED". */
      status: text('status').notNull(),
    },
    (table) => [
      uniqueIndex('periods_business_start_uq').on(
        table.businessId,
        table.startDate,
      ),
      uniqueIndex('periods_year_index_uq').on(
        table.businessId,
        table.fiscalYearId,
        table.index,
      ),
      unique('periods_business_id_uq').on(table.businessId, table.id),
      foreignKey({
        name: 'periods_fiscal_year_fk',
        columns: [table.businessId, table.fiscalYearId],
        foreignColumns: [fiscalYears.businessId, fiscalYears.id],
      }),
      check(
        'periods_status',
        sql`${table.status} in ('OPEN', 'SOFT_CLOSED', 'CLOSED')`,
      ),
      check('periods_index', sql`${table.index} between 1 and 12`),
      // One calendar month.
      check(
        'periods_span',
        sql`extract(day from ${table.startDate}) = 1 and ${table.endDate} = (${table.startDate} + interval '1 month' - interval '1 day')::date`,
      ),
      ...tenantIsolation('periods', table),
    ],
  );

  const journals = schema.table(
    'journals',
    {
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
    },
    (table) => [
      // An event is posted once.
      uniqueIndex('journals_business_event_uq').on(
        table.businessId,
        table.eventId,
      ),
      uniqueIndex('journals_business_number_uq').on(
        table.businessId,
        table.number,
      ),
      // A journal is reversed once.
      uniqueIndex('journals_business_reversal_uq')
        .on(table.businessId, table.reversalOf)
        .where(sql`${table.reversalOf} is not null`),
      unique('journals_business_id_uq').on(table.businessId, table.id),
      foreignKey({
        name: 'journals_period_fk',
        columns: [table.businessId, table.periodId],
        foreignColumns: [periods.businessId, periods.id],
      }),
      foreignKey({
        name: 'journals_reversal_fk',
        columns: [table.businessId, table.reversalOf],
        foreignColumns: [table.businessId, table.id],
      }),
      index('journals_posting_date_idx').on(
        table.businessId,
        table.postingDate,
      ),
      check(
        'journals_type',
        sql`${table.journalType} in ('SALES', 'PURCHASES', 'CASH', 'BANK', 'PAYROLL', 'INVENTORY', 'GENERAL', 'OPENING', 'CLOSING', 'FX')`,
      ),
      check('journals_currency', sql`${table.currency} ~ '^[A-Z]{3}$'`),
      check('journals_rate', sql`${table.exchangeRate} > 0`),
      check(
        'journals_source',
        sql`${table.sourceProduct} <> '' and ${table.sourceDocumentType} <> '' and ${table.sourceDocumentId} <> '' and ${table.eventId} <> ''`,
      ),
      check(
        'journals_not_own_reversal',
        sql`${table.reversalOf} <> ${table.id}`,
      ),
      ...tenantIsolation('journals', table),
    ],
  );

  const journalLines = schema.table(
    'journal_lines',
    {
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
    },
    (table) => [
      uniqueIndex('journal_lines_journal_line_uq').on(
        table.businessId,
        table.journalId,
        table.lineNo,
      ),
      foreignKey({
        name: 'journal_lines_journal_fk',
        columns: [table.businessId, table.journalId],
        foreignColumns: [journals.businessId, journals.id],
      }),
      index('journal_lines_account_idx').on(table.businessId, table.accountId),
      check(
        'journal_lines_one_side',
        sql`${table.debit} >= 0 and ${table.credit} >= 0 and (${table.debit} > 0) <> (${table.credit} > 0)`,
      ),
      // The document amount never contradicts the side the line is on.
      check(
        'journal_lines_txn_sign',
        sql`(${table.debit} > 0 and ${table.amountTxn} >= 0) or (${table.credit} > 0 and ${table.amountTxn} <= 0)`,
      ),
      check('journal_lines_line_no', sql`${table.lineNo} >= 1`),
      check(
        'journal_lines_memo',
        sql`${table.memo} is null or char_length(${table.memo}) <= 500`,
      ),
      ...tenantIsolation('journal_lines', table),
    ],
  );

  const postingExceptions = schema.table(
    'posting_exceptions',
    {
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
    },
    (table) => [
      // One exception per event.
      uniqueIndex('posting_exceptions_business_event_uq').on(
        table.businessId,
        table.eventId,
      ),
      index('posting_exceptions_open_idx')
        .on(table.businessId, table.createdAt)
        .where(sql`${table.status} = 'OPEN'`),
      foreignKey({
        name: 'posting_exceptions_journal_fk',
        columns: [table.businessId, table.journalId],
        foreignColumns: [journals.businessId, journals.id],
      }),
      check(
        'posting_exceptions_status',
        sql`${table.status} in ('OPEN', 'RESOLVED')`,
      ),
      // Resolved means its event has a journal, and only then.
      check(
        'posting_exceptions_resolved',
        sql`(${table.status} = 'RESOLVED') = (${table.journalId} is not null)`,
      ),
      check('posting_exceptions_attempts', sql`${table.attempts} >= 1`),
      check(
        'posting_exceptions_intent',
        sql`jsonb_typeof(${table.intent}::jsonb) = 'object'`,
      ),
      ...tenantIsolation('posting_exceptions', table),
    ],
  );

  const accountBalances = schema.table(
    'account_balances',
    {
      ...tenantColumns,
      accountId: uuid('account_id').notNull(),
      periodId: uuid('period_id').notNull(),
      branchId: uuid('branch_id').notNull(),
      /** The currency of the documents the lines came from. */
      currency: text('currency').notNull(),
      /**
       * The contact the lines name, or '' when they name none: each
       * contact's share of an account is a row of its own (ADR 0034).
       * Not null, so the key below is unique with or without a contact.
       */
      contactKey: text('contact_key').notNull().default(''),
      debit: total('debit').notNull(),
      credit: total('credit').notNull(),
      amountTxn: total('amount_txn').notNull(),
    },
    (table) => [
      uniqueIndex('account_balances_key_uq').on(
        table.businessId,
        table.accountId,
        table.periodId,
        table.branchId,
        table.currency,
        table.contactKey,
      ),
      foreignKey({
        name: 'account_balances_period_fk',
        columns: [table.businessId, table.periodId],
        foreignColumns: [periods.businessId, periods.id],
      }),
      check(
        'account_balances_contact_key',
        sql`${table.contactKey} = '' or ${table.contactKey} ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'`,
      ),
      check(
        'account_balances_sides',
        sql`${table.debit} >= 0 and ${table.credit} >= 0`,
      ),
      ...tenantIsolation('account_balances', table),
    ],
  );

  const journalSequences = schema.table(
    'journal_sequences',
    {
      ...tenantColumns,
      journalType: text('journal_type').notNull(),
      /** The last number given. */
      lastNumber: integer('last_number').notNull(),
    },
    (table) => [
      uniqueIndex('journal_sequences_business_type_uq').on(
        table.businessId,
        table.journalType,
      ),
      check('journal_sequences_last', sql`${table.lastNumber} >= 1`),
      ...tenantIsolation('journal_sequences', table),
    ],
  );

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
