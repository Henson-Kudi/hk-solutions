import type { Account } from '@hk/core/accounts/domain';
import {
  TEST_FUNCTIONAL_CURRENCY,
  TEST_POSTING_RULES,
  createTestLedgerChart,
  type JournalEntry,
  type JournalLine,
} from '@hk/core/ledger/domain';
import { Decimal, DomainError } from '@hk/platform/universal';
import { notImplemented } from './not-implemented';
import type {
  AccountBalance,
  Actor,
  BusinessGate,
  BusinessScope,
  ChartReader,
  LedgerAudit,
  LedgerAuditEvent,
  LedgerProfile,
  LedgerProfiles,
  LedgerRepository,
  LedgerUnitOfWork,
} from './ports';

/**
 * In-memory storage for the ledger, and stand-ins for what it asks of
 * other parts of the system. For tests.
 *
 * It keeps the same walls the database does: a ledger can be reached only
 * inside `unitOfWork.tenant`, a unit of work that fails leaves nothing
 * behind, and what the table's indexes and triggers refuse is refused here.
 */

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
}): string =>
  [
    balance.accountId,
    balance.periodId,
    balance.branchId,
    balance.currency,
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

export interface InMemoryLedgerStore {
  ledger: LedgerRepository;
  unitOfWork: LedgerUnitOfWork;
}

export const createInMemoryLedgerStore: () => InMemoryLedgerStore = () =>
  notImplemented();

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
