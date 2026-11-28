import {
  TEST_CHART_TEMPLATE,
  TEST_CODE_PATTERN,
  type Account,
} from '@hk/core/accounts/domain';
import { DomainError } from '@hk/platform/universal';
import { notImplemented } from './not-implemented';
import type {
  AccountLedger,
  AccountRepository,
  AccountsAudit,
  AccountsAuditEvent,
  AccountsUnitOfWork,
  BusinessGate,
  BusinessScope,
  ChartProfile,
  ChartProfiles,
} from './ports';

/**
 * In-memory storage for charts of accounts, and stand-ins for what the
 * chart asks of other parts of the system. For tests, and for a device
 * working offline.
 *
 * The storage keeps the same wall the database does: a chart can be reached
 * only inside `unitOfWork.tenant`, and only the one that unit of work is
 * open for. A unit of work that fails leaves nothing behind.
 */

/** Accounts by code, as plain text compares: the order every storage gives. */
export const byCode = (a: Account, b: Account): number =>
  a.code < b.code ? -1 : a.code > b.code ? 1 : 0;

export interface InMemoryAccountsStore {
  accounts: AccountRepository;
  unitOfWork: AccountsUnitOfWork;
}

export const createInMemoryAccountsStore: () => InMemoryAccountsStore = () =>
  notImplemented();

/**
 * A stand-in for the ledger, FOR TESTS. It answers what it was told to
 * answer and remembers the reclass journals it was asked for.
 */
export interface FakeAccountLedger extends AccountLedger {
  /** Says the account has been posted to, with this balance left on it. */
  posted(accountId: string, options?: { balanceIsZero?: boolean }): void;
  /** Makes the next reclass fail, as a ledger that refuses a journal would. */
  failNextReclass(): void;
  reclasses: {
    fromAccountId: string;
    toAccountId: string;
    actorUserId: string;
    idempotencyKey: string;
  }[];
}

export const createFakeAccountLedger = (): FakeAccountLedger => {
  const postings = new Map<string, { balanceIsZero: boolean }>();
  const reclasses: FakeAccountLedger['reclasses'] = [];
  let failing = false;
  return {
    reclasses,
    posted: (accountId, options = {}) => {
      postings.set(accountId, {
        balanceIsZero: options.balanceIsZero ?? false,
      });
    },
    failNextReclass: () => {
      failing = true;
    },
    hasPostings: async (accountId) => postings.has(accountId),
    balanceIsZero: async (accountId) =>
      postings.get(accountId)?.balanceIsZero ?? true,
    reclassBalance: async (input) => {
      if (failing) {
        failing = false;
        throw new DomainError(
          'TEST_LEDGER_REFUSED',
          'The ledger refused the journal.',
          { kind: 'conflict' },
        );
      }
      if (
        reclasses.some((item) => item.idempotencyKey === input.idempotencyKey)
      ) {
        return;
      }
      reclasses.push({ ...input });
      // The balance has moved: the parent is left at zero, the heir has it.
      const from = postings.get(input.fromAccountId);
      postings.set(input.fromAccountId, { balanceIsZero: true });
      postings.set(input.toAccountId, {
        balanceIsZero: from?.balanceIsZero ?? true,
      });
    },
  };
};

/** The made-up template and pattern of core/accounts/domain, FOR TESTS. */
export const TEST_CHART_PROFILE: ChartProfile = {
  template: TEST_CHART_TEMPLATE,
  codePattern: TEST_CODE_PATTERN,
  requiredRoles: ['cash.main', 'ar.trade'],
};

/** Gives every business the same profile, FOR TESTS. */
export const createFixedChartProfiles = (
  profile: ChartProfile = TEST_CHART_PROFILE,
): ChartProfiles => ({ current: async () => profile });

/**
 * A stand-in for the business, FOR TESTS: everyone may enter unless told
 * otherwise, and the branches given are the open ones.
 */
export const createFakeBusinessGate = (options: {
  openBranchIds: readonly string[];
  /** Thrown by `enter` for anyone who is not the owner, when set. */
  inSetup?: boolean;
}): BusinessGate => ({
  enter: async (actor) => {
    if (options.inSetup && !actor.isOwner) {
      throw new DomainError(
        'TEST_BUSINESS_IN_SETUP',
        'This business is still being set up.',
        { kind: 'forbidden' },
      );
    }
  },
  branchIsOpen: async (branchId) => options.openBranchIds.includes(branchId),
});

/** An audit sink that remembers what it was given, FOR TESTS. */
export const createRecordingAccountsAudit = (): AccountsAudit & {
  events: (AccountsAuditEvent & { scope: BusinessScope })[];
} => {
  const events: (AccountsAuditEvent & { scope: BusinessScope })[] = [];
  return {
    events,
    record: async (scope, event) => {
      events.push({ ...event, scope });
    },
  };
};
