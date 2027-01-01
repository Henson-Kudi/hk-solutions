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
  createFakeEmailSender,
  createFakeSmsSender,
  createFakeWhatsAppSender,
  createMessenger,
} from '@hk/core/comms/application';
import {
  createAccess,
  createFixedEntitlements,
  createInvites,
  type AccessService,
  createRecordingMemberSessions,
} from '@hk/core/identity/application';
import { IDENTITY_ERRORS } from '@hk/core/identity/domain';
import {
  PgInviteRepository,
  PgInviteTokenDirectory,
  PgMembershipDirectory,
  PgMembershipRepository,
  PgRoleRepository,
  PgUserRepository,
  accessTables,
  createNodeTokenCodec,
  createPgAccessUnitOfWork,
  identityTables,
  type AccessTables,
  type IdentityTables,
} from '@hk/core/identity/infra-pg';
import {
  businessRepositoryConformance,
  createBusinesses,
  registrationIndexConformance,
  tenantRepositoryConformance,
  type Actor,
  type BusinessAccess,
  type BusinessPacks,
  type BusinessScope,
  type BusinessesService,
  type TenancyAudit,
  type TenancyStorageSubject,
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
  DomainError,
  FixedClock,
  createUuidV7Generator,
  err,
  isDomainError,
  ok,
} from '@hk/platform/universal';
import { sql } from 'drizzle-orm';
import { PgBranchRepository } from './pg-locations';
import {
  PgBusinessRepository,
  PgTenantRepository,
  createPgTenancyUnitOfWork,
} from './pg-tenancy';
import {
  PgRegistrationIndex,
  REGISTRATION_INDEX_KEY_MIN_BYTES,
  registrationFingerprint,
} from './pg-registration-index';
import {
  TENANCY_GLOBAL_TABLES,
  tenancyTables,
  type TenancyTables,
} from './schema';

// Every name, phone number, registration number and id in this file is invented.

const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const START = '2026-11-28T09:00:00.000Z';
/** An invented key for the registration index: 32 bytes of 7. */
const INDEX_KEY = new Uint8Array(32).fill(7);
const COUNTRY = TEST_PACK_COUNTRIES[0] as string;
const TENANT = '018f0000-0000-7000-8000-00000000f001';
const SHOP: BusinessScope = {
  tenantId: TENANT,
  businessId: '018f0000-0000-7000-8000-00000000b001',
};
const DEPOT: BusinessScope = {
  tenantId: TENANT,
  businessId: '018f0000-0000-7000-8000-00000000b002',
};

const packs: BusinessPacks = {
  find: (code) =>
    code === COUNTRY
      ? ok(createTestBusinessPack())
      : err(
          new DomainError(
            'COUNTRY_NOT_SUPPORTED',
            'That country is not supported.',
            { kind: 'not-found' },
          ),
        ),
};

const VALID = {
  country: COUNTRY,
  name: 'Ada Shop',
  legalForm: 'ltd',
  registration: { tax_id: '123456', regime: 'small' },
} as const;

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres('tenancy on PostgreSQL', () => {
  let schema: TestSchema<
    TenancyTables &
      IdentityTables &
      AccessTables & {
        auditEvents: AuditEventsTable;
        auditChains: AuditChainsTable;
      }
  >;
  let database: Database;
  let storage: TenancyStorageSubject;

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
      prefix: 'tenancy',
      define: (pgSchema) => ({
        ...tenancyTables(pgSchema),
        ...identityTables(pgSchema),
        ...accessTables(pgSchema),
        auditEvents: auditEventsTable(pgSchema),
        auditChains: auditChainsTable(pgSchema),
      }),
    });
    database = createDatabase({
      url: schema.appUrl,
      name: 'tenancy-spec',
      maxConnections: 12,
    });
    storage = {
      tenants: new PgTenantRepository(schema.tables),
      businesses: new PgBusinessRepository(schema.tables),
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
      'warehouses',
      'branches',
      'roles',
      'memberships',
      'user_businesses',
      'invites',
      'invite_tokens',
      'audit_events',
      'registration_fingerprints',
    );
    await schema.admin.query(`delete from ${schema.name}.users`);
  });

  describe('PgTenantRepository conformance', () => {
    for (const testCase of tenantRepositoryConformance) {
      it(testCase.name, () => testCase.run(storage));
    }
  });

  describe('PgRegistrationIndex conformance (ADR 0141)', () => {
    for (const testCase of registrationIndexConformance) {
      it(testCase.name, () =>
        testCase.run({
          registrationIndex: new PgRegistrationIndex(schema.tables, INDEX_KEY),
          unitOfWork: storage.unitOfWork,
        }),
      );
    }
  });

  describe('PgBusinessRepository conformance', () => {
    for (const testCase of businessRepositoryConformance) {
      it(testCase.name, () => testCase.run(storage));
    }
  });

  describe('the tables', () => {
    it('keep businesses behind the tenancy rules, with no exemption', async () => {
      expect(
        findTenantSchemaViolations(
          tablesOf({ businesses: schema.tables.businesses }),
        ),
      ).toEqual([]);
      // Everything else in this test schema belongs to other libs, and is
      // checked by their own tests.
      const others = (
        await schema.admin.query(
          `select tablename from pg_tables
            where schemaname = '${schema.name}' and tablename <> 'businesses'`,
        )
      ).rows.map(
        (row: { tablename: string }) => `${schema.name}.${row.tablename}`,
      );
      const inDatabase = await withSystemTransaction(database, () =>
        findTenantCatalogViolations(requireSystemTransaction(), schema.name, {
          exempt: others,
        }),
      );
      expect(inDatabase).toEqual([]);
    });

    it('exempt the accounts table and the fingerprints, and only those', () => {
      expect(TENANCY_GLOBAL_TABLES).toEqual([
        'tenants',
        'registration_fingerprints',
      ]);
      const { tenants, businesses, registrationFingerprints } = schema.tables;
      const flagged = new Set(
        findTenantSchemaViolations(
          tablesOf({ tenants, businesses, registrationFingerprints }),
        ).map((violation) => violation.table),
      );
      expect([...flagged].sort()).toEqual([
        `${schema.name}.registration_fingerprints`,
        `${schema.name}.tenants`,
      ]);
    });

    it('keep no ID number in the fingerprints table, only its keyed fingerprint (ADR 0141)', async () => {
      const columns = await asAdmin<{ column_name: string }>(
        `select column_name from information_schema.columns
          where table_schema = '${schema.name}' and table_name = 'registration_fingerprints'
          order by column_name`,
      );
      expect(columns.map((column) => column.column_name)).toEqual([
        'business_id',
        'country',
        'field',
        'fingerprint',
        'tenant_id',
        'updated_at',
      ]);
      const index = new PgRegistrationIndex(schema.tables, INDEX_KEY);
      const number = { field: 'tax_id', value: '123456' };
      await storage.unitOfWork.tenant(SHOP, () =>
        index.replace({ country: 'CM', numbers: [number] }),
      );
      const rows = await asAdmin<{ fingerprint: string }>(
        `select fingerprint from ${schema.name}.registration_fingerprints`,
      );
      expect(rows).toEqual([
        { fingerprint: registrationFingerprint(INDEX_KEY, 'CM', number) },
      ]);
      expect(rows[0]?.fingerprint).not.toContain('123456');
      // Under another key the same number is another fingerprint.
      expect(
        registrationFingerprint(new Uint8Array(32).fill(9), 'CM', number),
      ).not.toBe(rows[0]?.fingerprint);
      expect(
        () =>
          new PgRegistrationIndex(
            schema.tables,
            new Uint8Array(REGISTRATION_INDEX_KEY_MIN_BYTES - 1),
          ),
      ).toThrow();
    });

    it('keep nothing about any business in the accounts table', async () => {
      const columns = await asAdmin<{ column_name: string }>(
        `select column_name from information_schema.columns
          where table_schema = '${schema.name}' and table_name = 'tenants'
          order by column_name`,
      );
      expect(columns.map((column) => column.column_name)).toEqual([
        'business_count',
        'id',
        'name',
        'opened_at',
        'owner_user_id',
        'updated_at',
      ]);
    });

    /** A raw insert of a business row, valid unless overridden. */
    const insertBusiness = (
      scope: BusinessScope,
      overrides: Partial<{
        id: string;
        businessId: string;
        tenantId: string;
        status: string;
        country: string;
        currency: string;
        zone: string;
        month: number;
        basis: string;
        steps: string;
        registration: string;
      }> = {},
    ) => {
      const row = {
        id: scope.businessId,
        businessId: scope.businessId,
        tenantId: scope.tenantId,
        status: 'SETUP',
        country: COUNTRY,
        currency: 'XTS',
        zone: 'Africa/Douala',
        month: 7,
        basis: 'accrual',
        steps: '{}',
        registration: '{}',
        ...overrides,
      };
      return inBusiness(
        scope,
        sql`insert into ${table('businesses')}
              (id, tenant_id, business_id, name, country, legal_form, currency,
               time_zone, fiscal_year_start_month, accounting_basis, registration,
               status, setup_steps_done, registered_at)
            values (${row.id}, ${row.tenantId}, ${row.businessId}, 'Ada Shop',
                    ${row.country}, 'ltd', ${row.currency}, ${row.zone}, ${row.month},
                    ${row.basis}, ${row.registration}::jsonb, ${row.status},
                    ${row.steps}::text[], ${START})`,
      );
    };

    it('show a business only its own row, whatever the SQL says', async () => {
      await insertBusiness(SHOP);
      await insertBusiness(DEPOT);
      // No WHERE clause at all: row-level security is what filters.
      const ids = sql`select id from ${table('businesses')}`;
      expect(await inBusiness(SHOP, ids)).toEqual([{ id: SHOP.businessId }]);
      expect(await inBusiness(DEPOT, ids)).toEqual([{ id: DEPOT.businessId }]);
      const outside = await withSystemTransaction(database, async () => {
        const result = await requireSystemTransaction().execute(ids);
        return result.rows;
      });
      expect(outside).toEqual([]);
      // One business can neither change nor delete another's row.
      await inBusiness(
        DEPOT,
        sql`update ${table('businesses')} set name = 'Taken over'`,
      );
      await inBusiness(DEPOT, sql`delete from ${table('businesses')}`);
      expect(
        await asAdmin(
          `select name from ${schema.name}.businesses
            where id = '${SHOP.businessId}'`,
        ),
      ).toEqual([{ name: 'Ada Shop' }]);
    });

    it.each([
      [
        'a row written for another business',
        { id: DEPOT.businessId, businessId: DEPOT.businessId },
        /row-level security/,
      ],
      [
        'a row written for another account',
        { tenantId: '018f0000-0000-7000-8000-00000000f002' },
        /row-level security/,
      ],
      [
        'a second row inside one business',
        { id: '018f0000-0000-7000-8000-00000000b0b0' },
        /businesses_own_row/,
      ],
      ['an unknown status', { status: 'SUSPENDED' }, /businesses_status/],
      ['a country that is not a code', { country: 'xx' }, /businesses_country/],
      [
        'a currency that is not a code',
        { currency: 'xts' },
        /businesses_currency/,
      ],
      [
        'a time zone that is not an area and a place',
        { zone: 'Douala' },
        /businesses_time_zone/,
      ],
      ['no time zone', { zone: '' }, /businesses_time_zone/],
      ['month 13', { month: 13 }, /businesses_fiscal_year/],
      ['an unknown basis', { basis: 'hybrid' }, /businesses_accounting_basis/],
      [
        'an unknown set-up step',
        { steps: '{billing}' },
        /businesses_setup_steps/,
      ],
      [
        'a registration that is not an object',
        { registration: '[]' },
        /businesses_registration/,
      ],
    ])('refuse %s', async (_what, overrides, constraint) => {
      expect(await errorOf(() => insertBusiness(SHOP, overrides))).toMatch(
        constraint,
      );
    });

    it('refuse an account with no business, or with a name that is not one', async () => {
      const insert = (count: number, name: string) =>
        errorOf(() =>
          inBusiness(
            SHOP,
            sql`insert into ${table('tenants')}
                  (id, name, owner_user_id, business_count, opened_at)
                values (${TENANT}, ${name},
                        '018f0000-0000-7000-8000-0000000000a1', ${count},
                        ${START})`,
          ),
        );
      expect(await insert(0, 'Ada Group')).toMatch(/tenants_business_count/);
      expect(await insert(1, 'A')).toMatch(/tenants_name/);
      expect(await insert(1, 'Ada Group')).toBe('nothing was thrown');
    });

    it('give the last place in an account to one claim when many arrive at once', async () => {
      await storage.unitOfWork.tenant(SHOP, () =>
        storage.tenants.create({
          id: TENANT,
          name: 'Ada Group',
          ownerUserId: '018f0000-0000-7000-8000-0000000000a1',
          businessCount: 1,
          createdAt: START,
        }),
      );
      // Room for two more (three in all), and twelve claims at once, each
      // from a different business of the account.
      const claims = await Promise.all(
        Array.from({ length: 12 }, (_, n) =>
          storage.unitOfWork.tenant(
            {
              tenantId: TENANT,
              businessId: `018f0000-0000-7000-8000-0000000c${String(n).padStart(4, '0')}`,
            },
            () => storage.tenants.claimBusinessSlot(TENANT, 3),
          ),
        ),
      );
      expect(claims.filter(Boolean)).toHaveLength(2);
      expect(
        await asAdmin(`select business_count from ${schema.name}.tenants`),
      ).toEqual([{ business_count: 3 }]);
    });
  });

  describe('the use cases, on the real database, with the real identity', () => {
    let businesses: BusinessesService;
    let access: AccessService;
    let users: PgUserRepository;
    let newId: () => string;
    let clock: FixedClock;
    let phones: number;

    const person = async (name: string): Promise<string> => {
      phones += 1;
      const phone = {
        kind: 'phone',
        value: `+2376000000${String(phones).padStart(2, '0')}`,
      } as const;
      const id = newId();
      await withSystemTransaction(database, async () => {
        await users.create({
          id,
          name,
          locale: 'en',
          identifiers: [phone],
          passwordHash: null,
          createdAt: START,
        });
        await users.markIdentifierVerified(id, phone, START);
      });
      return id;
    };

    const identityStorage = () => ({
      users,
      roles: new PgRoleRepository(schema.tables),
      memberships: new PgMembershipRepository(schema.tables),
      directory: new PgMembershipDirectory(schema.tables),
      unitOfWork: createPgAccessUnitOfWork(database),
      entitlements: createFixedEntitlements(['sales', 'pos']),
      clock,
      newId,
    });

    const make = (
      overrides: { access?: BusinessAccess; audit?: TenancyAudit } = {},
    ): BusinessesService =>
      createBusinesses({
        ...storage,
        branches: new PgBranchRepository(schema.tables),
        packs,
        // Identity's own provisioning, joined to the same transaction.
        access: overrides.access ?? access,
        audit: overrides.audit,
        clock,
        newId,
      });

    /** What the gateway does: identity says who the person is here. */
    const actorFor = async (
      userId: string,
      scope: BusinessScope,
    ): Promise<Actor> => {
      const who = await access.authorize({
        userId,
        businessId: scope.businessId,
      });
      return {
        userId,
        isOwner: who.isOwner,
        permissions: who.permissions,
      };
    };

    const scopeOf = (business: { id: string; tenantId: string }) => ({
      tenantId: business.tenantId,
      businessId: business.id,
    });

    beforeEach(() => {
      newId = createUuidV7Generator();
      clock = new FixedClock(START);
      phones = 0;
      users = new PgUserRepository(schema.tables);
      access = createAccess({
        ...identityStorage(),
        memberSessions: createRecordingMemberSessions(),
      });
      businesses = make();
    });

    it('creates the account, the business, its roles and its owner together', async () => {
      const ada = await person('Ada Owner');
      const { tenant, business } = await businesses.createBusiness({
        ...VALID,
        userId: ada,
      });
      const scope = scopeOf(business);
      expect(
        await asAdmin(
          `select id, owner_user_id, business_count from ${schema.name}.tenants`,
        ),
      ).toEqual([{ id: tenant.id, owner_user_id: ada, business_count: 1 }]);
      expect(
        await asAdmin(
          `select id, business_id, tenant_id, status, registration
             from ${schema.name}.businesses`,
        ),
      ).toEqual([
        {
          id: business.id,
          business_id: business.id,
          tenant_id: tenant.id,
          status: 'SETUP',
          registration: { tax_id: '123456', regime: 'small' },
        },
      ]);
      // Identity sees the business at once, with Ada as its owner.
      expect(await access.listBusinesses({ userId: ada })).toEqual([scope]);
      const who = await access.authorize({
        userId: ada,
        businessId: business.id,
      });
      expect(who).toMatchObject({ isOwner: true, tenantId: tenant.id });
      expect(
        await asAdmin(
          `select count(*)::int as n from ${schema.name}.roles
            where business_id = '${business.id}'`,
        ),
      ).toEqual([{ n: 8 }]);
    });

    it('locks a business in set-up for everyone but its owner, and opens it when set-up is finished', async () => {
      const ada = await person('Ada Owner');
      const cy = await person('Cy Cashier');
      const { business } = await businesses.createBusiness({
        ...VALID,
        userId: ada,
      });
      const scope = scopeOf(business);
      const cashier = await storage.unitOfWork.tenant(scope, () =>
        new PgRoleRepository(schema.tables).findByKey('cashier'),
      );
      await access.addMember({
        scope,
        actorUserId: ada,
        userId: cy,
        roleId: cashier?.id as string,
      });

      // Identity lets Cy in: he is an active member.
      const cyHere = await actorFor(cy, scope);
      expect(cyHere.isOwner).toBe(false);
      // Tenancy does not, while the business is being set up.
      expect(
        await errorOf(() => businesses.openBusiness({ scope, actor: cyHere })),
      ).toBe(TENANCY_ERRORS.BUSINESS_IN_SETUP);
      // The owner works in it throughout.
      const adaHere = await actorFor(ada, scope);
      expect(
        (await businesses.openBusiness({ scope, actor: adaHere })).status,
      ).toBe('SETUP');

      await businesses.completeSetupStep({
        scope,
        actor: adaHere,
        step: 'chart',
      });
      expect(
        await errorOf(() => businesses.openBusiness({ scope, actor: cyHere })),
      ).toBe(TENANCY_ERRORS.BUSINESS_IN_SETUP);
      await businesses.completeSetupStep({
        scope,
        actor: adaHere,
        step: 'products',
      });
      expect(
        await businesses.openBusiness({ scope, actor: cyHere }),
      ).toMatchObject({ id: business.id, status: 'ACTIVE' });
      // A cashier still may not change what the business is.
      expect(
        await errorOf(() =>
          businesses.updateBusiness({
            scope,
            actor: cyHere,
            changes: { name: 'Taken Over' },
          }),
        ),
      ).toBe(TENANCY_ERRORS.ACCESS_DENIED);
    });

    it('creates nothing at all when the owner’s access cannot be set up', async () => {
      const ada = await person('Ada Owner');
      const failing = make({
        access: {
          provisionBusiness: async (input) => {
            // Identity does part of its work, then fails.
            await access.provisionBusiness(input);
            throw new Error('identity failed half-way');
          },
        },
      });
      expect(
        await errorOf(() => failing.createBusiness({ ...VALID, userId: ada })),
      ).toBe('identity failed half-way');
      for (const name of [
        'tenants',
        'businesses',
        'branches',
        'roles',
        'memberships',
        'user_businesses',
      ]) {
        expect(
          await asAdmin(
            `select count(*)::int as n from ${schema.name}.${name}`,
          ),
        ).toEqual([{ n: 0 }]);
      }
    });

    it('adds a second business to the account, with its own roles and its own row', async () => {
      const ada = await person('Ada Owner');
      const ben = await person('Ben Other');
      const first = await businesses.createBusiness({ ...VALID, userId: ada });
      const second = await businesses.createBusiness({
        ...VALID,
        userId: ada,
        tenantId: first.tenant.id,
        name: 'Ada Depot',
      });
      expect(second.tenant.businessCount).toBe(2);
      expect(
        await asAdmin(`select business_count from ${schema.name}.tenants`),
      ).toEqual([{ business_count: 2 }]);
      expect(await access.listBusinesses({ userId: ada })).toHaveLength(2);
      // Each business reads its own name and no other.
      expect(await businesses.businessName(scopeOf(first.business))).toBe(
        'Ada Shop',
      );
      expect(await businesses.businessName(scopeOf(second.business))).toBe(
        'Ada Depot',
      );
      // Someone else cannot add a business to Ada's account.
      expect(
        await errorOf(() =>
          businesses.createBusiness({
            ...VALID,
            userId: ben,
            tenantId: first.tenant.id,
          }),
        ),
      ).toBe(TENANCY_ERRORS.ACCESS_DENIED);
    });

    it('refuses a change made from a copy that is out of date', async () => {
      const ada = await person('Ada Owner');
      const { business } = await businesses.createBusiness({
        ...VALID,
        userId: ada,
      });
      const scope = scopeOf(business);
      await businesses.updateBusiness({
        scope,
        actor: await actorFor(ada, scope),
        changes: { name: 'Ada Stores' },
      });
      expect(
        await errorOf(() =>
          storage.unitOfWork.tenant(scope, () =>
            storage.businesses.update({ ...business, name: 'Late' }),
          ),
        ),
      ).toBe(TENANCY_ERRORS.CHANGED_MEANWHILE);
    });

    it('gives invites the business’s real name', async () => {
      const ada = await person('Ada Owner');
      const { business } = await businesses.createBusiness({
        ...VALID,
        userId: ada,
        name: 'Ada Shop & Sons',
      });
      const scope = scopeOf(business);
      const sms = createFakeSmsSender(clock);
      const invites = createInvites({
        ...identityStorage(),
        invites: new PgInviteRepository(schema.tables),
        inviteTokens: new PgInviteTokenDirectory(schema.tables),
        tokenCodec: createNodeTokenCodec(),
        messenger: createMessenger({
          sms,
          whatsapp: createFakeWhatsAppSender(clock),
          email: createFakeEmailSender(clock),
        }),
        // Tenancy answers identity's question.
        businesses: { nameOf: (asked) => businesses.businessName(asked) },
        appName: 'HK',
        inviteLink: (token) => `https://app.example.test/invite/${token}`,
      });
      const cashier = await storage.unitOfWork.tenant(scope, () =>
        new PgRoleRepository(schema.tables).findByKey('cashier'),
      );
      await invites.inviteMember({
        scope,
        actorUserId: ada,
        identifier: '+237600000500',
        roleId: cashier?.id as string,
      });
      expect(sms.last()?.text).toMatch(/^HK: Ada Shop & Sons invites you/);
    });

    it('records the creation and changes in the business’s own audit chain, without registration numbers', async () => {
      const log = createAuditLog({
        store: new PgAuditStore(
          schema.tables.auditEvents,
          schema.tables.auditChains,
        ),
        sha256: nodeSha256,
        clock,
        newId,
      });
      const audited = make({
        audit: {
          record: async (scope, event) => {
            await log.record(scope, {
              actor: { type: 'user', id: event.actorUserId as string },
              action: event.action,
              entityType: event.entityType,
              entityId: event.entityId,
              details: event.details,
            });
          },
        },
      });
      const ada = await person('Ada Owner');
      const { business } = await audited.createBusiness({
        ...VALID,
        userId: ada,
      });
      const scope = scopeOf(business);
      const adaHere = await actorFor(ada, scope);
      await audited.updateBusiness({
        scope,
        actor: adaHere,
        changes: { registration: { tax_id: '654321', regime: 'standard' } },
      });
      await audited.completeSetupStep({ scope, actor: adaHere, step: 'chart' });

      const events = await storage.unitOfWork.tenant(scope, () =>
        log.list(scope),
      );
      expect(events.map((event) => [event.action, event.details])).toEqual([
        [
          'create',
          {
            country: COUNTRY,
            legalForm: 'ltd',
            currency: 'XTS',
            newAccount: true,
          },
        ],
        ['update', { fields: ['registration'] }],
        [
          'update',
          {
            change: 'setup_step',
            step: 'chart',
            status: 'SETUP',
            opened: false,
          },
        ],
      ]);
      const check = await storage.unitOfWork.tenant(scope, () =>
        log.verify(scope),
      );
      expect(check.ok).toBe(true);
      expect(JSON.stringify(events)).not.toMatch(/123456|654321/);
    });

    it('keeps identity’s own answer for someone who is not a member', async () => {
      const ada = await person('Ada Owner');
      const stranger = await person('Sam Stranger');
      const { business } = await businesses.createBusiness({
        ...VALID,
        userId: ada,
      });
      // Identity refuses first, so tenancy is never asked.
      expect(await errorOf(() => actorFor(stranger, scopeOf(business)))).toBe(
        IDENTITY_ERRORS.ACCESS_DENIED,
      );
    });
  });
});
