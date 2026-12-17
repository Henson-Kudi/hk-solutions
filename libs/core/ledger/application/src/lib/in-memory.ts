import type { Account } from '@hk/core/accounts/domain';
import {
  LEDGER_ERRORS,
  TEST_FUNCTIONAL_CURRENCY,
  TEST_POSTING_RULES,
  createTestLedgerChart,
  type AccountOpening,
  type AccountTotal,
  type FiscalYear,
  type JournalEntry,
  type JournalLine,
  type LedgerLine,
  type Period,
} from '@hk/core/ledger/domain';
import { Decimal, DomainError } from '@hk/platform/universal';
import type {
  AccountBalance,
  Actor,
  BusinessGate,
  BusinessScope,
  ChartReader,
  LedgerAudit,
  LedgerAuditEvent,
  LedgerEvents,
  LedgerProfile,
  LedgerProfiles,
  LedgerRepository,
  LedgerUnitOfWork,
  StoredException,
} from './ports';

/**
 * In-memory storage for the ledger, and stand-ins for what it asks of
 * other parts of the system. For tests.
 *
 * It keeps the same walls the database does: a ledger can be reached only
 * inside `unitOfWork.tenant`, a unit of work that fails leaves nothing
 * behind, and what the table's indexes and triggers refuse is refused here.
 */

const keyOf = (scope: BusinessScope): string =>
  `${scope.tenantId}/${scope.businessId}`;

const conflict = (code: string, message: string): DomainError =>
  new DomainError(code, message, { kind: 'conflict' });

const eventDuplicate = (): DomainError =>
  conflict(
    LEDGER_ERRORS.EVENT_DUPLICATE,
    'The ledger already holds something for this event.',
  );

const journalInvalid = (kind: string): DomainError =>
  new DomainError(
    LEDGER_ERRORS.JOURNAL_INVALID,
    'The journal cannot be stored.',
    {
      kind: 'invariant',
      details: { kind, line: null, count: 1 },
    },
  );

/** A decimal in its shortest form: what every storage gives back. */
export const canonical = (amount: string): string =>
  Decimal.from(amount).toString();

const canonicalLine = (line: JournalLine): JournalLine => ({
  ...line,
  debit: canonical(line.debit),
  credit: canonical(line.credit),
  amountTxn: canonical(line.amountTxn),
  ...(line.taxBase === undefined ? {} : { taxBase: canonical(line.taxBase) }),
});

/** A journal as every storage gives it back: amounts in their shortest form. */
export const canonicalJournal = (journal: JournalEntry): JournalEntry => ({
  ...journal,
  exchangeRate: canonical(journal.exchangeRate),
  lines: journal.lines.map(canonicalLine),
});

const balanceKey = (balance: {
  accountId: string;
  periodId: string;
  branchId: string;
  currency: string;
  contactId?: string;
}): string =>
  [
    balance.accountId,
    balance.periodId,
    balance.branchId,
    balance.currency,
    balance.contactId ?? '',
  ].join('|');

/** Balances in the order every storage lists them. */
export const byBalanceKey = (a: AccountBalance, b: AccountBalance): number =>
  balanceKey(a) < balanceKey(b) ? -1 : balanceKey(a) > balanceKey(b) ? 1 : 0;

/** The balances a set of journals gives: the sum of their lines. */
export const balancesOf = (
  journals: readonly JournalEntry[],
): AccountBalance[] => {
  const sums = new Map<string, AccountBalance>();
  for (const journal of journals) {
    for (const line of journal.lines) {
      const at = {
        accountId: line.accountId,
        periodId: journal.periodId,
        branchId: line.branchId,
        currency: journal.currency,
        ...(line.contactId === undefined ? {} : { contactId: line.contactId }),
      };
      const sum = sums.get(balanceKey(at)) ?? {
        ...at,
        debit: '0',
        credit: '0',
        amountTxn: '0',
      };
      sums.set(balanceKey(at), {
        ...at,
        debit: Decimal.from(sum.debit).plus(line.debit).toString(),
        credit: Decimal.from(sum.credit).plus(line.credit).toString(),
        amountTxn: Decimal.from(sum.amountTxn).plus(line.amountTxn).toString(),
      });
    }
  }
  return [...sums.values()].sort(byBalanceKey);
};

/** Two sets of balances added together. */
export const addBalances = (
  first: readonly AccountBalance[],
  second: readonly AccountBalance[],
): AccountBalance[] => {
  const sums = new Map(first.map((item) => [balanceKey(item), item]));
  for (const item of second) {
    const sum = sums.get(balanceKey(item));
    sums.set(
      balanceKey(item),
      sum
        ? {
            ...item,
            debit: Decimal.from(sum.debit).plus(item.debit).toString(),
            credit: Decimal.from(sum.credit).plus(item.credit).toString(),
            amountTxn: Decimal.from(sum.amountTxn)
              .plus(item.amountTxn)
              .toString(),
          }
        : item,
    );
  }
  return [...sums.values()].sort(byBalanceKey);
};

const totalKey = (total: {
  accountId: string;
  branchId: string;
  currency: string;
  contactId?: string;
}): string =>
  [total.accountId, total.branchId, total.currency, total.contactId ?? ''].join(
    '|',
  );

/** Totals in the order every storage lists them. */
export const byTotalKey = (a: AccountTotal, b: AccountTotal): number =>
  totalKey(a) < totalKey(b) ? -1 : totalKey(a) > totalKey(b) ? 1 : 0;

/** Balances summed over their periods. */
export const totalsOf = (
  balances: readonly AccountBalance[],
  byContact = false,
): AccountTotal[] => {
  const sums = new Map<string, AccountTotal>();
  for (const each of balances) {
    // Summed across contacts unless each contact's share is asked for.
    const { contactId, ...rest } = each;
    const balance: AccountBalance =
      byContact && contactId !== undefined ? { ...rest, contactId } : rest;
    const sum = sums.get(totalKey(balance));
    sums.set(totalKey(balance), {
      accountId: balance.accountId,
      branchId: balance.branchId,
      currency: balance.currency,
      ...(balance.contactId === undefined
        ? {}
        : { contactId: balance.contactId }),
      debit: Decimal.from(sum?.debit ?? '0')
        .plus(balance.debit)
        .toString(),
      credit: Decimal.from(sum?.credit ?? '0')
        .plus(balance.credit)
        .toString(),
      amountTxn: Decimal.from(sum?.amountTxn ?? '0')
        .plus(balance.amountTxn)
        .toString(),
    });
  }
  return [...sums.values()].sort(byTotalKey);
};

const lineKey = (line: LedgerLine): string =>
  [
    line.postingDate,
    line.journalNumber,
    String(line.lineNo).padStart(6, '0'),
  ].join('|');

/** Lines in the order every storage lists them. */
export const byLineOrder = (a: LedgerLine, b: LedgerLine): number =>
  lineKey(a) < lineKey(b) ? -1 : lineKey(a) > lineKey(b) ? 1 : 0;

const matches = (
  line: { accountId: string; branchId: string },
  filter: { accountId?: string; branchId?: string },
): boolean =>
  (filter.accountId === undefined || line.accountId === filter.accountId) &&
  (filter.branchId === undefined || line.branchId === filter.branchId);

interface Books {
  years: FiscalYear[];
  periods: Period[];
  journals: JournalEntry[];
  /** The journals announced, in order: kept with the books, so undone with them. */
  announced: JournalEntry[];
  exceptions: StoredException[];
  balances: AccountBalance[];
  sequences: Record<string, number>;
}

export interface InMemoryLedgerStore {
  ledger: LedgerRepository;
  unitOfWork: LedgerUnitOfWork;
  /**
   * Where journals are announced (ADR 0113), as the outbox does it on the
   * server: inside the unit of work, and undone with it.
   */
  events: LedgerEvents;
  /** The journals announced for a business, in order. FOR TESTS. */
  announced(scope: BusinessScope): JournalEntry[];
}

export const createInMemoryLedgerStore = (): InMemoryLedgerStore => {
  let books: Record<string, Books> = {};
  let place: BusinessScope | null = null;

  const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

  const here = (what: string): Books => {
    if (!place) {
      throw new DomainError(
        'TRANSACTION_MISSING',
        `${what} was used outside a unit of work.`,
        { kind: 'invariant' },
      );
    }
    return (books[keyOf(place)] ??= {
      years: [],
      periods: [],
      journals: [],
      announced: [],
      exceptions: [],
      balances: [],
      sequences: {},
    });
  };

  const overlaps = (
    a: { startDate: string; endDate: string },
    b: { startDate: string; endDate: string },
  ): boolean => a.startDate <= b.endDate && b.startDate <= a.endDate;

  const ledger: LedgerRepository = {
    listFiscalYears: async () =>
      copy(here('listFiscalYears').years).sort((a, b) =>
        a.startDate < b.startDate ? -1 : 1,
      ),
    listPeriods: async () =>
      copy(here('listPeriods').periods).sort((a, b) =>
        a.startDate < b.startDate ? -1 : 1,
      ),
    insertFiscalYear: async (year, periods) => {
      const stored = here('insertFiscalYear');
      const invalid = () =>
        conflict(
          LEDGER_ERRORS.FISCAL_YEAR_INVALID,
          'The fiscal year overlaps one that exists.',
        );
      if (
        stored.years.some((item) => item.id === year.id || overlaps(item, year))
      ) {
        throw invalid();
      }
      const all = [...stored.periods, ...periods];
      for (const [index, period] of all.entries()) {
        if (
          all.some(
            (other, at) =>
              at !== index &&
              (other.id === period.id || overlaps(other, period)),
          )
        ) {
          throw invalid();
        }
      }
      stored.years.push(copy(year));
      stored.periods.push(...copy([...periods]));
    },
    updatePeriodStatus: async (periodId, status) => {
      const period = here('updatePeriodStatus').periods.find(
        (item) => item.id === periodId,
      );
      if (!period) {
        throw new DomainError(
          LEDGER_ERRORS.PERIOD_NOT_FOUND,
          'The period was not found.',
          { kind: 'not-found' },
        );
      }
      period.status = status;
    },
    // One thing runs at a time here: there is nobody to keep waiting.
    lockCalendar: async () => {
      here('lockCalendar');
    },
    lockEvent: async () => {
      here('lockEvent');
    },
    findEvent: async (eventId) => {
      const stored = here('findEvent');
      const journal = stored.journals.find(
        (item) => item.source.eventId === eventId,
      );
      if (journal) return { status: 'posted', journalId: journal.id };
      const exception = stored.exceptions.find(
        (item) => item.eventId === eventId,
      );
      return exception
        ? { status: 'exception', exceptionId: exception.id }
        : null;
    },
    nextJournalNumber: async (journalType) => {
      const stored = here('nextJournalNumber');
      const next = (stored.sequences[journalType] ?? 0) + 1;
      stored.sequences[journalType] = next;
      return `${journalType}-${String(next).padStart(6, '0')}`;
    },
    insertJournal: async (journal) => {
      const stored = here('insertJournal');
      if (
        stored.journals.some(
          (item) => item.source.eventId === journal.source.eventId,
        )
      ) {
        throw eventDuplicate();
      }
      if (
        journal.reversalOf !== undefined &&
        stored.journals.some((item) => item.reversalOf === journal.reversalOf)
      ) {
        throw conflict(
          LEDGER_ERRORS.ALREADY_REVERSED,
          'This journal has already been reversed.',
        );
      }
      if (
        stored.journals.some(
          (item) => item.id === journal.id || item.number === journal.number,
        )
      ) {
        throw journalInvalid('number_taken');
      }
      if (!stored.periods.some((period) => period.id === journal.periodId)) {
        throw journalInvalid('period_missing');
      }
      if (
        journal.reversalOf !== undefined &&
        !stored.journals.some((item) => item.id === journal.reversalOf)
      ) {
        throw journalInvalid('reversal_missing');
      }
      let debits = Decimal.ZERO;
      let credits = Decimal.ZERO;
      for (const line of journal.lines) {
        const debit = Decimal.from(line.debit);
        const credit = Decimal.from(line.credit);
        if (
          debit.isNegative() ||
          credit.isNegative() ||
          debit.isPositive() === credit.isPositive()
        ) {
          throw journalInvalid('one_side_only');
        }
        debits = debits.plus(debit);
        credits = credits.plus(credit);
      }
      if (journal.lines.length < 2 || !debits.equals(credits)) {
        throw journalInvalid('unbalanced');
      }
      const entry = canonicalJournal(copy(journal));
      stored.journals.push(entry);
      stored.balances = addBalances(stored.balances, balancesOf([entry]));
    },
    findJournal: async (journalId) =>
      copy(
        here('findJournal').journals.find((item) => item.id === journalId) ??
          null,
      ),
    findReversalOf: async (journalId) =>
      here('findReversalOf').journals.find(
        (item) => item.reversalOf === journalId,
      )?.id ?? null,
    hasPostings: async (accountId) =>
      here('hasPostings').journals.some((journal) =>
        journal.lines.some((line) => line.accountId === accountId),
      ),
    insertException: async (exception) => {
      const stored = here('insertException');
      if (
        stored.exceptions.some(
          (item) =>
            item.id === exception.id || item.eventId === exception.eventId,
        ) ||
        stored.journals.some(
          (item) => item.source.eventId === exception.eventId,
        )
      ) {
        throw eventDuplicate();
      }
      stored.exceptions.push(copy(exception));
    },
    findException: async (exceptionId) =>
      copy(
        here('findException').exceptions.find(
          (item) => item.id === exceptionId,
        ) ?? null,
      ),
    listOpenExceptions: async () =>
      copy(
        here('listOpenExceptions').exceptions.filter(
          (item) => item.status === 'OPEN',
        ),
      ),
    updateException: async (exception) => {
      const stored = here('updateException');
      const at = stored.exceptions.findIndex(
        (item) => item.id === exception.id,
      );
      const current = stored.exceptions[at];
      if (!current) {
        throw new DomainError(
          LEDGER_ERRORS.EXCEPTION_NOT_FOUND,
          'The posting exception was not found.',
          { kind: 'not-found' },
        );
      }
      // The event and what it asked for are not an update's to change.
      stored.exceptions[at] = {
        ...current,
        reason: exception.reason,
        line: exception.line,
        subject: exception.subject,
        status: exception.status,
        journalId: exception.journalId,
        attempts: exception.attempts,
      };
    },
    listBalances: async () =>
      copy(here('listBalances').balances).sort(byBalanceKey),
    computeBalances: async () => balancesOf(here('computeBalances').journals),
    replaceBalances: async (balances) => {
      here('replaceBalances').balances = copy([...balances]).sort(byBalanceKey);
    },
    listJournals: async (filter) => {
      const { after, branchId, withinBranches } = filter;
      const placeOf = (at: { postingDate: string; id: string }): string =>
        `${at.postingDate}|${at.id}`;
      return here('listJournals')
        .journals.filter(
          (journal) =>
            journal.postingDate >= filter.from &&
            journal.postingDate <= filter.to &&
            (filter.journalType === undefined ||
              journal.journalType === filter.journalType) &&
            (branchId === undefined ||
              journal.lines.some((line) => line.branchId === branchId)) &&
            (withinBranches === undefined ||
              journal.lines.every((line) =>
                withinBranches.includes(line.branchId),
              )) &&
            (after === undefined || placeOf(journal) < placeOf(after)),
        )
        .sort((a, b) => (placeOf(a) < placeOf(b) ? 1 : -1))
        .slice(0, filter.limit)
        .map(({ source, ...journal }) => ({
          id: journal.id,
          number: journal.number,
          journalType: journal.journalType,
          postingDate: journal.postingDate,
          documentDate: journal.documentDate,
          source: {
            product: source.product,
            documentType: source.documentType,
            documentId: source.documentId,
          },
          currency: journal.currency,
          total: journal.lines
            .reduce((sum, line) => sum.plus(line.debit), Decimal.ZERO)
            .toString(),
          ...(journal.reversalOf === undefined
            ? {}
            : { reversalOf: journal.reversalOf }),
        }));
    },
    listLines: async (filter) => {
      const lines: LedgerLine[] = [];
      for (const journal of here('listLines').journals) {
        if (
          journal.postingDate < filter.from ||
          journal.postingDate > filter.to
        ) {
          continue;
        }
        journal.lines.forEach((line, index) => {
          if (!matches(line, filter)) return;
          lines.push({
            journalId: journal.id,
            journalNumber: journal.number,
            journalType: journal.journalType,
            postingDate: journal.postingDate,
            documentType: journal.source.documentType,
            documentId: journal.source.documentId,
            lineNo: index + 1,
            accountId: line.accountId,
            debit: line.debit,
            credit: line.credit,
            branchId: line.branchId,
            ...(line.contactId === undefined
              ? {}
              : { contactId: line.contactId }),
            ...(line.memo === undefined ? {} : { memo: line.memo }),
          });
        });
      }
      return lines.sort(byLineOrder);
    },
    sumLinesBefore: async (filter) => {
      const sums = new Map<string, AccountOpening>();
      for (const journal of here('sumLinesBefore').journals) {
        if (journal.postingDate >= filter.before) continue;
        for (const line of journal.lines) {
          if (!matches(line, filter)) continue;
          const sum = sums.get(line.accountId);
          sums.set(line.accountId, {
            accountId: line.accountId,
            debit: Decimal.from(sum?.debit ?? '0')
              .plus(line.debit)
              .toString(),
            credit: Decimal.from(sum?.credit ?? '0')
              .plus(line.credit)
              .toString(),
          });
        }
      }
      return [...sums.values()].sort((a, b) =>
        a.accountId < b.accountId ? -1 : 1,
      );
    },
    sumBalances: async (filter) => {
      const stored = here('sumBalances');
      const through = filter.through;
      const periods = new Set(
        stored.periods
          .filter(
            (period) => through === undefined || period.endDate <= through,
          )
          .map((period) => period.id),
      );
      return totalsOf(
        stored.balances.filter(
          (balance) =>
            periods.has(balance.periodId) &&
            (filter.accountId === undefined ||
              balance.accountId === filter.accountId),
        ),
        filter.byContact === true,
      );
    },
  };

  const unitOfWork: LedgerUnitOfWork = {
    tenant: async (scope, action) => {
      if (place) {
        if (keyOf(place) !== keyOf(scope)) {
          throw new DomainError(
            'TRANSACTION_KIND_MISMATCH',
            'A unit of work for another business is already open.',
            { kind: 'invariant' },
          );
        }
        return action();
      }
      const before = copy(books);
      place = scope;
      try {
        return await action();
      } catch (error) {
        // Like a transaction: nothing the failed action did remains.
        books = before;
        throw error;
      } finally {
        place = null;
      }
    },
  };

  const events: LedgerEvents = {
    journalPosted: async (journal) => {
      here('journalPosted').announced.push(copy(journal));
    },
  };

  const announced = (scope: BusinessScope): JournalEntry[] =>
    copy(books[keyOf(scope)]?.announced ?? []);

  return { ledger, unitOfWork, events, announced };
};

/** The made-up rules and currency of core/ledger/domain, FOR TESTS. */
export const TEST_LEDGER_PROFILE: LedgerProfile = {
  functionalCurrency: TEST_FUNCTIONAL_CURRENCY,
  rules: TEST_POSTING_RULES,
  lockDate: null,
  redirectClosedPeriods: false,
};

/** A profile the test can change as it goes, FOR TESTS. */
export const createTestLedgerProfiles = (
  initial: LedgerProfile = TEST_LEDGER_PROFILE,
): LedgerProfiles & { set(change: Partial<LedgerProfile>): void } => {
  let profile = initial;
  return {
    current: async () => profile,
    set: (change) => {
      profile = { ...profile, ...change };
    },
  };
};

/** A chart the test can change as it goes, FOR TESTS. */
export const createTestChartReader = (
  initial: Account[] = createTestLedgerChart(),
): ChartReader & { set(chart: Account[]): void } => {
  let chart = initial;
  return {
    chart: async () => chart,
    set: (next) => {
      chart = next;
    },
  };
};

/** A stand-in for the business, FOR TESTS: everyone may enter unless told otherwise. */
export const createFakeLedgerGate = (
  options: { inSetup?: boolean } = {},
): BusinessGate => ({
  enter: async (actor: Actor) => {
    if (options.inSetup && !actor.isOwner) {
      throw new DomainError(
        'TEST_BUSINESS_IN_SETUP',
        'This business is still being set up.',
        { kind: 'forbidden' },
      );
    }
  },
});

/** An audit sink that remembers what it was given, FOR TESTS. */
export const createRecordingLedgerAudit = (): LedgerAudit & {
  events: (LedgerAuditEvent & { scope: BusinessScope })[];
} => {
  const events: (LedgerAuditEvent & { scope: BusinessScope })[] = [];
  return {
    events,
    record: async (scope, event) => {
      events.push({ ...event, scope });
    },
  };
};
