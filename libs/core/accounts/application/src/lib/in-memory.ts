import {
  ACCOUNT_ERRORS,
  TEST_CHART_TEMPLATE,
  TEST_CODE_PATTERN,
  type Account,
} from '@hk/core/accounts/domain';
import { DomainError } from '@hk/platform/universal';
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

const keyOf = (scope: BusinessScope): string =>
  `${scope.tenantId}/${scope.businessId}`;

const conflict = (code: string, message: string): DomainError =>
  new DomainError(code, message, { kind: 'conflict' });

const stale = (): DomainError =>
  conflict(
    ACCOUNT_ERRORS.CHANGED_MEANWHILE,
    'It was changed by someone else. Read it again and retry.',
  );

const codeTaken = (): DomainError =>
  conflict(
    ACCOUNT_ERRORS.CODE_TAKEN,
    'The business already has an account with this code.',
  );

const chartInvalid = (): DomainError =>
  conflict(
    ACCOUNT_ERRORS.CHART_INVALID,
    'The chart would break a rule: a role on two accounts, or a parent that is not in it.',
  );

/** Accounts by code, as plain text compares: the order every storage gives. */
export const byCode = (a: Account, b: Account): number =>
  a.code < b.code ? -1 : a.code > b.code ? 1 : 0;

export interface InMemoryAccountsStore {
  accounts: AccountRepository;
  unitOfWork: AccountsUnitOfWork;
}

export const createInMemoryAccountsStore = (): InMemoryAccountsStore => {
  let charts: Record<string, Account[]> = {};
  let place: BusinessScope | null = null;

  const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

  const chart = (what: string): Account[] => {
    if (!place) {
      throw new DomainError(
        'TRANSACTION_MISSING',
        `${what} was used outside a unit of work.`,
        { kind: 'invariant' },
      );
    }
    return (charts[keyOf(place)] ??= []);
  };

  /** The rules the database's indexes and keys keep. */
  const check = (next: Account[]): void => {
    const codes = new Set<string>();
    const roles = new Set<string>();
    const ids = new Set(next.map((account) => account.id));
    for (const account of next) {
      if (codes.has(account.code)) throw codeTaken();
      codes.add(account.code);
      if (account.systemRole !== null) {
        if (roles.has(account.systemRole)) throw chartInvalid();
        roles.add(account.systemRole);
      }
      if (account.parentId !== null && !ids.has(account.parentId)) {
        throw chartInvalid();
      }
    }
  };

  const accounts: AccountRepository = {
    list: async () => copy(chart('accounts.list')).sort(byCode),
    findById: async (accountId) =>
      copy(
        chart('accounts.findById').find(
          (account) => account.id === accountId,
        ) ?? null,
      ),
    insertMany: async (added) => {
      const stored = chart('accounts.insertMany');
      const next = [
        ...stored,
        ...added.map((account) => ({ ...copy(account), version: 1 })),
      ];
      if (new Set(next.map((account) => account.id)).size !== next.length) {
        throw chartInvalid();
      }
      check(next);
      stored.splice(0, stored.length, ...next);
    },
    update: async (account) => {
      const stored = chart('accounts.update');
      const at = stored.findIndex((item) => item.id === account.id);
      const current = stored[at];
      if (!current || current.version !== account.version) throw stale();
      const saved: Account = {
        ...copy(account),
        // What never changes is not taken from the caller.
        type: current.type,
        parentId: current.parentId,
        ownerBranchId: current.ownerBranchId,
        version: current.version + 1,
      };
      const next = [...stored];
      next[at] = saved;
      check(next);
      stored[at] = saved;
      return copy(saved);
    },
    remove: async (accountId, version) => {
      const stored = chart('accounts.remove');
      const at = stored.findIndex((item) => item.id === accountId);
      if (at < 0 || stored[at]?.version !== version) throw stale();
      if (stored.some((account) => account.parentId === accountId)) {
        throw conflict(
          ACCOUNT_ERRORS.HAS_CHILDREN,
          'Other accounts still sit beneath this one.',
        );
      }
      stored.splice(at, 1);
    },
    // One thing runs at a time here: there is nobody to keep waiting.
    lock: async () => {
      chart('accounts.lock');
    },
  };

  const unitOfWork: AccountsUnitOfWork = {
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
      const before = copy(charts);
      place = scope;
      try {
        return await action();
      } catch (error) {
        // Like a transaction: nothing the failed action did remains.
        charts = before;
        throw error;
      } finally {
        place = null;
      }
    },
  };

  return { accounts, unitOfWork };
};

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
  // Made up, as the template: roles the test template holds, and some not.
  productRoles: {
    core: ['cash.main', 'bank.main', 'mobile_money.main'],
    sales: ['ar.trade', 'income.sales.goods', 'vat.output'],
    purchases: ['ap.trade', 'vat.input'],
    inventory: ['inventory.goods', 'ar.trade'],
  },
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
