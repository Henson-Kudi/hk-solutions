import { createAuditLog } from '@hk/core/audit/application';
import {
  PgAuditStore,
  auditChainsTable,
  auditEventsTable,
  nodeSha256,
  type AuditChainsTable,
  type AuditEventsTable,
} from '@hk/core/audit/infra-pg';
import {
  DETAILS_PARITY_TRANSCRIPT,
  SETTINGS_PARITY_TRANSCRIPT,
  createBusinesses,
  createLocations,
  createRecordingBusinessAccess,
  createSettings,
  runDetailsParityScenario,
  runSettingsParityScenario,
  settingsRepositoryConformance,
  type Actor,
  type BusinessScope,
  type SettingsService,
  type SettingsStorageSubject,
} from '@hk/core/tenancy/application';
import {
  TEST_ORDERS_SETTING,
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
import { PgSettingsRepository } from './pg-settings';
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

// Every name, number and id in this file is invented. The setting is made
// up for the tests.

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
const BRANCH = '018f0000-0000-7000-8000-00000000bb01';
const ADA = '018f0000-0000-7000-8000-0000000000a1';
const owner: Actor = { userId: ADA, isOwner: true, permissions: [] };
const definition = TEST_ORDERS_SETTING;

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres('settings on PostgreSQL', () => {
  let schema: TestSchema<
    TenancyTables & {
      auditEvents: AuditEventsTable;
      auditChains: AuditChainsTable;
    }
  >;
  let database: Database;
  let storage: SettingsStorageSubject;
  const newRowId = createUuidV7Generator();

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
      prefix: 'settings',
      define: (pgSchema) => ({
        ...tenancyTables(pgSchema),
        auditEvents: auditEventsTable(pgSchema),
        auditChains: auditChainsTable(pgSchema),
      }),
    });
    database = createDatabase({
      url: schema.appUrl,
      name: 'settings-spec',
      maxConnections: 12,
    });
    storage = {
      settings: new PgSettingsRepository(schema.tables, newRowId),
      unitOfWork: createPgTenancyUnitOfWork(database),
    };
  });

  afterAll(async () => {
    await database?.close();
    await schema?.drop();
  });

  beforeEach(async () => {
    await schema.truncate(
      'tenants',
      'businesses',
      'branches',
      'warehouses',
      'settings',
      'audit_events',
    );
  });

  describe('PgSettingsRepository conformance', () => {
    for (const testCase of settingsRepositoryConformance) {
      it(testCase.name, () => testCase.run(storage));
    }
  });

  it('runs the offline use case to the same result as every other storage', async () => {
    expect(
      await runSettingsParityScenario({
        ...storage,
        businesses: new PgBusinessRepository(schema.tables),
        branches: new PgBranchRepository(schema.tables),
      }),
    ).toEqual(SETTINGS_PARITY_TRANSCRIPT);
  });

  it('views the business’s details to the same result as every other storage', async () => {
    expect(
      await runDetailsParityScenario({
        ...storage,
        businesses: new PgBusinessRepository(schema.tables),
        branches: new PgBranchRepository(schema.tables),
      }),
    ).toEqual(DETAILS_PARITY_TRANSCRIPT);
  });

  describe('the table', () => {
    const ROW_1 = '018f0000-0000-7000-8000-00000000e001';
    const ROW_2 = '018f0000-0000-7000-8000-00000000e002';

    it('keeps settings behind the tenancy rules, with no exemption', async () => {
      expect(
        findTenantSchemaViolations(
          tablesOf({ settings: schema.tables.settings }),
        ),
      ).toEqual([]);
      const inDatabase = await withSystemTransaction(database, () =>
        findTenantCatalogViolations(requireSystemTransaction(), schema.name, {
          // The accounts table is tenancy's one global table; the audit
          // store's list of chains is global on purpose (ADR 0075).
          exempt: [
            ...TENANCY_GLOBAL_TABLES.map((name) => `${schema.name}.${name}`),
            `${schema.name}.audit_chains`,
          ],
        }),
      );
      expect(inDatabase).toEqual([]);
    });

    const insert = (
      scope: BusinessScope,
      id: string,
      overrides: Partial<{
        businessId: string;
        branchId: string | null;
        key: string;
        values: string;
      }> = {},
    ) => {
      const row = {
        businessId: scope.businessId,
        branchId: null,
        key: 'test.orders',
        values: '{"enabled": false}',
        ...overrides,
      };
      return inBusiness(
        scope,
        sql`insert into ${table('settings')}
              (id, tenant_id, business_id, branch_id, key, "values")
            values (${id}, ${scope.tenantId}, ${row.businessId},
                    ${row.branchId}, ${row.key}, ${row.values}::jsonb)`,
      );
    };

    it('shows a business only its own settings, whatever the SQL says', async () => {
      await insert(SHOP, ROW_1);
      // No WHERE clause at all: row-level security is what filters.
      const count = sql`select count(*)::int as n from ${table('settings')}`;
      expect(await inBusiness<{ n: number }>(SHOP, count)).toEqual([{ n: 1 }]);
      expect(await inBusiness<{ n: number }>(DEPOT, count)).toEqual([{ n: 0 }]);
      const outside = await withSystemTransaction(database, async () => {
        const result = await requireSystemTransaction().execute<{ n: number }>(
          count,
        );
        return result.rows;
      });
      expect(outside).toEqual([{ n: 0 }]);
      // Another business can neither change nor delete it.
      await inBusiness(
        DEPOT,
        sql`update ${table('settings')} set "values" = '{"enabled": true}'`,
      );
      await inBusiness(DEPOT, sql`delete from ${table('settings')}`);
      expect(
        await asAdmin(`select "values" from ${schema.name}.settings`),
      ).toEqual([{ values: { enabled: false } }]);
      // And cannot write a row that claims to be the first business's.
      expect(
        await errorOf(() =>
          insert(DEPOT, ROW_2, { businessId: SHOP.businessId }),
        ),
      ).toMatch(/row-level security/);
    });

    it.each([
      [
        'a second business layer for one setting',
        async () => {
          await insert(SHOP, ROW_1);
          return insert(SHOP, ROW_2);
        },
        /settings_business_layer_uq/,
      ],
      [
        'a second layer for one branch and one setting',
        async () => {
          await insert(SHOP, ROW_1, { branchId: BRANCH });
          return insert(SHOP, ROW_2, { branchId: BRANCH });
        },
        /settings_branch_layer_uq/,
      ],
      [
        'a key with no owner',
        () => insert(SHOP, ROW_1, { key: 'orders' }),
        /settings_key/,
      ],
      [
        'a key in capitals',
        () => insert(SHOP, ROW_1, { key: 'Test.Orders' }),
        /settings_key/,
      ],
      [
        'a key where the dot is some other character',
        () => insert(SHOP, ROW_1, { key: 'testXorders' }),
        /settings_key/,
      ],
      [
        'values that are not an object',
        () => insert(SHOP, ROW_1, { values: '[1, 2]' }),
        /settings_values/,
      ],
    ])('refuses %s', async (_what, attempt, constraint) => {
      expect(await errorOf(attempt)).toMatch(constraint);
    });

    it('lets a business and each of its branches have a layer for the same setting', async () => {
      await insert(SHOP, ROW_1);
      await insert(SHOP, ROW_2, { branchId: BRANCH });
      await insert(SHOP, '018f0000-0000-7000-8000-00000000e003', {
        branchId: '018f0000-0000-7000-8000-00000000bb02',
      });
      await insert(DEPOT, '018f0000-0000-7000-8000-00000000e004');
      expect(
        await asAdmin(`select count(*)::int as n from ${schema.name}.settings`),
      ).toEqual([{ n: 4 }]);
    });
  });

  describe('the use cases, on the real database', () => {
    let settings: SettingsService;
    let scope: BusinessScope;
    let mainId: string;
    let akwaId: string;
    let newId: () => string;
    let clock: FixedClock;

    const as = (actor: Actor = owner) => ({ scope, actor, definition });

    beforeEach(async () => {
      newId = createUuidV7Generator();
      clock = new FixedClock(START);
      const unitOfWork = storage.unitOfWork;
      const businessRepository = new PgBusinessRepository(schema.tables);
      const branchRepository = new PgBranchRepository(schema.tables);
      const businesses = createBusinesses({
        tenants: new PgTenantRepository(schema.tables),
        businesses: businessRepository,
        branches: branchRepository,
        unitOfWork,
        packs: { find: () => ok(createTestBusinessPack()) },
        access: createRecordingBusinessAccess(),
        clock,
        newId,
      });
      const locations = createLocations({
        businesses: businessRepository,
        branches: branchRepository,
        warehouses: new PgWarehouseRepository(schema.tables),
        unitOfWork,
        clock,
        newId,
      });
      const log = createAuditLog({
        store: new PgAuditStore(
          schema.tables.auditEvents,
          schema.tables.auditChains,
        ),
        sha256: nodeSha256,
        clock,
        newId,
      });
      settings = createSettings({
        businesses: businessRepository,
        branches: branchRepository,
        settings: storage.settings,
        unitOfWork,
        audit: {
          record: async (auditScope, event) => {
            await log.record(auditScope, {
              actor: { type: 'user', id: event.actorUserId as string },
              action: event.action,
              entityType: event.entityType,
              entityId: event.entityId,
              details: event.details,
            });
          },
        },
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
      akwaId = (
        await locations.createBranch({
          scope,
          actor: owner,
          name: 'Akwa',
          code: 'AKW',
        })
      ).id;
    });

    it('lets a branch override win, and stores only what each layer chose', async () => {
      await settings.changeBusinessSetting({
        ...as(),
        changes: { reservation: 'never', expiryDays: 30 },
      });
      await settings.changeBranchSetting({
        ...as(),
        branchId: akwaId,
        changes: { reservation: 'on_create' },
      });
      // In the branch, its own choice wins.
      const inAkwa = await settings.readSetting({ ...as(), branchId: akwaId });
      expect(inAkwa.values).toEqual({
        ...definition.defaults,
        reservation: 'on_create',
        expiryDays: 30,
      });
      expect(inAkwa.sources).toMatchObject({
        reservation: 'branch',
        expiryDays: 'business',
        enabled: 'default',
      });
      // Everywhere else, the business's.
      expect((await settings.readSetting(as())).values.reservation).toBe(
        'never',
      );
      expect(
        (await settings.readSetting({ ...as(), branchId: mainId })).values
          .reservation,
      ).toBe('never');
      expect(
        await asAdmin(
          `select branch_id, "values" from ${schema.name}.settings
            order by branch_id nulls first`,
        ),
      ).toEqual([
        { branch_id: null, values: { reservation: 'never', expiryDays: 30 } },
        { branch_id: akwaId, values: { reservation: 'on_create' } },
      ]);
    });

    it('removes a layer that has nothing left in it', async () => {
      await settings.changeBranchSetting({
        ...as(),
        branchId: akwaId,
        changes: { enabled: false },
      });
      await settings.changeBranchSetting({
        ...as(),
        branchId: akwaId,
        changes: { enabled: null },
      });
      expect(await asAdmin(`select 1 from ${schema.name}.settings`)).toEqual(
        [],
      );
    });

    it('keeps every field when two people change different fields at the same moment', async () => {
      const fields = [
        { enabled: false },
        { reservation: 'never' },
        { expiryDays: 21 },
        { minFirstPaymentPercent: '15' },
        { ledgerMode: 'self_balancing' },
      ];
      await Promise.all(
        fields.map((changes) =>
          settings.changeBusinessSetting({ ...as(), changes }),
        ),
      );
      // Without the lock, each would read an empty layer and the last to
      // write would leave only its own field.
      expect((await settings.readSetting(as())).values).toEqual({
        enabled: false,
        reservation: 'never',
        expiryDays: 21,
        minFirstPaymentPercent: '15',
        ledgerMode: 'self_balancing',
      });
      expect(
        await asAdmin(`select count(*)::int as n from ${schema.name}.settings`),
      ).toEqual([{ n: 1 }]);
    });

    it('creates one layer when two people set a setting for the first time at once', async () => {
      await Promise.all(
        [14, 21, 28].map((expiryDays) =>
          settings.changeBranchSetting({
            ...as(),
            branchId: akwaId,
            changes: { expiryDays },
          }),
        ),
      );
      const rows = await asAdmin<{ values: { expiryDays: number } }>(
        `select "values" from ${schema.name}.settings`,
      );
      expect(rows).toHaveLength(1);
      expect([14, 21, 28]).toContain(rows[0]?.values.expiryDays);
    });

    it('records changes in the business’s audit chain, and stores nothing for a refused one', async () => {
      await settings.changeBusinessSetting({
        ...as(),
        changes: { minFirstPaymentPercent: '37.5' },
      });
      expect(
        await errorOf(() =>
          settings.changeBranchSetting({
            ...as(),
            branchId: akwaId,
            changes: { ledgerMode: 'self_balancing' },
          }),
        ),
      ).toBe('TENANCY_SETTING_NOT_OVERRIDABLE');
      const events = await asAdmin<{ entity_type: string; details: unknown }>(
        `select entity_type, details from ${schema.name}.audit_events
          order by sequence`,
      );
      expect(events).toEqual([
        {
          entity_type: 'core.setting',
          details: {
            key: 'test.orders',
            branchId: null,
            fields: ['minFirstPaymentPercent'],
          },
        },
      ]);
      expect(JSON.stringify(events)).not.toContain('37.5');
      expect(
        await asAdmin(
          `select count(*)::int as n from ${schema.name}.settings
            where branch_id is not null`,
        ),
      ).toEqual([{ n: 0 }]);
    });
  });
});
