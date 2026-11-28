import type {
  FiscalYear,
  JournalEntry,
  JournalIntent,
  JournalLine,
  JournalType,
  Period,
  PostingExceptionReason,
} from '@hk/core/ledger/domain';
import { notImplemented } from './not-implemented';
import type {
  AccountBalance,
  Actor,
  BusinessGate,
  BusinessScope,
  ChartReader,
  LedgerAudit,
  LedgerProfiles,
  LedgerRepository,
  LedgerUnitOfWork,
  StoredException,
} from './ports';

/**
 * The books of a business: posting, periods, reversal, and the balances.
 *
 * The rules are core/ledger/domain's. A use case gathers what the rules
 * need (the chart, the periods, the business's rules and settings), has
 * the journal planned, and stores it with its number and its balances, in
 * one unit of work.
 *
 * None of it runs offline. A device keeps its own documents and sends
 * them; the books are kept on the server, in one place.
 */
export const LEDGER_USE_CASES = {
  postEvent: { name: 'core.ledger.post_event', offline: false },
  retryException: { name: 'core.ledger.retry_exception', offline: false },
  postManualJournal: {
    name: 'core.ledger.post_manual_journal',
    offline: false,
  },
  reverseJournal: { name: 'core.ledger.reverse_journal', offline: false },
  openFiscalYear: { name: 'core.ledger.open_fiscal_year', offline: false },
  changePeriodStatus: {
    name: 'core.ledger.change_period_status',
    offline: false,
  },
  getJournal: { name: 'core.ledger.get_journal', offline: false },
  listPeriods: { name: 'core.ledger.list_periods', offline: false },
  listOpenExceptions: {
    name: 'core.ledger.list_open_exceptions',
    offline: false,
  },
  listBalances: { name: 'core.ledger.list_balances', offline: false },
  verifyBalances: { name: 'core.ledger.verify_balances', offline: false },
  rebuildBalances: { name: 'core.ledger.rebuild_balances', offline: false },
} as const;

/** The permissions of the books (@hk/contracts/permissions). The owner needs none. */
export const LEDGER_PERMISSIONS = {
  viewJournals: 'journals:view',
  createJournals: 'journals:create',
  reverseJournals: 'journals:reverse',
  viewPeriods: 'periods:view',
  softClosePeriods: 'periods:soft_close',
  closePeriods: 'periods:close',
  reopenPeriods: 'periods:reopen',
} as const;

export interface LedgerOptions {
  ledger: LedgerRepository;
  chart: ChartReader;
  profiles: LedgerProfiles;
  gate: BusinessGate;
  unitOfWork: LedgerUnitOfWork;
  /** Makes ids: a UUID v7 generator in production. */
  newId: () => string;
  /** Optional: where what people do is recorded. */
  audit?: LedgerAudit;
}

interface InBusiness {
  scope: BusinessScope;
  actor: Actor;
}

/** What became of an event. */
export type PostEventResult =
  | {
      outcome: 'posted';
      journal: JournalEntry;
      /** The date the event asked for, when the journal was moved off it. */
      redirectedFrom: string | null;
    }
  /** The ledger already had its journal: nothing was posted again. */
  | { outcome: 'duplicate'; journalId: string }
  | {
      outcome: 'exception';
      exceptionId: string;
      reason: PostingExceptionReason;
    };

/** A journal an accountant enters by hand. */
export interface ManualJournalInput {
  journalType: JournalType;
  postingDate: string;
  /** The posting date when left out. */
  documentDate?: string;
  currency: string;
  exchangeRate: string;
  lines: JournalLine[];
}

export interface BalanceDifference {
  accountId: string;
  periodId: string;
  branchId: string;
  currency: string;
  /** Null when the balance is missing on that side. */
  stored: { debit: string; credit: string; amountTxn: string } | null;
  computed: { debit: string; credit: string; amountTxn: string } | null;
}

export interface LedgerService {
  /**
   * Posts what a product's event asks for. Called by the event's consumer,
   * not by a person. The same event again gives "duplicate". An event that
   * cannot be posted is kept as a posting exception, and this still
   * succeeds: the event is not lost and is not delivered again for nothing.
   */
  postEvent(input: {
    scope: BusinessScope;
    intent: JournalIntent;
  }): Promise<PostEventResult>;
  /** Tries a posting exception again, once its cause is fixed. */
  retryException(
    input: InBusiness & { exceptionId: string },
  ): Promise<PostEventResult>;
  /**
   * Posts a journal entered by hand. `requestId` makes it safe to send
   * twice: the second time gives the journal of the first.
   */
  postManualJournal(
    input: InBusiness & { requestId: string; journal: ManualJournalInput },
  ): Promise<{ journal: JournalEntry; replayed: boolean }>;
  /** Posts the journal that reverses another. Safe to send twice, as above. */
  reverseJournal(
    input: InBusiness & {
      journalId: string;
      postingDate: string;
      requestId: string;
    },
  ): Promise<{ journal: JournalEntry; replayed: boolean }>;
  openFiscalYear(
    input: InBusiness & { startDate: unknown },
  ): Promise<{ fiscalYear: FiscalYear; periods: Period[] }>;
  changePeriodStatus(
    input: InBusiness & { periodId: string; to: unknown },
  ): Promise<Period>;
  getJournal(input: InBusiness & { journalId: string }): Promise<JournalEntry>;
  listPeriods(input: InBusiness): Promise<Period[]>;
  listOpenExceptions(input: InBusiness): Promise<StoredException[]>;
  listBalances(input: InBusiness): Promise<AccountBalance[]>;
  /**
   * Compares the stored balances with what the journal lines give. For the
   * nightly check: any difference is a fault to alert on.
   */
  verifyBalances(input: {
    scope: BusinessScope;
  }): Promise<{ matches: boolean; differences: BalanceDifference[] }>;
  /** Replaces the stored balances with what the journal lines give. */
  rebuildBalances(input: {
    scope: BusinessScope;
  }): Promise<{ balances: number }>;
}

export const createLedger: (options: LedgerOptions) => LedgerService = () =>
  notImplemented();
