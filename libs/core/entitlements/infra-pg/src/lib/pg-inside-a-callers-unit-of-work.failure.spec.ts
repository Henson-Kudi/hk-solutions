import {
  STAFF_PERMISSIONS,
  createEntitlements,
  createFixedEntitlementsClock,
  policyInsideABusinessConformance,
  type BusinessScope,
  type EntitlementsStorageSubject,
  type StaffActor,
} from '@hk/core/entitlements/application';
import { addDays } from '@hk/core/entitlements/domain';
import {
  createDatabase,
  runWithTenantContext,
  withTenantTransaction,
  type Database,
} from '@hk/platform/db';
import { sequentialIds } from '@hk/platform/test-kit';
import {
  createTestSchema,
  postgresTestUrl,
  type TestSchema,
} from '@hk/platform/testing';
import { isDomainError } from '@hk/platform/universal';
import {
  PgClaimRepository,
  PgPolicyStore,
  createPgEntitlementsUnitOfWork,
} from './pg-entitlements';
import { entitlementsTables, type EntitlementsTables } from './schema';

/**
 * ⚑ Entitlements on PostgreSQL, asked from inside a transaction another
 * service has open for the business (ADR 0056). Written before the code:
 * each test is marked `it.failing` until the implementation PR, which
 * turns it into `it` and changes nothing else here.
 *
 * The other service is stood in for by a tenant transaction opened
 * straight on the database, as billing's and identity's units of work
 * open theirs. Every id and reason here is invented.
 */

const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const DEPOT: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb002) };
const NOW = '2026-03-15T09:00:00.000Z';

const support: StaffActor = {
  staffId: id(0x5a1),
  permissions: [STAFF_PERMISSIONS.viewClaims, STAFF_PERMISSIONS.setPolicy],
};

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres(
  'entitlements inside another service’s transaction, on PostgreSQL',
  () => {
    let schema: TestSchema<EntitlementsTables>;
    let database: Database;
    let storage: EntitlementsStorageSubject;

    const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
      try {
        await action();
      } catch (error) {
        return isDomainError(error) ? error.code : (error as Error).message;
      }
      return 'nothing was thrown';
    };

    /** As another service does: its own transaction for the business, open. */
    const insideABusiness = <T>(
      scope: BusinessScope,
      action: () => Promise<T>,
    ): Promise<T> =>
      runWithTenantContext(
        { tenantId: scope.tenantId, businessId: scope.businessId },
        () => withTenantTransaction(database, action),
      );

    const service = () => {
      const clock = createFixedEntitlementsClock(NOW);
      return {
        clock,
        entitlements: createEntitlements({
          ...storage,
          clock,
          newId: sequentialIds(0x9),
        }),
      };
    };

    const stored = async (scope: BusinessScope = SHOP) =>
      (
        await schema.admin.query(
          `select source, product from ${schema.name}.entitlement_claims
            where business_id = $1 order by starts_at, id`,
          [scope.businessId],
        )
      ).rows.map((row) => `${row.source} ${row.product}`);

    beforeAll(async () => {
      schema = await createTestSchema({
        adminUrl: adminUrl as string,
        prefix: 'entinside',
        define: (pgSchema) => entitlementsTables(pgSchema),
      });
      database = createDatabase({
        url: schema.appUrl,
        name: 'entitlements-inside-spec',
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

    describe('the policy store', () => {
      for (const testCase of policyInsideABusinessConformance) {
        it.failing(testCase.name, () => testCase.run(storage));
      }
    });

    it.failing(
      'starts trials and writes claims in the caller’s transaction, and commits with it',
      async () => {
        const { entitlements } = service();
        await insideABusiness(SHOP, async () => {
          await entitlements.startTrial({
            scope: SHOP,
            product: 'core',
            days: 30,
            included: { users: 2 },
          });
          await entitlements.setSubscription({
            scope: SHOP,
            items: [
              {
                product: 'sales',
                included: {},
                startsAt: NOW,
                endsAt: addDays(NOW, 30),
              },
            ],
          });
          // Read in the same transaction: it sees what was just written.
          expect(await entitlements.enabledProducts(SHOP)).toEqual(['sales']);
        });
        expect(await stored()).toEqual(['TRIAL core', 'SUBSCRIPTION sales']);
        // Another business has none of it.
        expect(await stored(DEPOT)).toEqual([]);
      },
    );

    it.failing(
      'leaves nothing when the caller’s transaction fails afterwards',
      async () => {
        const { entitlements } = service();
        expect(
          await errorOf(() =>
            insideABusiness(SHOP, async () => {
              await entitlements.startTrial({
                scope: SHOP,
                product: 'core',
                days: 30,
                included: {},
              });
              throw new Error('the caller failed');
            }),
          ),
        ).toBe('the caller failed');
        expect(await stored()).toEqual([]);
        // The trial was never used: it can be started again.
        await insideABusiness(SHOP, () =>
          entitlements.startTrial({
            scope: SHOP,
            product: 'core',
            days: 30,
            included: {},
          }),
        );
        expect(await stored()).toEqual(['TRIAL core']);
      },
    );

    it.failing('applies HK’s own policy there, not the default', async () => {
      const { entitlements, clock } = service();
      await entitlements.setSubscription({
        scope: SHOP,
        items: ['core', 'sales'].map((product) => ({
          product,
          included: {},
          startsAt: NOW,
          endsAt: addDays(NOW, 30),
        })),
      });
      // Ten days after the period ended: past the default grace of 7 days.
      clock.set(addDays(NOW, 40));
      const standing = () =>
        insideABusiness(SHOP, async () =>
          (await entitlements.entitlements({ scope: SHOP }))
            // `core` never lapses; what a business pays for does.
            .filter((each) => each.product === 'sales')
            .map((each) => `${each.product} ${each.standing}`),
        );
      expect(await standing()).toEqual(['sales READ_ONLY']);
      await entitlements.setPolicy({
        staff: support,
        graceDays: 14,
        readOnlyDays: 90,
        version: 0,
      });
      expect(await standing()).toEqual(['sales OVERDUE']);
    });

    it.failing(
      'is refused for a business other than the one the caller is in',
      async () => {
        const { entitlements } = service();
        expect(
          await errorOf(() =>
            insideABusiness(SHOP, () =>
              entitlements.startTrial({
                scope: DEPOT,
                product: 'core',
                days: 30,
                included: {},
              }),
            ),
          ),
        ).toBe('TENANT_CONTEXT_SWITCH');
        expect(await stored(DEPOT)).toEqual([]);
      },
    );
  },
);
