import type { Account } from '@hk/core/accounts/domain';
import type {
  BusinessOwnership,
  CollectiveAccounts,
  AccountOpening,
  AccountTotal,
  EventRecord,
  FiscalYear,
  JournalEntry,
  JournalIntent,
  JournalType,
  LedgerLine,
  Period,
  PeriodStatus,
  PostingExceptionReason,
  PostingRule,
  RevaluationClasses,
} from '@hk/core/ledger/domain';
import type { RoundingMode } from '@hk/platform/universal';

/** One business of one account. */
export interface BusinessScope {
  tenantId: string;
  businessId: string;
}

/**
 * Who is acting, as the gateway established it (core/identity's
 * `authorize`). The ledger trusts it and does not look it up again.
 */
export interface Actor {
  userId: string;
  isOwner: boolean;
  permissions: readonly string[];
  /** The branches the person is limited to. Null or left out means every branch. */
  branchIds?: readonly string[] | null;
}

/**
 * Runs ledger work as one unit, inside one business: a tenant transaction
 * on the server. Everything done inside it is kept together or not at all:
 * a journal, its lines, its balances and its number. Called inside an open
 * unit of work for the same business, it joins it.
 */
export interface LedgerUnitOfWork {
  tenant<T>(scope: BusinessScope, action: () => Promise<T>): Promise<T>;
}

/** The running totals of one account, in one period, branch and currency. */
export interface AccountBalance {
  accountId: string;
  periodId: string;
  branchId: string;
  /** The currency of the documents the lines came from. */
  currency: string;
  /**
   * The contact the lines name, when they name one: each contact's
   * share of an account is a balance of its own (ADR 0034).
   */
  contactId?: string;
  /** Functional currency. */
  debit: string;
  credit: string;
  /** The documents' currency, signed: positive for a debit. */
  amountTxn: string;
}

/** An event the engine could not post, kept for an accountant to fix. */
export interface StoredException {
  id: string;
  eventId: string;
  eventType: string;
  reason: PostingExceptionReason;
  /** The intent line it is about, counted from 1, or null. */
  line: number | null;
  /** The kind of line or the role involved. Never an amount. */
  subject: string | null;
  /** What the event asked for, so it can be tried again. */
  intent: JournalIntent;
  status: 'OPEN' | 'RESOLVED';
  /** The journal the event gave in the end, once resolved. */
  journalId: string | null;
  /** How many times it has been tried. */
  attempts: number;
}

/** A journal as a list shows it: without its lines. */
export interface JournalSummary {
  id: string;
  number: string;
  journalType: JournalType;
  postingDate: string;
  documentDate: string;
  source: { product: string; documentType: string; documentId: string };
  /** The currency of the document. */
  currency: string;
  /** The sum of its debits, in the currency of the books. */
  total: string;
  reversalOf?: string;
}

/** Where a page of journals ended: the last journal on it. */
export interface JournalPosition {
  postingDate: string;
  id: string;
}

/**
 * The ledger of the current business. Every implementation passes
 * ledgerRepositoryConformance. Calls run inside LedgerUnitOfWork.tenant.
 *
 * Amounts are decimal text. An amount read back equals the one stored, in
 * its shortest form: "100", not "100.00".
 */
export interface LedgerRepository {
  /** By start date. */
  listFiscalYears(): Promise<FiscalYear[]>;
  /** Every period of every year, by start date. */
  listPeriods(): Promise<Period[]>;
  /**
   * Stores a year and its periods, all or none. Rejects with
   * LEDGER_FISCAL_YEAR_INVALID when a year or a period would overlap one
   * that exists.
   */
  insertFiscalYear(year: FiscalYear, periods: readonly Period[]): Promise<void>;
  /** Rejects with LEDGER_PERIOD_NOT_FOUND when there is no such period. */
  updatePeriodStatus(periodId: string, status: PeriodStatus): Promise<void>;
  /**
   * Holds the business's calendar until the unit of work ends. Anything
   * that posts takes it to "read": many may post at once. Anything that
   * changes a year or a period takes it to "write" and waits for every
   * posting under way, so no journal lands in a period that closed while
   * it was being posted.
   */
  lockCalendar(mode: 'read' | 'write'): Promise<void>;

  /**
   * Makes every other unit of work for the same event wait until this one
   * ends. Events are delivered at least once, and two deliveries can
   * arrive together.
   */
  lockEvent(eventId: string): Promise<void>;
  /** What the ledger holds for an event: its journal, else its exception. */
  findEvent(eventId: string): Promise<EventRecord | null>;

  /** The next number of the business's sequence for a type, with no gaps. */
  nextJournalNumber(journalType: JournalType): Promise<string>;
  /**
   * Stores a journal with its lines and adds them to the balances, all or
   * none. A journal is never changed or removed afterwards. Rejects with
   * LEDGER_EVENT_DUPLICATE when the ledger has a journal for the event,
   * LEDGER_ALREADY_REVERSED when the journal it reverses has a reversal,
   * and LEDGER_JOURNAL_INVALID when its debits and credits differ or it
   * names a period that does not exist.
   */
  insertJournal(journal: JournalEntry): Promise<void>;
  findJournal(journalId: string): Promise<JournalEntry | null>;
  /**
   * Journals posted from one date to another, both included: the latest
   * first, by posting date, then id.
   *
   * - `branchId` keeps those with a line of that branch.
   * - `withinBranches` keeps those whose every line is of one of these.
   * - `after` starts after that place in the order.
   */
  listJournals(filter: {
    from: string;
    to: string;
    limit: number;
    journalType?: JournalType;
    branchId?: string;
    withinBranches?: readonly string[];
    after?: JournalPosition;
  }): Promise<JournalSummary[]>;
  /** The journal that reverses this one, or null. */
  findReversalOf(journalId: string): Promise<string | null>;
  /** Whether a journal line has ever been posted to the account. */
  hasPostings(accountId: string): Promise<boolean>;

  /** Rejects with LEDGER_EVENT_DUPLICATE when the event has an exception already. */
  insertException(exception: StoredException): Promise<void>;
  findException(exceptionId: string): Promise<StoredException | null>;
  /** Unresolved ones, oldest first. */
  listOpenExceptions(): Promise<StoredException[]>;
  /** Saves its reason, line, subject, status, journal and attempts. */
  updateException(exception: StoredException): Promise<void>;

  /** The stored balances, by account, period, branch, currency and contact. */
  listBalances(): Promise<AccountBalance[]>;
  /** The balances as the journal lines give them, in the same order. */
  computeBalances(): Promise<AccountBalance[]>;
  /** Replaces every stored balance. For the rebuild only. */
  replaceBalances(balances: readonly AccountBalance[]): Promise<void>;
  /**
   * What accounts hold, summed over periods: one total per account, branch
   * and currency, by account, then branch, then currency. `accountId`
   * keeps one account's; `through` keeps the periods that end on or
   * before that date. `byContact` gives each contact's share as a total
   * of its own, after the share that names no contact.
   */
  sumBalances(filter: {
    accountId?: string;
    through?: string;
    byContact?: boolean;
  }): Promise<AccountTotal[]>;
  /**
   * The journal lines posted from one date to another, both included, by
   * posting date, then journal number, then place in the journal.
   * `accountId` and `branchId` keep one account's, one branch's.
   */
  listLines(filter: {
    from: string;
    to: string;
    accountId?: string;
    branchId?: string;
  }): Promise<LedgerLine[]>;
  /**
   * What accounts held before a date: the sum of every line posted
   * earlier, by account. Accounts with no earlier line are left out.
   */
  sumLinesBefore(filter: {
    before: string;
    accountId?: string;
    branchId?: string;
  }): Promise<AccountOpening[]>;
}

/**
 * Today's date where the business is: "2026-03-20" (ADR 0059).
 *
 * It is asked inside the unit of work the ledger has open for the
 * business, every time it is needed, so it may read that business: its
 * time zone decides the date. One function then serves every business,
 * and one ledger does. On the server it is core/tenancy's
 * `createBusinessToday`.
 *
 * It may answer at once or with a promise. When it rejects, the posting
 * that asked is refused with that error and nothing is stored.
 */
export type Today = () => string | Promise<string>;

/** What a business's country, settings and clock say about its books. */
export interface LedgerProfile {
  /** The currency the business keeps its books in. */
  functionalCurrency: string;
  /**
   * Who owns the business, as its legal form says: where its starting
   * money goes (ADR 0142). Left out until the code of ADR 0142 gives it.
   */
  ownership?: BusinessOwnership;
  /** The business's posting rules: the pack's, with its own changes. */
  rules: readonly PostingRule[];
  /** Nothing is posted on or before this date. */
  lockDate: string | null;
  /** Whether an event dated in a closed period is moved to an open date. */
  redirectClosedPeriods: boolean;
  /** How amounts are rounded to the functional currency. The pack's choice. */
  rounding?: RoundingMode;
  /**
   * Which accounts are revalued when they hold foreign money, by subtype.
   * The pack's. Left out, the business cannot revalue.
   */
  revaluation?: RevaluationClasses;
}

/**
 * Where the profile of the current business comes from: on the server, its
 * country's pack and its settings. Called inside LedgerUnitOfWork.tenant.
 */
export interface LedgerProfiles {
  current(): Promise<LedgerProfile>;
}

/**
 * The chart of accounts of the current business. On the server this is
 * core/accounts' repository, read in the same transaction. Called inside
 * LedgerUnitOfWork.tenant.
 */
export interface ChartReader {
  chart(): Promise<Account[]>;
}

/**
 * The collective accounts contacts have chosen, other than their role's:
 * on the server this is core/contacts. Called inside LedgerUnitOfWork.tenant.
 */
export interface CollectiveAccountsReader {
  /**
   * For each of these contacts and the kind of its account, the account its
   * receivables or payables go to. A contact that keeps its role's account
   * is left out.
   */
  forContacts(contactIds: readonly string[]): Promise<CollectiveAccounts>;
}

/**
 * The business the ledger belongs to. On the server this is core/tenancy.
 * Called inside LedgerUnitOfWork.tenant.
 */
export interface BusinessGate {
  /** Rejects when the person may not be in the business now. */
  enter(actor: Actor): Promise<void>;
}

/** Something done to the books by a person, for the business's audit trail. */
export interface LedgerAuditEvent {
  actorUserId: string;
  action: 'create' | 'update';
  /** "core.journal", "core.fiscal_year", "core.period" or "core.posting_exception". */
  entityType: string;
  entityId: string;
  /** Numbers, dates and choices from fixed lists. Never an amount. */
  details: Record<string, string | number | boolean | null>;
}

/**
 * Where what people do to the books is recorded. On the server this is the
 * business's audit log (core/audit). Called inside LedgerUnitOfWork.tenant,
 * so the record commits with the change or not at all.
 */
export interface LedgerAudit {
  record(scope: BusinessScope, event: LedgerAuditEvent): Promise<void>;
}

/**
 * Where a journal is announced once it is posted (ADR 0113). On the server
 * this is `core.journal.posted` on core's outbox, so a product can link the
 * journal to its document.
 *
 * Called inside the unit of work that stores the journal, right after it is
 * stored, whatever made it: an event, an exception tried again, a journal
 * entered by hand, a reversal, a revaluation, opening balances, a contact's
 * opening balance or an account's balance moved. So the announcement is kept
 * with the journal or not at all, and a journal is announced once.
 */
export interface LedgerEvents {
  journalPosted(journal: JournalEntry): Promise<void>;
}
