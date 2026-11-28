import {
  ACCOUNT_ERRORS,
  TEST_ACCOUNT_IDS as IDS,
  TEST_BRANCH_1,
  TEST_BRANCH_2,
  createTestChart,
  testAccount,
  type Account,
} from '@hk/core/accounts/domain';
import {
  expectDomainError,
  expectEqual,
  expectTrue,
  type ConformanceCase,
} from '@hk/platform/test-kit';
import { localizedText } from '@hk/platform/universal';
import { createChartOfAccounts } from './chart-of-accounts';
import {
  byCode,
  createFakeAccountLedger,
  createFakeBusinessGate,
  createFixedChartProfiles,
} from './in-memory';
import type {
  AccountRepository,
  AccountsUnitOfWork,
  Actor,
  BusinessScope,
} from './ports';

/**
 * What every storage of a chart of accounts must do, including keeping
 * businesses apart. Each adapter's test file runs these against itself.
 * Every case starts with empty storage.
 *
 * Every name and id here is invented.
 */
export interface AccountsStorageSubject {
  accounts: AccountRepository;
  unitOfWork: AccountsUnitOfWork;
}

type AccountsCase = ConformanceCase<AccountsStorageSubject>;

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const TENANT = id(0xf001);
const A: BusinessScope = { tenantId: TENANT, businessId: id(0xb001) };
const B: BusinessScope = { tenantId: TENANT, businessId: id(0xb002) };
/** A business of another account. */
const C: BusinessScope = { tenantId: id(0xf002), businessId: id(0xb003) };

const NEW_1 = id(0xa101);
const NEW_2 = id(0xa102);

/** The made-up chart as storage gives it back: by code, at version 1. */
const stored = (chart: Account[]): Account[] => [...chart].sort(byCode);

const seed = (
  { accounts, unitOfWork }: AccountsStorageSubject,
  scope: BusinessScope,
  chart: Account[] = createTestChart(),
): Promise<void> => unitOfWork.tenant(scope, () => accounts.insertMany(chart));

const listIn = (
  { accounts, unitOfWork }: AccountsStorageSubject,
  scope: BusinessScope,
): Promise<Account[]> => unitOfWork.tenant(scope, () => accounts.list());

const at = (chart: Account[], accountId: string): Account =>
  chart.find((account) => account.id === accountId) as Account;

/** What every storage does when asked for something it can do. */
export const accountRepositoryConformance: readonly AccountsCase[] = [
  {
    name: 'a stored chart is read back exactly, by code',
    run: async (subject) => {
      expectEqual(await listIn(subject, A), [], 'before');
      await seed(subject, A);
      expectEqual(await listIn(subject, A), stored(createTestChart()), 'after');
    },
  },
  {
    name: 'an account is found by its id, and a missing one is null',
    run: async (subject) => {
      await seed(subject, A);
      await subject.unitOfWork.tenant(A, async () => {
        expectEqual(
          await subject.accounts.findById(IDS.bank),
          at(createTestChart(), IDS.bank),
          'the bank account',
        );
        expectEqual(await subject.accounts.findById(NEW_1), null, 'missing');
      });
    },
  },
  {
    name: 'an account keeps every field: names in two languages, a currency, a list of branches',
    run: async (subject) => {
      const account = testAccount({
        id: NEW_1,
        code: 'A-1.x_9',
        name: localizedText('Café “till” é 漢', 'Caisse d’été 😀'),
        subtype: 'CASH',
        frameworkClass: '5',
        currency: 'XTS',
        branchPolicy: 'BRANCH_RESTRICTED',
        allowedBranchIds: [TEST_BRANCH_2, TEST_BRANCH_1],
        systemRole: 'cash.main',
        locked: true,
      });
      await seed(subject, A, [account]);
      expectEqual(await listIn(subject, A), [account], 'read back');
    },
  },
  {
    name: 'a saved change comes back at the next version, and is what is read afterwards',
    run: async (subject) => {
      await seed(subject, A);
      const stock = at(createTestChart(), IDS.stock);
      const changed: Account = {
        ...stock,
        code: '139',
        name: localizedText('Goods', 'Marchandises'),
        subtype: 'GOODS',
        currency: 'XTS',
        systemRole: 'inventory.goods',
        branchPolicy: 'BRANCH_RESTRICTED',
        allowedBranchIds: [TEST_BRANCH_1],
      };
      await subject.unitOfWork.tenant(A, async () => {
        const saved = await subject.accounts.update(changed);
        expectEqual(saved, { ...changed, version: 2 }, 'returned');
        expectEqual(
          await subject.accounts.findById(IDS.stock),
          { ...changed, version: 2 },
          'read',
        );
      });
    },
  },
  {
    name: 'an archived account is stored as one that cannot be posted to',
    run: async (subject) => {
      await seed(subject, A);
      const rent = at(createTestChart(), IDS.rent);
      await subject.unitOfWork.tenant(A, async () => {
        const saved = await subject.accounts.update({
          ...rent,
          status: 'ARCHIVED',
          isPostable: false,
        });
        expectEqual(
          saved,
          { ...rent, status: 'ARCHIVED', isPostable: false, version: 2 },
          'returned',
        );
      });
    },
  },
  {
    name: 'an update cannot move an account’s type, parent or owning branch',
    run: async (subject) => {
      await seed(subject, A);
      const till = at(createTestChart(), IDS.akwaTill);
      await subject.unitOfWork.tenant(A, async () => {
        const saved = await subject.accounts.update({
          ...till,
          type: 'EXPENSE',
          parentId: IDS.assets,
          ownerBranchId: TEST_BRANCH_2,
        });
        expectEqual(
          saved,
          { ...till, version: 2 },
          'unchanged but for the version',
        );
      });
    },
  },
  {
    name: 'a removed account is gone, and the rest stay',
    run: async (subject) => {
      await seed(subject, A);
      await subject.unitOfWork.tenant(A, () =>
        subject.accounts.remove(IDS.stock, 1),
      );
      expectEqual(
        await listIn(subject, A),
        stored(createTestChart()).filter((account) => account.id !== IDS.stock),
        'after',
      );
    },
  },
  {
    name: 'a role given up by one account can be taken by another in the same unit of work',
    run: async (subject) => {
      await seed(subject, A);
      const chart = createTestChart();
      await subject.unitOfWork.tenant(A, async () => {
        await subject.accounts.update({
          ...at(chart, IDS.receivables),
          systemRole: null,
        });
        await subject.accounts.update({
          ...at(chart, IDS.stock),
          systemRole: 'ar.trade',
        });
      });
      const after = await listIn(subject, A);
      expectEqual(
        at(after, IDS.stock).systemRole,
        'ar.trade',
        'the new holder',
      );
      expectEqual(at(after, IDS.receivables).systemRole, null, 'the old one');
    },
  },
  {
    name: 'two businesses can use the same codes and roles',
    run: async (subject) => {
      const second = createTestChart().map((account, index) => ({
        ...account,
        id: id(0xc000 + index),
        parentId: null,
        isPostable: account.status === 'ACTIVE',
      }));
      await seed(subject, A);
      await seed(subject, B, second);
      expectEqual((await listIn(subject, A)).length, second.length, 'A');
      expectEqual(await listIn(subject, B), stored(second), 'B');
    },
  },
  {
    name: 'lock can be taken with no chart yet, and again in the same unit of work',
    run: async (subject) => {
      await subject.unitOfWork.tenant(A, async () => {
        await subject.accounts.lock();
        await subject.accounts.lock();
        expectEqual(await subject.accounts.list(), [], 'still empty');
      });
    },
  },
];

/**
 * What every storage refuses. These are the failure paths of a money-path
 * row (plan row 3.4): they were written and reviewed before any storage
 * existed.
 */
export const accountRepositoryFailureConformance: readonly AccountsCase[] = [
  {
    name: 'a code the business already has is refused, and nothing of the batch is stored',
    run: async (subject) => {
      await seed(subject, A);
      await expectDomainError(
        () =>
          subject.unitOfWork.tenant(A, () =>
            subject.accounts.insertMany([
              testAccount({ id: NEW_1, code: '900' }),
              testAccount({ id: NEW_2, code: '13' }),
            ]),
          ),
        ACCOUNT_ERRORS.CODE_TAKEN,
      );
      expectEqual(await listIn(subject, A), stored(createTestChart()), 'after');
    },
  },
  {
    name: 'two accounts of one batch cannot share a code',
    run: async (subject) => {
      await expectDomainError(
        () =>
          seed(subject, A, [
            testAccount({ id: NEW_1, code: '900' }),
            testAccount({ id: NEW_2, code: '900' }),
          ]),
        ACCOUNT_ERRORS.CODE_TAKEN,
      );
      expectEqual(await listIn(subject, A), [], 'nothing stored');
    },
  },
  {
    name: 'an archived account still holds its code',
    run: async (subject) => {
      await seed(subject, A);
      await expectDomainError(
        () =>
          subject.unitOfWork.tenant(A, () =>
            subject.accounts.insertMany([
              testAccount({ id: NEW_1, code: '62' }),
            ]),
          ),
        ACCOUNT_ERRORS.CODE_TAKEN,
      );
    },
  },
  {
    name: 'a change to a code another account has is refused',
    run: async (subject) => {
      await seed(subject, A);
      await expectDomainError(
        () =>
          subject.unitOfWork.tenant(A, () =>
            subject.accounts.update({
              ...at(createTestChart(), IDS.stock),
              code: '12',
            }),
          ),
        ACCOUNT_ERRORS.CODE_TAKEN,
      );
      expectEqual(
        at(await listIn(subject, A), IDS.stock).code,
        '13',
        'unchanged',
      );
    },
  },
  {
    name: 'a role cannot be stored on two accounts, by a new account or by a change',
    run: async (subject) => {
      await seed(subject, A);
      await expectDomainError(
        () =>
          subject.unitOfWork.tenant(A, () =>
            subject.accounts.insertMany([
              testAccount({ id: NEW_1, code: '900', systemRole: 'ar.trade' }),
            ]),
          ),
        ACCOUNT_ERRORS.CHART_INVALID,
      );
      await expectDomainError(
        () =>
          subject.unitOfWork.tenant(A, () =>
            subject.accounts.update({
              ...at(createTestChart(), IDS.stock),
              systemRole: 'ar.trade',
            }),
          ),
        ACCOUNT_ERRORS.CHART_INVALID,
      );
      expectEqual(await listIn(subject, A), stored(createTestChart()), 'after');
    },
  },
  {
    name: 'an account cannot be stored beneath a parent that is not in the chart',
    run: async (subject) => {
      await seed(subject, A);
      await expectDomainError(
        () =>
          subject.unitOfWork.tenant(A, () =>
            subject.accounts.insertMany([
              testAccount({ id: NEW_1, code: '900', parentId: NEW_2 }),
            ]),
          ),
        ACCOUNT_ERRORS.CHART_INVALID,
      );
    },
  },
  {
    name: 'an account cannot be stored beneath another business’s account',
    run: async (subject) => {
      await seed(subject, A);
      await expectDomainError(
        () =>
          seed(subject, B, [
            testAccount({ id: NEW_1, code: '900', parentId: IDS.assets }),
          ]),
        ACCOUNT_ERRORS.CHART_INVALID,
      );
      expectEqual(await listIn(subject, B), [], 'nothing stored');
    },
  },
  {
    name: 'a change made from a stale version is refused, and the stored account stays',
    run: async (subject) => {
      await seed(subject, A);
      const stock = at(createTestChart(), IDS.stock);
      await subject.unitOfWork.tenant(A, () =>
        subject.accounts.update({ ...stock, code: '138' }),
      );
      await expectDomainError(
        () =>
          subject.unitOfWork.tenant(A, () =>
            subject.accounts.update({ ...stock, code: '137' }),
          ),
        ACCOUNT_ERRORS.CHANGED_MEANWHILE,
      );
      expectEqual(
        at(await listIn(subject, A), IDS.stock),
        { ...stock, code: '138', version: 2 },
        'the first change',
      );
    },
  },
  {
    name: 'a change to an account that is not there is refused',
    run: async (subject) => {
      await expectDomainError(
        () =>
          subject.unitOfWork.tenant(A, () =>
            subject.accounts.update(testAccount({ id: NEW_1, code: '900' })),
          ),
        ACCOUNT_ERRORS.CHANGED_MEANWHILE,
      );
    },
  },
  {
    name: 'a removal from a stale version, or of a missing account, is refused',
    run: async (subject) => {
      await seed(subject, A);
      for (const [accountId, version] of [
        [IDS.stock, 2],
        [NEW_1, 1],
      ] as const) {
        await expectDomainError(
          () =>
            subject.unitOfWork.tenant(A, () =>
              subject.accounts.remove(accountId, version),
            ),
          ACCOUNT_ERRORS.CHANGED_MEANWHILE,
        );
      }
      expectEqual(await listIn(subject, A), stored(createTestChart()), 'after');
    },
  },
  {
    name: 'an account with accounts beneath it cannot be removed, archived ones included',
    run: async (subject) => {
      await seed(subject, A);
      await expectDomainError(
        () =>
          subject.unitOfWork.tenant(A, () =>
            subject.accounts.remove(IDS.expenses, 1),
          ),
        ACCOUNT_ERRORS.HAS_CHILDREN,
      );
      expectEqual(await listIn(subject, A), stored(createTestChart()), 'after');
    },
  },
  {
    name: 'one business never sees, changes or removes another’s accounts',
    run: async (subject) => {
      await seed(subject, A);
      const stock = at(createTestChart(), IDS.stock);
      for (const other of [B, C]) {
        expectEqual(await listIn(subject, other), [], 'list');
        await subject.unitOfWork.tenant(other, async () => {
          expectEqual(await subject.accounts.findById(IDS.stock), null, 'find');
        });
        await expectDomainError(
          () =>
            subject.unitOfWork.tenant(other, () =>
              subject.accounts.update({ ...stock, code: '138' }),
            ),
          ACCOUNT_ERRORS.CHANGED_MEANWHILE,
        );
        await expectDomainError(
          () =>
            subject.unitOfWork.tenant(other, () =>
              subject.accounts.remove(IDS.stock, 1),
            ),
          ACCOUNT_ERRORS.CHANGED_MEANWHILE,
        );
      }
      expectEqual(
        await listIn(subject, A),
        stored(createTestChart()),
        'A after',
      );
    },
  },
  {
    name: 'a unit of work that fails leaves nothing it did behind',
    run: async (subject) => {
      await seed(subject, A);
      let thrown = false;
      try {
        await subject.unitOfWork.tenant(A, async () => {
          await subject.accounts.insertMany([
            testAccount({ id: NEW_1, code: '900' }),
          ]);
          await subject.accounts.update({
            ...at(createTestChart(), IDS.stock),
            code: '138',
          });
          await subject.accounts.remove(IDS.sales, 1);
          throw new Error('stop');
        });
      } catch {
        thrown = true;
      }
      expectTrue(thrown, 'the failure reaches the caller');
      expectEqual(await listIn(subject, A), stored(createTestChart()), 'after');
    },
  },
  {
    name: 'the chart cannot be reached outside a unit of work',
    run: async (subject) => {
      // Inside one, the same calls are answered.
      await seed(subject, A);
      await subject.unitOfWork.tenant(A, async () => {
        await subject.accounts.lock();
        expectTrue(
          (await subject.accounts.findById(IDS.stock)) !== null,
          'found inside a unit of work',
        );
      });
      let refused = 0;
      for (const action of [
        () => subject.accounts.list(),
        () => subject.accounts.findById(IDS.stock),
        () => subject.accounts.insertMany([testAccount({ id: NEW_1 })]),
        () => subject.accounts.lock(),
      ]) {
        try {
          await action();
        } catch {
          refused += 1;
        }
      }
      expectEqual(refused, 4, 'refused');
    },
  },
];

// ── The offline use case, on every storage ──────────────────────────────────

const OWNER: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };
const TILL_KEEPER: Actor = {
  userId: id(0xa2),
  isOwner: false,
  permissions: ['accounts:view'],
  branchIds: [TEST_BRANCH_2],
};

/**
 * Runs listAccounts, the use case that works offline, through a fixed
 * story, and returns what it answered. Every storage must give
 * CHART_PARITY_TRANSCRIPT: the answer on a phone is the answer on the
 * server.
 */
export const runChartParityScenario = async (
  subject: AccountsStorageSubject,
): Promise<string[]> => {
  let next = 0x7000;
  const chart = createChartOfAccounts({
    ...subject,
    ledger: createFakeAccountLedger(),
    profiles: createFixedChartProfiles(),
    gate: createFakeBusinessGate({
      openBranchIds: [TEST_BRANCH_1, TEST_BRANCH_2],
    }),
    newId: () => {
      next += 1;
      return id(next);
    },
  });
  const codes = (accounts: Account[]): string =>
    accounts.map((account) => account.code).join(' ');
  const transcript: string[] = [];

  transcript.push(
    `empty: ${codes(await chart.listAccounts({ scope: A, actor: OWNER }))}`,
  );
  await seed(subject, A);
  await chart.addAccount({
    scope: A,
    actor: OWNER,
    actingBranchId: TEST_BRANCH_2,
    account: {
      code: '103',
      name: localizedText('Second till', 'Deuxième caisse'),
      parentId: IDS.cash,
    },
  });
  transcript.push(
    `business: ${codes(await chart.listAccounts({ scope: A, actor: OWNER }))}`,
  );
  transcript.push(
    `with archived: ${codes(
      await chart.listAccounts({
        scope: A,
        actor: OWNER,
        includeArchived: true,
      }),
    )}`,
  );
  transcript.push(
    `branch 1: ${codes(
      await chart.listAccounts({
        scope: A,
        actor: OWNER,
        branchId: TEST_BRANCH_1,
      }),
    )}`,
  );
  transcript.push(
    `branch 2, by its till keeper: ${codes(
      await chart.listAccounts({
        scope: A,
        actor: TILL_KEEPER,
        branchId: TEST_BRANCH_2,
      }),
    )}`,
  );
  transcript.push(
    `another business: ${codes(
      await chart.listAccounts({ scope: B, actor: OWNER }),
    )}`,
  );
  return transcript;
};

/** What runChartParityScenario answers on every storage. */
export const CHART_PARITY_TRANSCRIPT: readonly string[] = [
  'empty: ',
  'business: 1 10 101 102 103 11 12 13 3 31 4 6 61',
  'with archived: 1 10 101 102 103 11 12 13 3 31 4 6 61 62',
  // Not the other branch's till (103), nor the accounts hidden from branches.
  'branch 1: 1 10 101 102 11 12 13 4 6 61',
  // Not branch 1's till (102), nor the account restricted to branch 1 (61).
  'branch 2, by its till keeper: 1 10 101 103 11 12 13 4 6',
  'another business: ',
];
