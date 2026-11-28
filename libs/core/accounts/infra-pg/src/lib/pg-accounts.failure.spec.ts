import {
  accountRepositoryFailureConformance,
  createChartOfAccounts,
  createFakeAccountLedger,
  createFakeBusinessGate,
  createFixedChartProfiles,
  type AccountsStorageSubject,
  type Actor,
  type BusinessScope,
} from '@hk/core/accounts/application';
import {
  ACCOUNT_ERRORS,
  TEST_ACCOUNT_IDS as IDS,
  TEST_BRANCH_1,
  TEST_BRANCH_2,
  TEST_CHART_TEMPLATE,
  createTestChart,
  type Account,
} from '@hk/core/accounts/domain';
import {
  createDatabase,
  findTenantCatalogViolations,
  findTenantSchemaViolations,
  requireSystemTransaction,
  requireTenantTransaction,
  tablesOf,
  withSystemTransaction,
  type Database,
} from '@hk/platform/db';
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
import { sql } from 'drizzle-orm';
import { PgAccountRepository, createPgAccountsUnitOfWork } from './pg-accounts';
import { accountsTables, type AccountsTables } from './schema';

/**
 * FAILURE-PATH TESTS FOR A MONEY PATH (plan row 3.4). They are written and
 * reviewed before the implementation. Each is marked `it.failing`: Jest
 * reports it as passing only while its body fails, and fails the run if it
 * ever passes by accident. When the implementation lands, `it.failing`
 * becomes `it` and nothing else in a test changes. If a test looks wrong,
 * stop and raise it. Do not edit it to make the code pass.
 *
 * What the chart of accounts refuses on PostgreSQL: what every storage
 * refuses, what the table itself refuses whatever code writes to it, and
 * what happens when two requests arrive at the same moment.
 *
 * Every name and id here is invented.
 */

const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const TENANT = id(0xf001);
const SHOP: BusinessScope = { tenantId: TENANT, businessId: id(0xb001) };
const DEPOT: BusinessScope = { tenantId: TENANT, businessId: id(0xb002) };
const ELSEWHERE: BusinessScope = {
  tenantId: id(0xf002),
  businessId: id(0xb003),
};
const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };
const NAME = localizedText('Petty cash', 'Petite caisse');

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres(
  'the chart of accounts on PostgreSQL: what is refused',
  () => {
    let schema: TestSchema<AccountsTables>;
    let database: Database;
    let storage: AccountsStorageSubject;

    const table = () => sql.raw(`${schema.name}.accounts`);

    const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
      try {
        await action();
      } catch (error) {
        if (isDomainError(error)) return error.code;
        const cause = (error as { cause?: { message?: string } }).cause;
        return cause?.message ?? (error as Error).message;
      }
      return 'nothing was thrown';
    };

    /** Runs raw SQL as the app role inside one business, as a service would. */
    const inBusiness = <Row extends Record<string, unknown>>(
      scope: BusinessScope,
      statement: ReturnType<typeof sql>,
    ): Promise<Row[]> =>
      storage.unitOfWork.tenant(scope, async () => {
        const result = await requireTenantTransaction().execute<Row>(statement);
        return result.rows as unknown as Row[];
      });

    /** Reads as the database superuser: past row-level security, for checking. */
    const asAdmin = async <Row extends Record<string, unknown>>(
      query: string,
    ): Promise<Row[]> => (await schema.admin.query(query)).rows as Row[];

    const seed = (scope: BusinessScope, chart: Account[] = createTestChart()) =>
      storage.unitOfWork.tenant(scope, () =>
        storage.accounts.insertMany(chart),
      );

    const stored = (scope: BusinessScope = SHOP) =>
      storage.unitOfWork.tenant(scope, () => storage.accounts.list());

    /** A chart service on this storage, with a ledger the test can steer. */
    const service = () => {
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
      return { chart, ledger };
    };

    /** One row, written with raw SQL: valid unless overridden. */
    const insertRow = (
      scope: BusinessScope,
      rowId: string,
      overrides: Partial<Record<string, string | boolean | null>> = {},
    ) => {
      const row = {
        businessId: scope.businessId,
        code: '900',
        nameEn: 'Test',
        nameFr: 'Test',
        type: 'ASSET',
        subtype: 'GENERAL',
        parentId: null,
        isPostable: true,
        systemRole: null,
        branchPolicy: 'INHERIT',
        allowedBranchIds: null,
        ownerBranchId: null,
        currency: null,
        status: 'ACTIVE',
        ...overrides,
      };
      return inBusiness(
        scope,
        sql`insert into ${table()}
            (id, tenant_id, business_id, code, name_en, name_fr, type, subtype,
             parent_id, is_postable, system_role, locked, branch_policy,
             allowed_branch_ids, owner_branch_id, currency, status)
          values (${rowId}, ${scope.tenantId}, ${row.businessId}, ${row.code},
                  ${row.nameEn}, ${row.nameFr}, ${row.type}, ${row.subtype},
                  ${row.parentId}, ${row.isPostable}, ${row.systemRole}, false,
                  ${row.branchPolicy}, ${row.allowedBranchIds}::uuid[],
                  ${row.ownerBranchId}, ${row.currency}, ${row.status})`,
      );
    };

    beforeAll(async () => {
      schema = await createTestSchema({
        adminUrl: adminUrl as string,
        prefix: 'accountsfail',
        define: (pgSchema) => accountsTables(pgSchema),
      });
      database = createDatabase({
        url: schema.appUrl,
        name: 'accounts-failure-spec',
        maxConnections: 12,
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

    describe('PgAccountRepository refuses what every storage refuses', () => {
      for (const testCase of accountRepositoryFailureConformance) {
        it.failing(testCase.name, () => testCase.run(storage));
      }
    });

    describe('the table', () => {
      const ROW = id(0xe001);
      const ROW_2 = id(0xe002);

      it.failing('is behind the tenancy rules, with no exemption', async () => {
        expect(findTenantSchemaViolations(tablesOf(schema.tables))).toEqual([]);
        const inDatabase = await withSystemTransaction(database, () =>
          findTenantCatalogViolations(requireSystemTransaction(), schema.name, {
            exempt: [],
          }),
        );
        expect(inDatabase).toEqual([]);
      });

      it.failing(
        'shows a business its own accounts and no other’s, even to raw SQL',
        async () => {
          await seed(SHOP);
          for (const other of [DEPOT, ELSEWHERE]) {
            expect(
              await inBusiness(other, sql`select id from ${table()}`),
            ).toEqual([]);
            expect(
              await inBusiness(
                other,
                sql`update ${table()} set code = 'X' returning id`,
              ),
            ).toEqual([]);
            expect(
              await inBusiness(other, sql`delete from ${table()} returning id`),
            ).toEqual([]);
          }
          expect(
            await asAdmin(
              `select count(*)::int as n from ${schema.name}.accounts`,
            ),
          ).toEqual([{ n: createTestChart().length }]);
        },
      );

      it.failing(
        'refuses a row written for another business or another account',
        async () => {
          expect(
            await errorOf(() =>
              insertRow(SHOP, ROW, { businessId: DEPOT.businessId }),
            ),
          ).toMatch(/row-level security/);
          expect(
            await errorOf(() =>
              inBusiness(
                SHOP,
                sql`insert into ${table()}
                  (id, tenant_id, business_id, code, name_en, name_fr, type,
                   subtype, is_postable, locked, branch_policy, status)
                values (${ROW}, ${ELSEWHERE.tenantId}, ${SHOP.businessId},
                        '900', 'T', 'T', 'ASSET', 'GENERAL', true, false,
                        'INHERIT', 'ACTIVE')`,
              ),
            ),
          ).toMatch(/row-level security/);
          expect(
            await asAdmin(`select id from ${schema.name}.accounts`),
          ).toEqual([]);
        },
      );

      it.failing('cannot be reached with no business set', async () => {
        await seed(SHOP);
        await expect(
          withSystemTransaction(database, async () => {
            const result = await requireSystemTransaction().execute(
              sql`select id from ${table()}`,
            );
            return result.rows;
          }),
        ).resolves.toEqual([]);
      });

      it.failing.each([
        ['a code with a space', { code: '9 0' }, 'accounts_code'],
        ['an empty code', { code: '' }, 'accounts_code'],
        ['a code of 21 characters', { code: '1'.repeat(21) }, 'accounts_code'],
        ['an empty name', { nameFr: '' }, 'accounts_names'],
        [
          'a type that is not one of the five',
          { type: 'GOODS' },
          'accounts_type',
        ],
        ['a subtype in lower case', { subtype: 'cash' }, 'accounts_subtype'],
        [
          'a status that does not exist',
          { status: 'DELETED', isPostable: false },
          'accounts_status',
        ],
        [
          'a policy that does not exist',
          { branchPolicy: 'OPEN' },
          'accounts_branch_policy',
        ],
        [
          'a restriction with no branches',
          { branchPolicy: 'BRANCH_RESTRICTED' },
          'accounts_allowed_branches',
        ],
        [
          'a restriction with an empty list',
          { branchPolicy: 'BRANCH_RESTRICTED', allowedBranchIds: '{}' },
          'accounts_allowed_branches',
        ],
        [
          'branches on an account that is not restricted',
          { allowedBranchIds: `{${TEST_BRANCH_1}}` },
          'accounts_allowed_branches',
        ],
        [
          'a branch’s own account with a policy',
          { ownerBranchId: TEST_BRANCH_1, branchPolicy: 'BRANCH_EXTENDABLE' },
          'accounts_branch_owned',
        ],
        [
          'a currency that is not three capitals',
          { currency: 'xts' },
          'accounts_currency',
        ],
        [
          'an account that is its own parent',
          { parentId: ROW },
          'accounts_not_own_parent',
        ],
        [
          'an archived account that can be posted to',
          { status: 'ARCHIVED' },
          'accounts_archived_not_postable',
        ],
        [
          'a role on an account that cannot be posted to',
          { systemRole: 'ar.trade', isPostable: false },
          'accounts_role_usable',
        ],
        [
          'a role on an archived account',
          { systemRole: 'ar.trade', isPostable: false, status: 'ARCHIVED' },
          'accounts_role_usable',
        ],
        [
          'a role on a branch’s own account',
          { systemRole: 'ar.trade', ownerBranchId: TEST_BRANCH_1 },
          'accounts_role_usable',
        ],
      ])(
        'refuses %s, whatever code writes it',
        async (_what, overrides, constraint) => {
          expect(
            await errorOf(() => insertRow(SHOP, ROW, overrides)),
          ).toContain(constraint);
          expect(
            await asAdmin(`select id from ${schema.name}.accounts`),
          ).toEqual([]);
        },
      );

      it.failing(
        'refuses a second account with a code or a role the business has',
        async () => {
          await insertRow(SHOP, ROW, { systemRole: 'ar.trade' });
          expect(await errorOf(() => insertRow(SHOP, ROW_2))).toContain(
            'accounts_business_code_uq',
          );
          expect(
            await errorOf(() =>
              insertRow(SHOP, ROW_2, { code: '901', systemRole: 'ar.trade' }),
            ),
          ).toContain('accounts_business_role_uq');
          // Another business may use both.
          await insertRow(DEPOT, ROW_2, { systemRole: 'ar.trade' });
        },
      );

      it.failing(
        'refuses a parent in another business, and removing a parent that has sub-accounts',
        async () => {
          await insertRow(SHOP, ROW);
          expect(
            await errorOf(() =>
              insertRow(DEPOT, ROW_2, { code: '901', parentId: ROW }),
            ),
          ).toContain('accounts_parent_fk');
          await insertRow(SHOP, ROW_2, { code: '901', parentId: ROW });
          expect(
            await errorOf(() =>
              inBusiness(SHOP, sql`delete from ${table()} where id = ${ROW}`),
            ),
          ).toContain('accounts_parent_fk');
        },
      );
    });

    describe('a change is whole or not made', () => {
      it.failing(
        'keeps nothing of a takeover when the ledger refuses the reclass journal',
        async () => {
          await seed(SHOP);
          const { chart, ledger } = service();
          ledger.posted(IDS.receivables);
          ledger.failNextReclass();
          expect(
            await errorOf(() =>
              chart.addAccount({
                scope: SHOP,
                actor: owner,
                account: {
                  code: '121',
                  name: NAME,
                  parentId: IDS.receivables,
                  takesOverParent: true,
                },
              }),
            ),
          ).toBe('TEST_LEDGER_REFUSED');
          // The parent had already been written without its role when the
          // ledger refused: the transaction took that back.
          expect(await stored()).toEqual(
            [...createTestChart()].sort((a, b) => (a.code < b.code ? -1 : 1)),
          );
        },
      );

      it.failing(
        'keeps nothing of an imported chart when one account is refused',
        async () => {
          const { chart } = service();
          const csv =
            'code,name,type,parent,role\n1,Assets,ASSET,,\n10,Cash,ASSET,1,cash.main\n12,Receivables,ASSET,1,ar.trade\n13,Rent,EXPENSE,1,';
          expect(
            await errorOf(() =>
              chart.importChart({ scope: SHOP, actor: owner, csv }),
            ),
          ).toBe(ACCOUNT_ERRORS.IMPORT_INVALID);
          expect(
            await asAdmin(`select id from ${schema.name}.accounts`),
          ).toEqual([]);
        },
      );
    });

    describe('two requests at the same moment', () => {
      const outcomes = async (
        actions: (() => Promise<unknown>)[],
      ): Promise<string[]> =>
        (
          await Promise.all(
            actions.map(async (action) => {
              const code = await errorOf(action);
              return code === 'nothing was thrown' ? 'done' : code;
            }),
          )
        ).sort();

      it.failing('cannot both give a business its first chart', async () => {
        const { chart } = service();
        const csv =
          'code,name,type,parent,role\n1,Assets,ASSET,,\n10,Cash,ASSET,1,cash.main\n12,Receivables,ASSET,1,ar.trade';
        expect(
          await outcomes([
            () => chart.createChartFromTemplate({ scope: SHOP, actor: owner }),
            () => chart.createChartFromTemplate({ scope: SHOP, actor: owner }),
            () => chart.importChart({ scope: SHOP, actor: owner, csv }),
          ]),
        ).toEqual([
          ACCOUNT_ERRORS.CHART_EXISTS,
          ACCOUNT_ERRORS.CHART_EXISTS,
          'done',
        ]);
        const count = (await stored()).length;
        expect([TEST_CHART_TEMPLATE.accounts.length, 3]).toContain(count);
      });

      it.failing('cannot both add an account with the same code', async () => {
        await seed(SHOP);
        const { chart } = service();
        const add = (parentId: string) => () =>
          chart.addAccount({
            scope: SHOP,
            actor: owner,
            account: { code: '900', name: NAME, parentId },
          });
        expect(
          await outcomes([add(IDS.stock), add(IDS.expenses), add(IDS.assets)]),
        ).toEqual([
          ACCOUNT_ERRORS.CODE_TAKEN,
          ACCOUNT_ERRORS.CODE_TAKEN,
          'done',
        ]);
        expect(
          (await stored()).filter((account) => account.code === '900'),
        ).toHaveLength(1);
      });

      it.failing(
        'cannot both be the first sub-account that takes over a parent',
        async () => {
          await seed(SHOP);
          const { chart, ledger } = service();
          ledger.posted(IDS.receivables);
          const heir = (code: string) => () =>
            chart.addAccount({
              scope: SHOP,
              actor: owner,
              account: {
                code,
                name: NAME,
                parentId: IDS.receivables,
                takesOverParent: true,
              },
            });
          expect(
            await outcomes([heir('121'), heir('122'), heir('123')]),
          ).toEqual([
            ACCOUNT_ERRORS.HEIR_NOT_NEEDED,
            ACCOUNT_ERRORS.HEIR_NOT_NEEDED,
            'done',
          ]);
          const after = await stored();
          expect(
            after.filter((account) => account.systemRole === 'ar.trade'),
          ).toHaveLength(1);
          expect(
            after.filter((account) => account.parentId === IDS.receivables),
          ).toHaveLength(1);
          // The balance was moved once.
          expect(ledger.reclasses).toHaveLength(1);
        },
      );

      it.failing(
        'cannot both move a role, each to its own account',
        async () => {
          await seed(SHOP);
          const { chart } = service();
          const give = (accountId: string) => () =>
            chart.assignRole({
              scope: SHOP,
              actor: owner,
              role: 'inventory.goods',
              accountId,
            });
          await Promise.all([give(IDS.stock)(), give(IDS.rent)()]);
          expect(
            (await stored()).filter(
              (account) => account.systemRole === 'inventory.goods',
            ),
          ).toHaveLength(1);
        },
      );

      it.failing(
        'cannot archive a parent’s last sub-account while another is being added beneath it',
        async () => {
          await seed(SHOP);
          const { chart } = service();
          await Promise.all([
            chart.archiveAccount({
              scope: SHOP,
              actor: owner,
              accountId: IDS.rent,
            }),
            chart.addAccount({
              scope: SHOP,
              actor: owner,
              account: { code: '63', name: NAME, parentId: IDS.expenses },
            }),
          ]);
          const after = await stored();
          const expenses = after.find((account) => account.id === IDS.expenses);
          // Whichever came first, the parent of an active sub-account is not
          // left as an account that can be posted to.
          expect(expenses?.isPostable).toBe(false);
        },
      );

      it.failing(
        'do not wait for each other when they are for different businesses',
        async () => {
          await seed(SHOP);
          await seed(
            DEPOT,
            createTestChart().map((account, index) => ({
              ...account,
              id: id(0xc000 + index),
              parentId: null,
              isPostable: account.status === 'ACTIVE',
            })),
          );
          // The shop's chart stays locked while the depot's is changed.
          let release = (): void => undefined;
          const held = new Promise<void>((resolve) => {
            release = resolve;
          });
          let lockTaken = (): void => undefined;
          const taken = new Promise<void>((resolve) => {
            lockTaken = resolve;
          });
          const shop = storage.unitOfWork.tenant(SHOP, async () => {
            await storage.accounts.lock();
            lockTaken();
            await held;
          });
          await taken;
          await storage.unitOfWork.tenant(DEPOT, () => storage.accounts.lock());
          release();
          await shop;
        },
      );
    });
  },
);
