import {
  byBalanceKey,
  byLineOrder,
  byTotalKey,
  canonical,
  type AccountBalance,
  type JournalSummary,
  type LedgerRepository,
  type LedgerUnitOfWork,
  type StoredException,
} from '@hk/core/ledger/application';
import {
  LEDGER_ERRORS,
  type AccountOpening,
  type AccountTotal,
  type EventRecord,
  type FiscalYear,
  type JournalEntry,
  type JournalIntent,
  type JournalLine,
  type JournalType,
  type LedgerLine,
  type Period,
  type PeriodStatus,
  type PostingExceptionReason,
} from '@hk/core/ledger/domain';
import {
  requireTenantContext,
  runWithTenantContext,
  ScopedRepository,
  takeAdvisoryLock,
  withTenantTransaction,
  type Database,
  type Row,
  type TenantTable,
} from '@hk/platform/db';
import { Decimal, DomainError } from '@hk/platform/universal';
import {
  and,
  asc,
  desc,
  eq,
  exists,
  gte,
  inArray,
  lt,
  lte,
  notExists,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { LedgerTables } from './schema';

/**
 * The ledger on PostgreSQL.
 *
 * Everything goes through ScopedRepository, inside a tenant transaction:
 * every query is filtered by the business in the tenant context, and
 * row-level security refuses anything else.
 *
 * "One journal per event" and "one reversal per journal" are decided by
 * unique indexes, and "a period of this business" by a foreign key, not by
 * a read before the write. The constraint that refused says which rule was
 * broken.
 */

const failure = (
  code: string,
  message: string,
  kind: 'conflict' | 'not-found' | 'invariant',
  details?: Record<string, string | number | boolean | null>,
): DomainError => new DomainError(code, message, { kind, details });

const journalInvalid = (kind: string): DomainError =>
  failure(
    LEDGER_ERRORS.JOURNAL_INVALID,
    'The journal cannot be stored.',
    'invariant',
    { kind, line: null, count: 1 },
  );

const fiscalYearInvalid = (): DomainError =>
  failure(
    LEDGER_ERRORS.FISCAL_YEAR_INVALID,
    'The fiscal year overlaps one that exists.',
    'conflict',
  );

const eventDuplicate = (): DomainError =>
  failure(
    LEDGER_ERRORS.EVENT_DUPLICATE,
    'The ledger already holds something for this event.',
    'conflict',
  );

/** The constraint that refused a write, and the error for the rule it keeps. */
const RULES: Readonly<Record<string, () => DomainError>> = {
  journals_business_event_uq: eventDuplicate,
  posting_exceptions_business_event_uq: eventDuplicate,
  journals_business_reversal_uq: () =>
    failure(
      LEDGER_ERRORS.ALREADY_REVERSED,
      'This journal has already been reversed.',
      'conflict',
    ),
  journals_business_number_uq: () => journalInvalid('number_taken'),
  journals_pkey: () => journalInvalid('number_taken'),
  journals_period_fk: () => journalInvalid('period_missing'),
  journals_reversal_fk: () => journalInvalid('reversal_missing'),
  journal_lines_one_side: () => journalInvalid('one_side_only'),
  journal_lines_txn_sign: () => journalInvalid('txn_sign'),
  fiscal_years_business_start_uq: fiscalYearInvalid,
  fiscal_years_pkey: fiscalYearInvalid,
  periods_business_start_uq: fiscalYearInvalid,
  periods_pkey: fiscalYearInvalid,
};

/** PostgreSQL's codes for a refusal by a unique index, a foreign key or a check. */
const REFUSALS = ['23505', '23503', '23514'];

const refusedBy = (error: unknown): string | null => {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    const { code, constraint, cause } = current as {
      code?: unknown;
      constraint?: unknown;
      cause?: unknown;
    };
    if (
      typeof code === 'string' &&
      REFUSALS.includes(code) &&
      typeof constraint === 'string'
    ) {
      return constraint;
    }
    current = cause;
  }
  return null;
};

/** Runs a write, turning a constraint's refusal into the error for its rule. */
const writing = async <T>(action: () => Promise<T>): Promise<T> => {
  try {
    return await action();
  } catch (error) {
    const rule = RULES[refusedBy(error) ?? ''];
    if (rule) throw rule();
    throw error;
  }
};

/** One table, reached only through the tenant scope. */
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

  /** `condition`, within the business of the tenant context. */
  where(condition?: SQL): SQL {
    return this.scope(condition);
  }

  all(condition?: SQL): Promise<Row<Table>[]> {
    return this.find(condition);
  }

  /** The columns every row is stamped with. */
  stamp() {
    const context = requireTenantContext();
    return {
      tenantId: context.tenantId,
      businessId: context.businessId,
      createdBy: context.userId ?? null,
    };
  }
}

const present = <T>(value: T | null): T | undefined =>
  value === null ? undefined : value;

export class PgLedgerRepository implements LedgerRepository {
  private readonly years: Rows<LedgerTables['fiscalYears']>;
  private readonly periods: Rows<LedgerTables['periods']>;
  private readonly journals: Rows<LedgerTables['journals']>;
  private readonly lines: Rows<LedgerTables['journalLines']>;
  private readonly exceptions: Rows<LedgerTables['postingExceptions']>;
  private readonly balances: Rows<LedgerTables['accountBalances']>;
  private readonly sequences: Rows<LedgerTables['journalSequences']>;

  /** `newId` makes row ids: a UUID v7 generator in production. */
  constructor(
    tables: LedgerTables,
    private readonly newId: () => string,
  ) {
    this.years = new Rows(tables.fiscalYears);
    this.periods = new Rows(tables.periods);
    this.journals = new Rows(tables.journals);
    this.lines = new Rows(tables.journalLines);
    this.exceptions = new Rows(tables.postingExceptions);
    this.balances = new Rows(tables.accountBalances);
    this.sequences = new Rows(tables.journalSequences);
  }

  // ── Years and periods ────────────────────────────────────────────────────

  async listFiscalYears(): Promise<FiscalYear[]> {
    return (await this.years.all())
      .map((row) => ({
        id: row.id,
        startDate: row.startDate,
        endDate: row.endDate,
      }))
      .sort((a, b) => (a.startDate < b.startDate ? -1 : 1));
  }

  async listPeriods(): Promise<Period[]> {
    return (await this.periods.all())
      .map((row) => ({
        id: row.id,
        fiscalYearId: row.fiscalYearId,
        index: row.index,
        startDate: row.startDate,
        endDate: row.endDate,
        status: row.status as PeriodStatus,
      }))
      .sort((a, b) => (a.startDate < b.startDate ? -1 : 1));
  }

  async insertFiscalYear(
    year: FiscalYear,
    periods: readonly Period[],
  ): Promise<void> {
    // Two years overlap when each starts before the other ends. A unique
    // index cannot say that; the caller holds the calendar for writing.
    const overlapping = await this.years.all(
      and(
        lte(this.years.it.startDate, year.endDate),
        gte(this.years.it.endDate, year.startDate),
      ),
    );
    if (overlapping.length > 0) throw fiscalYearInvalid();
    await writing(async () => {
      await this.years.tx.insert(this.years.it).values({
        ...this.years.stamp(),
        id: year.id,
        startDate: year.startDate,
        endDate: year.endDate,
      });
      await this.periods.tx.insert(this.periods.it).values(
        periods.map((period) => ({
          ...this.periods.stamp(),
          id: period.id,
          fiscalYearId: period.fiscalYearId,
          index: period.index,
          startDate: period.startDate,
          endDate: period.endDate,
          status: period.status,
        })),
      );
    });
  }

  async updatePeriodStatus(
    periodId: string,
    status: PeriodStatus,
  ): Promise<void> {
    const updated = await this.periods.tx
      .update(this.periods.it)
      .set({
        status,
        updatedAt: sql`now()`,
        version: sql`${this.periods.it.version} + 1`,
      })
      .where(this.periods.where(eq(this.periods.it.id, periodId)))
      .returning({ id: this.periods.it.id });
    if (updated.length === 0) {
      throw failure(
        LEDGER_ERRORS.PERIOD_NOT_FOUND,
        'The period was not found.',
        'not-found',
      );
    }
  }

  async lockCalendar(mode: 'read' | 'write'): Promise<void> {
    const context = requireTenantContext();
    const name = `ledger:calendar:${context.businessId}`;
    // Shared for posting, exclusive for changing a year or a period. Held
    // until the transaction ends.
    await takeAdvisoryLock(
      this.periods.tx,
      this.periods.it,
      name,
      mode === 'read' ? 'shared' : 'exclusive',
    );
  }

  // ── Events ───────────────────────────────────────────────────────────────

  async lockEvent(eventId: string): Promise<void> {
    const context = requireTenantContext();
    const name = `ledger:event:${context.businessId}:${eventId}`;
    await takeAdvisoryLock(this.journals.tx, this.journals.it, name);
  }

  async findEvent(eventId: string): Promise<EventRecord | null> {
    const [journal] = await this.journals.all(
      eq(this.journals.it.eventId, eventId),
    );
    if (journal) return { status: 'posted', journalId: journal.id };
    const [exception] = await this.exceptions.all(
      eq(this.exceptions.it.eventId, eventId),
    );
    return exception
      ? { status: 'exception', exceptionId: exception.id }
      : null;
  }

  // ── Journals ─────────────────────────────────────────────────────────────

  async nextJournalNumber(journalType: JournalType): Promise<string> {
    const table = this.sequences.it;
    // One statement: the row is locked while it counts, so two postings
    // never get the same number, and a rolled-back one gives its number back.
    const [row] = await this.sequences.tx
      .insert(table)
      .values({
        ...this.sequences.stamp(),
        id: this.newId(),
        journalType,
        lastNumber: 1,
      })
      .onConflictDoUpdate({
        target: [table.businessId, table.journalType],
        set: {
          lastNumber: sql`${table.lastNumber} + 1`,
          updatedAt: sql`now()`,
        },
      })
      .returning({ lastNumber: table.lastNumber });
    return `${journalType}-${String(row?.lastNumber ?? 0).padStart(6, '0')}`;
  }

  async insertJournal(journal: JournalEntry): Promise<void> {
    // Checked here so the caller is told at once; the trigger refuses the
    // same thing when the transaction commits, whatever code wrote it.
    const debits = Decimal.sum(journal.lines.map((line) => line.debit));
    const credits = Decimal.sum(journal.lines.map((line) => line.credit));
    if (journal.lines.length < 2 || !debits.equals(credits)) {
      throw journalInvalid('unbalanced');
    }

    await writing(async () => {
      await this.journals.tx.insert(this.journals.it).values({
        ...this.journals.stamp(),
        id: journal.id,
        number: journal.number,
        journalType: journal.journalType,
        postingDate: journal.postingDate,
        documentDate: journal.documentDate,
        periodId: journal.periodId,
        sourceProduct: journal.source.product,
        sourceDocumentType: journal.source.documentType,
        sourceDocumentId: journal.source.documentId,
        eventId: journal.source.eventId,
        currency: journal.currency,
        exchangeRate: journal.exchangeRate,
        reversalOf: journal.reversalOf ?? null,
      });
      await this.lines.tx.insert(this.lines.it).values(
        journal.lines.map((line, index) => ({
          ...this.lines.stamp(),
          id: this.newId(),
          journalId: journal.id,
          lineNo: index + 1,
          accountId: line.accountId,
          debit: line.debit,
          credit: line.credit,
          amountTxn: line.amountTxn,
          branchId: line.branchId,
          departmentId: line.departmentId ?? null,
          projectId: line.projectId ?? null,
          costCenterId: line.costCenterId ?? null,
          warehouseId: line.warehouseId ?? null,
          contactId: line.contactId ?? null,
          taxCode: line.taxCode ?? null,
          taxBase: line.taxBase ?? null,
          paymentAllocationId: line.paymentAllocationId ?? null,
          memo: line.memo ?? null,
        })),
      );
    });

    // The balances, in the same transaction: one row per account, period,
    // branch, currency and contact, added to where it exists.
    const table = this.balances.it;
    const sums = new Map<string, AccountBalance>();
    for (const line of journal.lines) {
      const key = `${line.accountId}|${line.branchId}|${line.contactId ?? ''}`;
      const sum = sums.get(key);
      sums.set(key, {
        accountId: line.accountId,
        periodId: journal.periodId,
        branchId: line.branchId,
        currency: journal.currency,
        ...(line.contactId === undefined ? {} : { contactId: line.contactId }),
        debit: Decimal.from(sum?.debit ?? '0')
          .plus(line.debit)
          .toString(),
        credit: Decimal.from(sum?.credit ?? '0')
          .plus(line.credit)
          .toString(),
        amountTxn: Decimal.from(sum?.amountTxn ?? '0')
          .plus(line.amountTxn)
          .toString(),
      });
    }
    await this.balances.tx
      .insert(table)
      .values(
        [...sums.values()].map(({ contactId, ...sum }) => ({
          ...this.balances.stamp(),
          id: this.newId(),
          ...sum,
          contactKey: contactId ?? '',
        })),
      )
      .onConflictDoUpdate({
        target: [
          table.businessId,
          table.accountId,
          table.periodId,
          table.branchId,
          table.currency,
          table.contactKey,
        ],
        set: {
          debit: sql`${table.debit} + excluded.debit`,
          credit: sql`${table.credit} + excluded.credit`,
          amountTxn: sql`${table.amountTxn} + excluded.amount_txn`,
          updatedAt: sql`now()`,
          version: sql`${table.version} + 1`,
        },
      });
  }

  async findJournal(journalId: string): Promise<JournalEntry | null> {
    const [row] = await this.journals.all(eq(this.journals.it.id, journalId));
    if (!row) return null;
    const lines = await this.lines.tx
      .select()
      .from(this.lines.it)
      .where(this.lines.where(eq(this.lines.it.journalId, journalId)))
      .orderBy(asc(this.lines.it.lineNo));
    const journal: JournalEntry = {
      journalType: row.journalType as JournalType,
      postingDate: row.postingDate,
      documentDate: row.documentDate,
      periodId: row.periodId,
      source: {
        product: row.sourceProduct,
        documentType: row.sourceDocumentType,
        documentId: row.sourceDocumentId,
        eventId: row.eventId,
      },
      currency: row.currency,
      exchangeRate: canonical(row.exchangeRate),
      lines: lines.map((line) => {
        const mapped: JournalLine = {
          accountId: line.accountId,
          debit: canonical(line.debit),
          credit: canonical(line.credit),
          amountTxn: canonical(line.amountTxn),
          branchId: line.branchId,
        };
        // Only what the line has: an absent dimension is absent, not null.
        const optional = {
          departmentId: present(line.departmentId),
          projectId: present(line.projectId),
          costCenterId: present(line.costCenterId),
          warehouseId: present(line.warehouseId),
          contactId: present(line.contactId),
          taxCode: present(line.taxCode),
          taxBase: line.taxBase === null ? undefined : canonical(line.taxBase),
          paymentAllocationId: present(line.paymentAllocationId),
          memo: present(line.memo),
        };
        for (const [key, value] of Object.entries(optional)) {
          if (value !== undefined) {
            (mapped as unknown as Record<string, string>)[key] = value;
          }
        }
        return mapped;
      }),
      ...(row.reversalOf === null ? {} : { reversalOf: row.reversalOf }),
      id: row.id,
      number: row.number,
      status: 'POSTED',
    };
    return journal;
  }

  async findReversalOf(journalId: string): Promise<string | null> {
    const [row] = await this.journals.all(
      eq(this.journals.it.reversalOf, journalId),
    );
    return row?.id ?? null;
  }

  async hasPostings(accountId: string): Promise<boolean> {
    const rows = await this.lines.tx
      .select({ id: this.lines.it.id })
      .from(this.lines.it)
      .where(this.lines.where(eq(this.lines.it.accountId, accountId)))
      .limit(1);
    return rows.length > 0;
  }

  // ── Posting exceptions ───────────────────────────────────────────────────

  private toException(
    row: Row<LedgerTables['postingExceptions']>,
  ): StoredException {
    return {
      id: row.id,
      eventId: row.eventId,
      eventType: row.eventType,
      reason: row.reason as PostingExceptionReason,
      line: row.line,
      subject: row.subject,
      intent: JSON.parse(row.intent) as JournalIntent,
      status: row.status as StoredException['status'],
      journalId: row.journalId,
      attempts: row.attempts,
    };
  }

  async insertException(exception: StoredException): Promise<void> {
    // An event with a journal has no exception. The caller holds the
    // event's lock, so nothing can post it between this read and the write.
    const [posted] = await this.journals.all(
      eq(this.journals.it.eventId, exception.eventId),
    );
    if (posted) throw eventDuplicate();
    await writing(() =>
      this.exceptions.tx.insert(this.exceptions.it).values({
        ...this.exceptions.stamp(),
        id: exception.id,
        eventId: exception.eventId,
        eventType: exception.eventType,
        reason: exception.reason,
        line: exception.line,
        subject: exception.subject,
        intent: JSON.stringify(exception.intent),
        status: exception.status,
        journalId: exception.journalId,
        attempts: exception.attempts,
      }),
    );
  }

  async findException(exceptionId: string): Promise<StoredException | null> {
    const [row] = await this.exceptions.all(
      eq(this.exceptions.it.id, exceptionId),
    );
    return row ? this.toException(row) : null;
  }

  async listOpenExceptions(): Promise<StoredException[]> {
    const rows = await this.exceptions.tx
      .select()
      .from(this.exceptions.it)
      .where(this.exceptions.where(eq(this.exceptions.it.status, 'OPEN')))
      .orderBy(asc(this.exceptions.it.createdAt), asc(this.exceptions.it.id));
    return rows.map((row) => this.toException(row));
  }

  async updateException(exception: StoredException): Promise<void> {
    const table = this.exceptions.it;
    // The event and what it asked for are not in the patch.
    const updated = await this.exceptions.tx
      .update(table)
      .set({
        reason: exception.reason,
        line: exception.line,
        subject: exception.subject,
        status: exception.status,
        journalId: exception.journalId,
        attempts: exception.attempts,
        updatedAt: sql`now()`,
        version: sql`${table.version} + 1`,
      })
      .where(this.exceptions.where(eq(table.id, exception.id)))
      .returning({ id: table.id });
    if (updated.length === 0) {
      throw failure(
        LEDGER_ERRORS.EXCEPTION_NOT_FOUND,
        'The posting exception was not found.',
        'not-found',
      );
    }
  }

  // ── Balances ─────────────────────────────────────────────────────────────

  async listBalances(): Promise<AccountBalance[]> {
    return (await this.balances.all())
      .map((row) => ({
        accountId: row.accountId,
        periodId: row.periodId,
        branchId: row.branchId,
        currency: row.currency,
        ...(row.contactKey === '' ? {} : { contactId: row.contactKey }),
        debit: canonical(row.debit),
        credit: canonical(row.credit),
        amountTxn: canonical(row.amountTxn),
      }))
      .sort(byBalanceKey);
  }

  async computeBalances(): Promise<AccountBalance[]> {
    const lines = this.lines.it;
    const journals = this.journals.it;
    const rows = await this.lines.tx
      .select({
        accountId: lines.accountId,
        periodId: journals.periodId,
        branchId: lines.branchId,
        currency: journals.currency,
        contactId: lines.contactId,
        debit: sql<string>`sum(${lines.debit})`,
        credit: sql<string>`sum(${lines.credit})`,
        amountTxn: sql<string>`sum(${lines.amountTxn})`,
      })
      .from(lines)
      .innerJoin(
        journals,
        and(
          eq(journals.id, lines.journalId),
          eq(journals.businessId, lines.businessId),
        ),
      )
      .where(and(this.lines.where(), this.journals.where()))
      .groupBy(
        lines.accountId,
        journals.periodId,
        lines.branchId,
        journals.currency,
        lines.contactId,
      );
    return rows
      .map((row) => ({
        accountId: row.accountId,
        periodId: row.periodId,
        branchId: row.branchId,
        currency: row.currency,
        ...(row.contactId === null ? {} : { contactId: row.contactId }),
        debit: canonical(row.debit),
        credit: canonical(row.credit),
        amountTxn: canonical(row.amountTxn),
      }))
      .sort(byBalanceKey);
  }

  /** The account and the branch of a line, as a report may ask for them. */
  private ofLines(filter: { accountId?: string; branchId?: string }): SQL {
    const lines = this.lines.it;
    return this.lines.where(
      and(
        filter.accountId === undefined
          ? undefined
          : eq(lines.accountId, filter.accountId),
        filter.branchId === undefined
          ? undefined
          : eq(lines.branchId, filter.branchId),
      ),
    );
  }

  async listJournals(
    filter: Parameters<LedgerRepository['listJournals']>[0],
  ): Promise<JournalSummary[]> {
    const lines = this.lines.it;
    const journals = this.journals.it;
    const { after, branchId, journalType, withinBranches } = filter;
    /** The journal's lines that also meet a condition. */
    const linesWhere = (condition: SQL | undefined) =>
      this.lines.tx
        .select({ found: sql`1` })
        .from(lines)
        .where(
          this.lines.where(and(eq(lines.journalId, journals.id), condition)),
        );
    const rows = await this.journals.tx
      .select()
      .from(journals)
      .where(
        this.journals.where(
          and(
            gte(journals.postingDate, filter.from),
            lte(journals.postingDate, filter.to),
            journalType === undefined
              ? undefined
              : eq(journals.journalType, journalType),
            branchId === undefined
              ? undefined
              : exists(linesWhere(eq(lines.branchId, branchId))),
            withinBranches === undefined
              ? undefined
              : notExists(
                  linesWhere(notInArray(lines.branchId, [...withinBranches])),
                ),
            after === undefined
              ? undefined
              : or(
                  lt(journals.postingDate, after.postingDate),
                  and(
                    eq(journals.postingDate, after.postingDate),
                    lt(journals.id, after.id),
                  ),
                ),
          ),
        ),
      )
      .orderBy(desc(journals.postingDate), desc(journals.id))
      .limit(filter.limit);
    if (rows.length === 0) return [];
    const totals = await this.lines.tx
      .select({
        journalId: lines.journalId,
        total: sql<string>`sum(${lines.debit})`,
      })
      .from(lines)
      .where(
        this.lines.where(
          inArray(
            lines.journalId,
            rows.map((row) => row.id),
          ),
        ),
      )
      .groupBy(lines.journalId);
    const totalOf = new Map(totals.map((row) => [row.journalId, row.total]));
    return rows.map((row) => ({
      id: row.id,
      number: row.number,
      journalType: row.journalType as JournalType,
      postingDate: row.postingDate,
      documentDate: row.documentDate,
      source: {
        product: row.sourceProduct,
        documentType: row.sourceDocumentType,
        documentId: row.sourceDocumentId,
      },
      currency: row.currency,
      total: canonical(totalOf.get(row.id) ?? '0'),
      ...(row.reversalOf === null ? {} : { reversalOf: row.reversalOf }),
    }));
  }

  async listLines(filter: {
    from: string;
    to: string;
    accountId?: string;
    branchId?: string;
  }): Promise<LedgerLine[]> {
    const lines = this.lines.it;
    const journals = this.journals.it;
    const rows = await this.lines.tx
      .select({
        journalId: journals.id,
        journalNumber: journals.number,
        journalType: journals.journalType,
        postingDate: journals.postingDate,
        documentType: journals.sourceDocumentType,
        documentId: journals.sourceDocumentId,
        lineNo: lines.lineNo,
        accountId: lines.accountId,
        debit: lines.debit,
        credit: lines.credit,
        branchId: lines.branchId,
        contactId: lines.contactId,
        memo: lines.memo,
      })
      .from(lines)
      .innerJoin(
        journals,
        and(
          eq(journals.id, lines.journalId),
          eq(journals.businessId, lines.businessId),
        ),
      )
      .where(
        and(
          this.ofLines(filter),
          this.journals.where(
            and(
              gte(journals.postingDate, filter.from),
              lte(journals.postingDate, filter.to),
            ),
          ),
        ),
      );
    return rows
      .map((row): LedgerLine => {
        const { contactId, memo, ...line } = row;
        return {
          ...line,
          journalType: row.journalType as JournalType,
          debit: canonical(row.debit),
          credit: canonical(row.credit),
          ...(contactId === null ? {} : { contactId }),
          ...(memo === null ? {} : { memo }),
        };
      })
      .sort(byLineOrder);
  }

  async sumLinesBefore(filter: {
    before: string;
    accountId?: string;
    branchId?: string;
  }): Promise<AccountOpening[]> {
    const lines = this.lines.it;
    const journals = this.journals.it;
    const rows = await this.lines.tx
      .select({
        accountId: lines.accountId,
        debit: sql<string>`sum(${lines.debit})`,
        credit: sql<string>`sum(${lines.credit})`,
      })
      .from(lines)
      .innerJoin(
        journals,
        and(
          eq(journals.id, lines.journalId),
          eq(journals.businessId, lines.businessId),
        ),
      )
      .where(
        and(
          this.ofLines(filter),
          this.journals.where(lt(journals.postingDate, filter.before)),
        ),
      )
      .groupBy(lines.accountId);
    return rows
      .map((row) => ({
        accountId: row.accountId,
        debit: canonical(row.debit),
        credit: canonical(row.credit),
      }))
      .sort((a, b) => (a.accountId < b.accountId ? -1 : 1));
  }

  async sumBalances(filter: {
    accountId?: string;
    through?: string;
    byContact?: boolean;
  }): Promise<AccountTotal[]> {
    const balances = this.balances.it;
    const periods = this.periods.it;
    // Summed across contacts unless each contact's share is asked for.
    const byContact = filter.byContact === true;
    const rows = await this.balances.tx
      .select({
        accountId: balances.accountId,
        branchId: balances.branchId,
        currency: balances.currency,
        contactKey: byContact ? balances.contactKey : sql<string>`''`,
        debit: sql<string>`sum(${balances.debit})`,
        credit: sql<string>`sum(${balances.credit})`,
        amountTxn: sql<string>`sum(${balances.amountTxn})`,
      })
      .from(balances)
      .innerJoin(
        periods,
        and(
          eq(periods.id, balances.periodId),
          eq(periods.businessId, balances.businessId),
        ),
      )
      .where(
        and(
          this.balances.where(
            filter.accountId === undefined
              ? undefined
              : eq(balances.accountId, filter.accountId),
          ),
          this.periods.where(
            filter.through === undefined
              ? undefined
              : lte(periods.endDate, filter.through),
          ),
        ),
      )
      .groupBy(
        ...[balances.accountId, balances.branchId, balances.currency],
        ...(byContact ? [balances.contactKey] : []),
      );
    return rows
      .map((row) => ({
        accountId: row.accountId,
        branchId: row.branchId,
        currency: row.currency,
        ...(row.contactKey === '' ? {} : { contactId: row.contactKey }),
        debit: canonical(row.debit),
        credit: canonical(row.credit),
        amountTxn: canonical(row.amountTxn),
      }))
      .sort(byTotalKey);
  }

  async replaceBalances(balances: readonly AccountBalance[]): Promise<void> {
    await this.balances.tx
      .delete(this.balances.it)
      .where(this.balances.where());
    if (balances.length === 0) return;
    await this.balances.tx.insert(this.balances.it).values(
      balances.map(({ contactId, ...balance }) => ({
        ...this.balances.stamp(),
        id: this.newId(),
        ...balance,
        contactKey: contactId ?? '',
      })),
    );
  }
}

export const createPgLedgerUnitOfWork = (
  database: Database,
): LedgerUnitOfWork => ({
  tenant: (scope, action) =>
    runWithTenantContext(
      { tenantId: scope.tenantId, businessId: scope.businessId },
      () => withTenantTransaction(database, action),
    ),
});
