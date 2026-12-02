import {
  ENTITLEMENTS_PARITY_TRANSCRIPT,
  claimRepositoryConformance,
  policyStoreConformance,
  runEntitlementsParityScenario,
  type BusinessScope,
  type EntitlementsStorageSubject,
} from '@hk/core/entitlements/application';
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
import { isDomainError } from '@hk/platform/universal';
import { sql } from 'drizzle-orm';
import {
  PgClaimRepository,
  PgPolicyStore,
  createPgEntitlementsUnitOfWork,
} from './pg-entitlements';
import {
  ENTITLEMENTS_GLOBAL_TABLES,
  entitlementsTables,
  type EntitlementsTables,
} from './schema';

/**
 * Entitlements on PostgreSQL. Every id and reason here is invented.
 */

const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const DEPOT: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb002) };

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres('entitlements on PostgreSQL', () => {
  let schema: TestSchema<EntitlementsTables>;
  let database: Database;
  let storage: EntitlementsStorageSubject;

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

  const inBusiness = <Row extends Record<string, unknown>>(
    scope: BusinessScope,
    ...statements: ReturnType<typeof sql>[]
  ): Promise<Row[]> =>
    storage.unitOfWork.tenant(scope, async () => {
      let rows: Row[] = [];
      for (const statement of statements) {
        rows = (await requireTenantTransaction().execute<Row>(statement))
          .rows as unknown as Row[];
      }
      return rows;
    });

  const insertClaim = (
    scope: BusinessScope,
    claimId: string,
    overrides: Partial<Record<string, string | null>> = {},
  ) => {
    const row = {
      businessId: scope.businessId,
      product: 'sales',
      source: 'SUBSCRIPTION',
      included: '{}',
      startsAt: '2026-03-01T00:00:00Z',
      endsAt: '2026-04-01T00:00:00Z',
      reason: null,
      grantedBy: null,
      ...overrides,
    };
    return sql`insert into ${table('entitlement_claims')}
        (id, tenant_id, business_id, product, source, included, starts_at, ends_at, reason, granted_by)
      values (${claimId}, ${scope.tenantId}, ${row.businessId}, ${row.product}, ${row.source},
              ${row.included}::jsonb, ${row.startsAt}, ${row.endsAt}, ${row.reason}, ${row.grantedBy})`;
  };

  beforeAll(async () => {
    schema = await createTestSchema({
      adminUrl: adminUrl as string,
      prefix: 'entitlements',
      define: (pgSchema) => entitlementsTables(pgSchema),
    });
    database = createDatabase({
      url: schema.appUrl,
      name: 'entitlements-spec',
      maxConnections: 8,
    });
    storage = {
      claims: new PgClaimRepository(schema.tables),
      policies: new PgPolicyStore(schema.tables),
      unitOfWork: createPgEntitlementsUnitOfWork(database),
    };
  });

  afterAll(async () => {
    await database?.close();
    await schema?.drop();
  });

  beforeEach(async () => {
    await schema.admin.query(
      `truncate ${schema.name}.entitlement_claims, ${schema.name}.entitlement_policy`,
    );
  });

  describe('PgClaimRepository and PgPolicyStore conformance', () => {
    for (const testCase of [
      ...claimRepositoryConformance,
      ...policyStoreConformance,
    ]) {
      it(testCase.name, () => testCase.run(storage));
    }
  });

  it('answers what a device asks as every other storage does', async () => {
    expect(await runEntitlementsParityScenario(storage)).toEqual(
      ENTITLEMENTS_PARITY_TRANSCRIPT,
    );
  });

  it('lets one of two first saves of the policy win', async () => {
    const save = (graceDays: number) =>
      storage.unitOfWork
        .system(() =>
          storage.policies.savePolicy({ graceDays, readOnlyDays: 90 }, 0),
        )
        .then(
          () => 'saved',
          (error: unknown) => (isDomainError(error) ? error.code : 'failed'),
        );
    expect((await Promise.all([save(3), save(5)])).sort()).toEqual([
      'ENTITLEMENTS_CHANGED_MEANWHILE',
      'saved',
    ]);
  });

  describe('the tables', () => {
    it('keep claims behind the tenancy rules; the policy is the one global table', async () => {
      const { entitlementPolicy, ...scoped } = schema.tables;
      expect(findTenantSchemaViolations(tablesOf(scoped))).toEqual([]);
      const inDatabase = await withSystemTransaction(database, () =>
        findTenantCatalogViolations(requireSystemTransaction(), schema.name, {
          exempt: ENTITLEMENTS_GLOBAL_TABLES.map(
            (name) => `${schema.name}.${name}`,
          ),
        }),
      );
      expect(inDatabase).toEqual([]);
      expect(ENTITLEMENTS_GLOBAL_TABLES).toEqual(['entitlement_policy']);
      expect(
        findTenantSchemaViolations(tablesOf({ entitlementPolicy })).length,
      ).toBeGreaterThan(0);
    });

    it('show a business its own claims and no other’s, even to raw SQL', async () => {
      await inBusiness(SHOP, insertClaim(SHOP, id(0xc1)));
      expect(
        await inBusiness(
          DEPOT,
          sql`select id from ${table('entitlement_claims')}`,
        ),
      ).toEqual([]);
      expect(
        await inBusiness(
          DEPOT,
          sql`update ${table('entitlement_claims')} set ends_at = '2030-01-01' returning id`,
        ),
      ).toEqual([]);
      expect(
        await errorOf(() =>
          inBusiness(
            SHOP,
            insertClaim(SHOP, id(0xc2), { businessId: DEPOT.businessId }),
          ),
        ),
      ).toMatch(/row-level security/);
    });

    it.each([
      [
        'a source that does not exist',
        { source: 'PROMO' },
        'entitlement_claims_source',
      ],
      [
        'a product that is not a key',
        { product: 'Sales' },
        'entitlement_claims_product',
      ],
      [
        'a period that ends before it starts',
        { endsAt: '2026-02-01T00:00:00Z' },
        'entitlement_claims_period',
      ],
      [
        'included that is not an object',
        { included: '[]' },
        'entitlement_claims_included',
      ],
      [
        'a subscription with a reason',
        { reason: 'Pilot customer', grantedBy: id(0x5a1) },
        'entitlement_claims_grant',
      ],
      [
        'a grant with no reason',
        { source: 'GRANT', grantedBy: id(0x5a1) },
        'entitlement_claims_grant',
      ],
      [
        'a grant by nobody',
        { source: 'GRANT', reason: 'Pilot customer' },
        'entitlement_claims_grant',
      ],
      [
        'a grant with a reason too short',
        { source: 'GRANT', reason: 'Pilot', grantedBy: id(0x5a1) },
        'entitlement_claims_reason',
      ],
    ])(
      'refuse %s, whatever code writes it',
      async (_what, overrides, constraint) => {
        expect(
          await errorOf(() =>
            inBusiness(SHOP, insertClaim(SHOP, id(0xc1), overrides)),
          ),
        ).toContain(constraint);
      },
    );

    it('refuse a second trial or subscription claim of a product, and a policy that is not the platform’s', async () => {
      await inBusiness(
        SHOP,
        insertClaim(SHOP, id(0xc1)),
        insertClaim(SHOP, id(0xc2), { source: 'TRIAL' }),
      );
      expect(
        await errorOf(() => inBusiness(SHOP, insertClaim(SHOP, id(0xc3)))),
      ).toContain('entitlement_claims_subscription_uq');
      expect(
        await errorOf(() =>
          inBusiness(SHOP, insertClaim(SHOP, id(0xc4), { source: 'TRIAL' })),
        ),
      ).toContain('entitlement_claims_trial_uq');
      const policy = (key: string, grace: number) =>
        schema.admin
          .query(
            `insert into ${schema.name}.entitlement_policy (key, grace_days, read_only_days, version) values ($1, $2, 90, 1)`,
            [key, grace],
          )
          .then(
            () => 'inserted',
            (error: Error) => error.message,
          );
      expect(await policy('other', 7)).toContain('entitlement_policy_key');
      expect(await policy('platform', 91)).toContain('entitlement_policy_days');
    });
  });
});
