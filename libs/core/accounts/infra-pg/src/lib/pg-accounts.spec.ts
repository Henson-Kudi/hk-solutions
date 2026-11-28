import {
  CHART_PARITY_TRANSCRIPT,
  accountRepositoryConformance,
  createChartOfAccounts,
  createFakeAccountLedger,
  createFakeBusinessGate,
  createFixedChartProfiles,
  runChartParityScenario,
  type AccountsStorageSubject,
  type Actor,
  type BusinessScope,
} from '@hk/core/accounts/application';
import {
  ACCOUNT_ERRORS,
  TEST_BRANCH_1,
  TEST_BRANCH_2,
  findChartIssues,
  testAccount,
  type Account,
} from '@hk/core/accounts/domain';
import { createDatabase, type Database } from '@hk/platform/db';
import {
  createTestSchema,
  postgresTestUrl,
  type TestSchema,
} from '@hk/platform/testing';
import {
  createUuidV7Generator,
  isDomainError,
  localizedText,
} from '@hk/platform/universal';
import { PgAccountRepository, createPgAccountsUnitOfWork } from './pg-accounts';
import { accountsTables, type AccountsTables } from './schema';

/**
 * The chart of accounts on PostgreSQL, doing what it is asked. The
 * refusals are in pg-accounts.failure.spec.ts.
 *
 * Every name and id here is invented.
 */

const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres('the chart of accounts on PostgreSQL', () => {
  let schema: TestSchema<AccountsTables>;
  let database: Database;
  let storage: AccountsStorageSubject;

  const asAdmin = async <Row extends Record<string, unknown>>(
    query: string,
  ): Promise<Row[]> => (await schema.admin.query(query)).rows as Row[];

  beforeAll(async () => {
    schema = await createTestSchema({
      adminUrl: adminUrl as string,
      prefix: 'accounts',
      define: (pgSchema) => accountsTables(pgSchema),
    });
    database = createDatabase({
      url: schema.appUrl,
      name: 'accounts-spec',
      maxConnections: 8,
    });
    storage = {
      accounts: new PgAccountRepository(schema.tables),
      unitOfWork: createPgAccountsUnitOfWork(database),
    };
  });

  afterAll(async () => {
    await database?.close();
    await schema?.drop();
  });

  beforeEach(async () => {
    await schema.truncate('accounts');
  });

  describe('PgAccountRepository conformance', () => {
    for (const testCase of accountRepositoryConformance) {
      it(testCase.name, () => testCase.run(storage));
    }
  });

  it('runs the offline use case to the same result as every other storage', async () => {
    expect(await runChartParityScenario(storage)).toEqual(
      CHART_PARITY_TRANSCRIPT,
    );
  });

  it('stamps each row with its business, and counts versions up', async () => {
    await storage.unitOfWork.tenant(SHOP, async () => {
      await storage.accounts.insertMany([
        testAccount({ id: id(0xa101), code: '900' }),
      ]);
      await storage.accounts.update(
        testAccount({ id: id(0xa101), code: '901' }),
      );
    });
    expect(
      await asAdmin(
        `select tenant_id, business_id, code, version from ${schema.name}.accounts`,
      ),
    ).toEqual([
      {
        tenant_id: SHOP.tenantId,
        business_id: SHOP.businessId,
        code: '901',
        version: 2,
      },
    ]);
  });

  it('stores a large chart in one go, whatever order its accounts come in', async () => {
    // 1,320 accounts in chains of 12, each sub-account listed before its
    // parent: more than one insert statement, and none may meet a parent
    // that is not stored yet.
    const chart: Account[] = [];
    for (let chain = 0; chain < 110; chain += 1) {
      for (let level = 10; level >= 0; level -= 1) {
        chart.push(
          testAccount({
            id: id(0x100000 + chain * 100 + level + 1),
            code: `${1000 + chain}.${level + 1}`,
            parentId: id(0x100000 + chain * 100 + level),
            isPostable: level === 10,
          }),
        );
      }
      chart.push(
        testAccount({
          id: id(0x100000 + chain * 100),
          code: `${1000 + chain}`,
          isPostable: false,
        }),
      );
    }
    await storage.unitOfWork.tenant(SHOP, () =>
      storage.accounts.insertMany(chart),
    );
    const stored = await storage.unitOfWork.tenant(SHOP, () =>
      storage.accounts.list(),
    );
    expect(stored).toHaveLength(1320);
    expect(findChartIssues(stored)).toEqual([]);
  });

  it('makes a first chart wait for whoever holds the business’s chart, and then finds theirs', async () => {
    // The requests are made to overlap: one holds the chart and has not
    // stored its accounts yet when the other asks for a first chart.
    const chart = createChartOfAccounts({
      ...storage,
      ledger: createFakeAccountLedger(),
      profiles: createFixedChartProfiles(),
      gate: createFakeBusinessGate({ openBranchIds: [] }),
      newId: createUuidV7Generator(),
    });
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let lockTaken = (): void => undefined;
    const taken = new Promise<void>((resolve) => {
      lockTaken = resolve;
    });
    const holder = storage.unitOfWork.tenant(SHOP, async () => {
      await storage.accounts.lock();
      lockTaken();
      await held;
      await storage.accounts.insertMany([
        testAccount({ id: id(0xa101), code: '900' }),
      ]);
    });
    await taken;

    const attempt = chart
      .createChartFromTemplate({ scope: SHOP, actor: owner })
      .then(
        () => 'a second chart was made',
        (error: unknown) =>
          isDomainError(error) ? error.code : `not a domain error: ${error}`,
      );
    const early = await Promise.race([
      attempt,
      new Promise<string>((resolve) => {
        setTimeout(() => resolve('waiting'), 400);
      }),
    ]);
    expect(early).toBe('waiting');

    release();
    await holder;
    expect(await attempt).toBe(ACCOUNT_ERRORS.CHART_EXISTS);
    expect(await asAdmin(`select code from ${schema.name}.accounts`)).toEqual([
      { code: '900' },
    ]);
  });

  it('carries a business from its first chart through a takeover to a tidy-up', async () => {
    const ledger = createFakeAccountLedger();
    const chart = createChartOfAccounts({
      ...storage,
      ledger,
      profiles: createFixedChartProfiles(),
      gate: createFakeBusinessGate({
        openBranchIds: [TEST_BRANCH_1, TEST_BRANCH_2],
      }),
      newId: createUuidV7Generator(),
    });
    const on = { scope: SHOP, actor: owner };
    const name = localizedText('Wholesale customers', 'Clients grossistes');

    const first = await chart.createChartFromTemplate(on);
    const receivables = first.find(
      (account) => account.code === '12',
    ) as Account;

    // Receivables has been posted to; it gets its first sub-account.
    ledger.posted(receivables.id);
    const { account: wholesale } = await chart.addAccount({
      ...on,
      account: {
        code: '121',
        name,
        parentId: receivables.id,
        takesOverParent: true,
      },
    });
    const { account: retail } = await chart.addAccount({
      ...on,
      account: { code: '122', name, parentId: receivables.id },
    });
    await chart.changeAccount({
      ...on,
      accountId: retail.id,
      changes: { code: '129' },
    });
    await chart.archiveAccount({ ...on, accountId: retail.id });
    await chart.restoreAccount({ ...on, accountId: retail.id });
    await chart.deleteAccount({ ...on, accountId: retail.id });
    const stock = await chart.addAccount({
      ...on,
      account: { code: '13', name, parentId: receivables.parentId },
    });
    await chart.assignRole({
      ...on,
      role: 'inventory.goods',
      accountId: stock.account.id,
    });

    const after = await chart.listAccounts(on);
    expect(findChartIssues(after)).toEqual([]);
    expect(
      after
        .filter((account) => account.systemRole !== null)
        .map((account) => [account.code, account.systemRole]),
    ).toEqual([
      ['101', 'cash.main'],
      ['11', 'bank.main'],
      ['121', 'ar.trade'],
      ['13', 'inventory.goods'],
      ['141', 'mobile_money.main'],
      ['31', 'equity.retained_earnings'],
      ['4', 'income.sales.goods'],
    ]);
    expect(after.find((account) => account.id === wholesale.id)).toMatchObject({
      name,
      isPostable: true,
    });
    expect(ledger.reclasses).toEqual([
      expect.objectContaining({
        fromAccountId: receivables.id,
        toAccountId: wholesale.id,
      }),
    ]);
  });
});
