import type {
  AccountBalance,
  LedgerRepository,
  LedgerUnitOfWork,
  StoredException,
} from '@hk/core/ledger/application';
import type {
  EventRecord,
  FiscalYear,
  JournalEntry,
  Period,
} from '@hk/core/ledger/domain';
import type { Database } from '@hk/platform/db';
import { notImplemented } from './not-implemented';
import type { LedgerTables } from './schema';

/**
 * The ledger on PostgreSQL.
 *
 * Everything goes through ScopedRepository, inside a tenant transaction:
 * every query is filtered by the business in the tenant context, and
 * row-level security refuses anything else.
 */
export class PgLedgerRepository implements LedgerRepository {
  /** `newId` makes row ids: a UUID v7 generator in production. */
  constructor(tables: LedgerTables, newId: () => string) {
    void tables;
    void newId;
  }

  listFiscalYears(): Promise<FiscalYear[]> {
    return notImplemented();
  }

  listPeriods(): Promise<Period[]> {
    return notImplemented();
  }

  insertFiscalYear(): Promise<void> {
    return notImplemented();
  }

  updatePeriodStatus(): Promise<void> {
    return notImplemented();
  }

  lockCalendar(): Promise<void> {
    return notImplemented();
  }

  lockEvent(): Promise<void> {
    return notImplemented();
  }

  findEvent(): Promise<EventRecord | null> {
    return notImplemented();
  }

  nextJournalNumber(): Promise<string> {
    return notImplemented();
  }

  insertJournal(): Promise<void> {
    return notImplemented();
  }

  findJournal(): Promise<JournalEntry | null> {
    return notImplemented();
  }

  findReversalOf(): Promise<string | null> {
    return notImplemented();
  }

  hasPostings(): Promise<boolean> {
    return notImplemented();
  }

  insertException(): Promise<void> {
    return notImplemented();
  }

  findException(): Promise<StoredException | null> {
    return notImplemented();
  }

  listOpenExceptions(): Promise<StoredException[]> {
    return notImplemented();
  }

  updateException(): Promise<void> {
    return notImplemented();
  }

  listBalances(): Promise<AccountBalance[]> {
    return notImplemented();
  }

  computeBalances(): Promise<AccountBalance[]> {
    return notImplemented();
  }

  replaceBalances(): Promise<void> {
    return notImplemented();
  }
}

export const createPgLedgerUnitOfWork: (
  database: Database,
) => LedgerUnitOfWork = () => ({ tenant: () => notImplemented() });
