import {
  branchRepositoryConformance,
  createBusinesses,
  createLocations,
  createRecordingBusinessAccess,
  warehouseRepositoryConformance,
  type Actor,
  type BusinessScope,
  type BusinessesService,
  type LocationStorageSubject,
  type LocationsService,
} from '@hk/core/tenancy/application';
import {
  TENANCY_ERRORS,
  TEST_PACK_COUNTRIES,
  createTestBusinessPack,
} from '@hk/core/tenancy/domain';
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
  FixedClock,
  createUuidV7Generator,
  isDomainError,
  ok,
} from '@hk/platform/universal';
import { sql } from 'drizzle-orm';
import { PgBranchRepository, PgWarehouseRepository } from './pg-locations';
import {
  PgBusinessRepository,
  PgTenantRepository,
  createPgTenancyUnitOfWork,
} from './pg-tenancy';
import {
  TENANCY_GLOBAL_TABLES,
  tenancyTables,
  type TenancyTables,
} from './schema';

// Every name, number and id in this file is invented.

const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const START = '2026-11-28T09:00:00.000Z';
const TENANT = '018f0000-0000-7000-8000-00000000f001';
const SHOP: BusinessScope = {
  tenantId: TENANT,
  businessId: '018f0000-0000-7000-8000-00000000b001',
};
const DEPOT: BusinessScope = {
  tenantId: TENANT,
  businessId: '018f0000-0000-7000-8000-00000000b002',
};
const ADA = '018f0000-0000-7000-8000-0000000000a1';
const owner: Actor = { userId: ADA, isOwner: true, permissions: [] };

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres('branches and warehouses on PostgreSQL', () => {
  let schema: TestSchema<TenancyTables>;
  let database: Database;
  let storage: LocationStorageSubject;

  const table = (name: string) => sql.raw(`${schema.name}.${name}`);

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

  beforeAll(async () => {
    schema = await createTestSchema({
      adminUrl: adminUrl as string,
      prefix: 'locations',
      define: (pgSchema) => tenancyTables(pgSchema),
    });
    database = createDatabase({
      url: schema.appUrl,
      name: 'locations-spec',
      maxConnections: 12,
    });
    storage = {
      branches: new PgBranchRepository(schema.tables),
      warehouses: new PgWarehouseRepository(schema.tables),
      unitOfWork: createPgTenancyUnitOfWork(database),
    };
  });

  afterAll(async () => {
    await database?.close();
    await schema?.drop();
  });

  beforeEach(async () => {
    await schema.truncate('tenants', 'businesses', 'branches', 'warehouses');
  });

  describe('PgBranchRepository conformance', () => {
    for (const testCase of branchRepositoryConformance) {
      it(testCase.name, () => testCase.run(storage));
    }
  });

  describe('PgWarehouseRepository conformance', () => {
    for (const testCase of warehouseRepositoryConformance) {
      it(testCase.name, () => testCase.run(storage));
    }
  });

  describe('the tables', () => {
    const ROW_1 = '018f0000-0000-7000-8000-00000000d001';
    const ROW_2 = '018f0000-0000-7000-8000-00000000d002';

    it('keep branches and warehouses behind the tenancy rules, with no exemption', async () => {
      const { branches, warehouses } = schema.tables;
      expect(
        findTenantSchemaViolations(tablesOf({ branches, warehouses })),
      ).toEqual([]);
      const inDatabase = await withSystemTransaction(database, () =>
        findTenantCatalogViolations(requireSystemTransaction(), schema.name, {
          // The accounts table is the one global table of tenancy.
          exempt: TENANCY_GLOBAL_TABLES.map((name) => `${schema.name}.${name}`),
        }),
      );
      expect(inDatabase).toEqual([]);
    });

    const insertBranch = (
      scope: BusinessScope,
      id: string,
      overrides: Partial<{
        businessId: string;
        name: string;
        code: string;
        isMain: boolean;
        status: string;
      }> = {},
    ) => {
      const row = {
        businessId: scope.businessId,
        name: 'Akwa',
        code: 'AKW',
        isMain: false,
        status: 'active',
        ...overrides,
      };
      return inBusiness(
        scope,
        sql`insert into ${table('branches')}
              (id, tenant_id, business_id, name, code, is_main, status,
               opened_at)
            values (${id}, ${scope.tenantId}, ${row.businessId}, ${row.name},
                    ${row.code}, ${row.isMain}, ${row.status}, ${START})`,
      );
    };

    const insertWarehouse = (
      scope: BusinessScope,
      id: string,
      overrides: Partial<{
        businessId: string;
        name: string;
        code: string;
        status: string;
      }> = {},
    ) => {
      const row = {
        businessId: scope.businessId,
        name: 'Yard',
        code: 'YRD',
        status: 'active',
        ...overrides,
      };
      return inBusiness(
        scope,
        sql`insert into ${table('warehouses')}
              (id, tenant_id, business_id, branch_id, name, code, status,
               opened_at)
            values (${id}, ${scope.tenantId}, ${row.businessId}, ${ROW_1},
                    ${row.name}, ${row.code}, ${row.status}, ${START})`,
      );
    };

    it.each([
      ['branches', insertBranch],
      ['warehouses', insertWarehouse],
    ] as const)(
      'show a business only its own %s, whatever the SQL says',
      async (name, insert) => {
        await insert(SHOP, ROW_1);
        // No WHERE clause at all: row-level security is what filters.
        const count = sql`select count(*)::int as n from ${table(name)}`;
        expect(await inBusiness<{ n: number }>(SHOP, count)).toEqual([
          { n: 1 },
        ]);
        expect(await inBusiness<{ n: number }>(DEPOT, count)).toEqual([
          { n: 0 },
        ]);
        const outside = await withSystemTransaction(database, async () => {
          const result = await requireSystemTransaction().execute<{
            n: number;
          }>(count);
          return result.rows;
        });
        expect(outside).toEqual([{ n: 0 }]);
        // Another business can neither rename nor delete it.
        await inBusiness(
          DEPOT,
          sql`update ${table(name)} set name = 'Taken over'`,
        );
        await inBusiness(DEPOT, sql`delete from ${table(name)}`);
        expect(
          await asAdmin(`select name from ${schema.name}.${name}`),
        ).toHaveLength(1);
        expect(
          (
            await asAdmin<{ name: string }>(
              `select name from ${schema.name}.${name}`,
            )
          )[0]?.name,
        ).not.toBe('Taken over');
        // And cannot write a row that claims to be the first business's.
        expect(
          await errorOf(() =>
            insert(DEPOT, ROW_2, { businessId: SHOP.businessId }),
          ),
        ).toMatch(/row-level security/);
      },
    );

    it.each([
      [
        'a branch with a name the business already has, in other letters',
        async () => {
          await insertBranch(SHOP, ROW_1);
          return insertBranch(SHOP, ROW_2, { name: 'AKWA', code: 'AK2' });
        },
        /branches_business_name_uq/,
      ],
      [
        'a branch with a code the business already has',
        async () => {
          await insertBranch(SHOP, ROW_1);
          return insertBranch(SHOP, ROW_2, { name: 'Bonanjo' });
        },
        /branches_business_code_uq/,
      ],
      [
        'a second main branch',
        async () => {
          await insertBranch(SHOP, ROW_1, { isMain: true });
          return insertBranch(SHOP, ROW_2, {
            name: 'Second',
            code: 'SEC',
            isMain: true,
          });
        },
        /branches_business_main_uq/,
      ],
      [
        'a main branch that is archived',
        () => insertBranch(SHOP, ROW_1, { isMain: true, status: 'archived' }),
        /branches_main_open/,
      ],
      [
        'a branch with an unknown status',
        () => insertBranch(SHOP, ROW_1, { status: 'closed' }),
        /branches_status/,
      ],
      [
        'a branch code in small letters',
        () => insertBranch(SHOP, ROW_1, { code: 'akw' }),
        /branches_code/,
      ],
      [
        'a branch code with a dash',
        () => insertBranch(SHOP, ROW_1, { code: 'AK-W' }),
        /branches_code/,
      ],
      [
        'a branch with a one-letter name',
        () => insertBranch(SHOP, ROW_1, { name: 'A' }),
        /branches_name/,
      ],
      [
        'a warehouse with a name the business already has',
        async () => {
          await insertWarehouse(SHOP, ROW_1);
          return insertWarehouse(SHOP, ROW_2, { name: 'yard', code: 'YR2' });
        },
        /warehouses_business_name_uq/,
      ],
      [
        'a warehouse with a code the business already has',
        async () => {
          await insertWarehouse(SHOP, ROW_1);
          return insertWarehouse(SHOP, ROW_2, { name: 'Store' });
        },
        /warehouses_business_code_uq/,
      ],
      [
        'a warehouse with an unknown status',
        () => insertWarehouse(SHOP, ROW_1, { status: 'closed' }),
        /warehouses_status/,
      ],
      [
        'a warehouse code that is too long',
        () => insertWarehouse(SHOP, ROW_1, { code: 'ABCDEFGHI' }),
        /warehouses_code/,
      ],
    ])('refuse %s', async (_what, attempt, constraint) => {
      expect(await errorOf(attempt)).toMatch(constraint);
    });

    it('let two businesses use the same names and codes', async () => {
      await insertBranch(SHOP, ROW_1, { isMain: true });
      await insertBranch(DEPOT, ROW_2, { isMain: true });
      expect(
        await asAdmin(`select count(*)::int as n from ${schema.name}.branches`),
      ).toEqual([{ n: 2 }]);
    });
  });

  describe('the use cases, on the real database', () => {
    let businesses: BusinessesService;
    let locations: LocationsService;
    let scope: BusinessScope;
    let mainId: string;

    const as = (actor: Actor = owner) => ({ scope, actor });

    beforeEach(async () => {
      const newId = createUuidV7Generator();
      const clock = new FixedClock(START);
      const unitOfWork = createPgTenancyUnitOfWork(database);
      const businessRepository = new PgBusinessRepository(schema.tables);
      businesses = createBusinesses({
        tenants: new PgTenantRepository(schema.tables),
        businesses: businessRepository,
        branches: storage.branches,
        unitOfWork,
        packs: { find: () => ok(createTestBusinessPack()) },
        access: createRecordingBusinessAccess(),
        clock,
        newId,
      });
      locations = createLocations({
        businesses: businessRepository,
        branches: storage.branches,
        warehouses: storage.warehouses,
        unitOfWork,
        clock,
        newId,
      });
      const created = await businesses.createBusiness({
        userId: ADA,
        country: TEST_PACK_COUNTRIES[0] as string,
        name: 'Ada Shop',
        legalForm: 'ltd',
        registration: { tax_id: '123456', regime: 'small' },
      });
      scope = {
        tenantId: created.business.tenantId,
        businessId: created.business.id,
      };
      mainId = created.mainBranch.id;
    });

    it('gives a new business its main branch in the same transaction', async () => {
      expect(
        await asAdmin(
          `select id, business_id, name, code, is_main, status
             from ${schema.name}.branches`,
        ),
      ).toEqual([
        {
          id: mainId,
          business_id: scope.businessId,
          name: 'Main',
          code: 'MAIN',
          is_main: true,
          status: 'active',
        },
      ]);
    });

    it('leaves no business behind when its main branch cannot be created', async () => {
      // A branch storage that fails: the business must not exist without it.
      const failing = createBusinesses({
        tenants: new PgTenantRepository(schema.tables),
        businesses: new PgBusinessRepository(schema.tables),
        branches: {
          ...storage.branches,
          create: async () => {
            throw new Error('the branch could not be stored');
          },
          list: () => storage.branches.list(),
          findById: (id) => storage.branches.findById(id),
          update: (branch) => storage.branches.update(branch),
        },
        unitOfWork: createPgTenancyUnitOfWork(database),
        packs: { find: () => ok(createTestBusinessPack()) },
        access: createRecordingBusinessAccess(),
        clock: new FixedClock(START),
        newId: createUuidV7Generator(),
      });
      expect(
        await errorOf(() =>
          failing.createBusiness({
            userId: '018f0000-0000-7000-8000-0000000000a2',
            country: TEST_PACK_COUNTRIES[0] as string,
            name: 'Ben Shop',
            legalForm: 'ltd',
            registration: { tax_id: '123456', regime: 'small' },
          }),
        ),
      ).toBe('the branch could not be stored');
      expect(
        await asAdmin(
          `select count(*)::int as n from ${schema.name}.businesses`,
        ),
      ).toEqual([{ n: 1 }]);
      expect(
        await asAdmin(`select count(*)::int as n from ${schema.name}.tenants`),
      ).toEqual([{ n: 1 }]);
    });

    it('creates, renames, archives and restores a branch and its warehouse', async () => {
      const akwa = await locations.createBranch({
        ...as(),
        name: 'Akwa',
        code: 'akw',
      });
      const yard = await locations.createWarehouse({
        ...as(),
        branchId: akwa.id,
        name: 'Yard',
        code: 'yrd',
      });
      expect(
        await errorOf(() =>
          locations.archiveBranch({ ...as(), branchId: akwa.id }),
        ),
      ).toBe(TENANCY_ERRORS.BRANCH_HAS_WAREHOUSES);
      await locations.archiveWarehouse({ ...as(), warehouseId: yard.id });
      await locations.archiveBranch({ ...as(), branchId: akwa.id });
      expect(
        await errorOf(() =>
          locations.openBranch({ ...as(), branchId: akwa.id }),
        ),
      ).toBe(TENANCY_ERRORS.BRANCH_NOT_FOUND);
      await locations.restoreBranch({ ...as(), branchId: akwa.id });
      const renamed = await locations.updateBranch({
        ...as(),
        branchId: akwa.id,
        name: 'Akwa Nord',
      });
      expect(renamed).toMatchObject({
        name: 'Akwa Nord',
        code: 'AKW',
        status: 'active',
        version: 4,
      });
      expect(
        (await locations.listBranches(as())).map((branch) => branch.name),
      ).toEqual(['Main', 'Akwa Nord']);
      expect(
        await errorOf(() =>
          locations.archiveBranch({ ...as(), branchId: mainId }),
        ),
      ).toBe(TENANCY_ERRORS.BRANCH_MAIN_PROTECTED);
    });

    it('gives a name to one branch when two requests ask for it at the same moment', async () => {
      const results = await Promise.allSettled(
        // The same name in different letters, and different codes: only the
        // index on the name can tell them apart.
        ['Akwa', 'AKWA', 'akwa', 'aKwA'].map((name, n) =>
          locations.createBranch({ ...as(), name, code: `AK${n}` }),
        ),
      );
      expect(
        results.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);
      for (const result of results) {
        if (result.status === 'rejected') {
          expect(
            isDomainError(result.reason) ? result.reason.code : result.reason,
          ).toBe(TENANCY_ERRORS.BRANCH_NAME_TAKEN);
        }
      }
      expect(
        await asAdmin(
          `select count(*)::int as n from ${schema.name}.branches
            where not is_main`,
        ),
      ).toEqual([{ n: 1 }]);
    });

    it('gives a code to one warehouse when two requests ask for it at the same moment', async () => {
      const results = await Promise.allSettled(
        ['Yard', 'Store', 'Annex'].map((name) =>
          locations.createWarehouse({
            ...as(),
            branchId: mainId,
            name,
            code: 'WH1',
          }),
        ),
      );
      expect(
        results.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);
      for (const result of results) {
        if (result.status === 'rejected') {
          expect(
            isDomainError(result.reason) ? result.reason.code : result.reason,
          ).toBe(TENANCY_ERRORS.WAREHOUSE_CODE_TAKEN);
        }
      }
    });

    it('keeps one business’s branches and warehouses out of another’s lists', async () => {
      await locations.createBranch({ ...as(), name: 'Akwa', code: 'AKW' });
      await locations.createWarehouse({
        ...as(),
        branchId: mainId,
        name: 'Yard',
        code: 'YRD',
      });
      const other = await businesses.createBusiness({
        userId: ADA,
        country: TEST_PACK_COUNTRIES[0] as string,
        name: 'Ada Depot',
        legalForm: 'ltd',
        registration: { tax_id: '123456', regime: 'small' },
      });
      const otherScope = {
        tenantId: other.business.tenantId,
        businessId: other.business.id,
      };
      expect(
        (await locations.listBranches({ scope: otherScope, actor: owner })).map(
          (branch) => branch.id,
        ),
      ).toEqual([other.mainBranch.id]);
      expect(
        await locations.listWarehouses({ scope: otherScope, actor: owner }),
      ).toEqual([]);
      // The same names and codes are free in the other business.
      const there = await locations.createBranch({
        scope: otherScope,
        actor: owner,
        name: 'Akwa',
        code: 'AKW',
      });
      expect(there.code).toBe('AKW');
    });
  });
});
