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
  STEP_UP_PARITY_TRANSCRIPT,
  createAccess,
  createAccessAudit,
  createFixedEntitlements,
  createStepUp,
  pinRepositoryConformance,
  runStepUpParityScenario,
  stepUpAttemptsConformance,
  type AccessAudit,
  type AccessService,
  type AccessUnitOfWork,
  type BusinessScope,
  type StepUpService,
  type StepUpStorageSubject,
  createRecordingMemberSessions,
} from '@hk/core/identity/application';
import { IDENTITY_ERRORS } from '@hk/core/identity/domain';
import {
  createDatabase,
  requireSystemTransaction,
  requireTenantTransaction,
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
} from '@hk/platform/universal';
import { sql } from 'drizzle-orm';
import { accessTables, type AccessTables } from './access-schema';
import { createArgon2idPasswordHasher } from './node-crypto';
import {
  PgMembershipDirectory,
  PgMembershipRepository,
  PgRoleRepository,
  createPgAccessUnitOfWork,
} from './pg-access';
import { PgUserRepository } from './pg-repositories';
import { PgPinRepository, PgStepUpAttemptsRepository } from './pg-step-up';
import { identityTables, type IdentityTables } from './schema';

// Every name, phone number, id and PIN in this file is invented.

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
const VOID = 'invoices:void';
// Made up for the tests.
const PIN = '482915';
const WRONG_PIN = '000001';

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres('step-up on PostgreSQL', () => {
  let schema: TestSchema<
    IdentityTables &
      AccessTables & {
        auditEvents: AuditEventsTable;
        auditChains: AuditChainsTable;
      }
  >;
  let database: Database;
  let unitOfWork: AccessUnitOfWork;
  let storage: StepUpStorageSubject;
  let users: PgUserRepository;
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
    unitOfWork.tenant(scope, async () => {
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
      prefix: 'stepup',
      define: (pgSchema) => ({
        ...identityTables(pgSchema),
        ...accessTables(pgSchema),
        auditEvents: auditEventsTable(pgSchema),
        auditChains: auditChainsTable(pgSchema),
      }),
    });
    database = createDatabase({
      url: schema.appUrl,
      name: 'step-up-spec',
      maxConnections: 12,
    });
    unitOfWork = createPgAccessUnitOfWork(database);
    storage = {
      pins: new PgPinRepository(schema.tables, newRowId),
      stepUpAttempts: new PgStepUpAttemptsRepository(schema.tables, newRowId),
      unitOfWork,
    };
    users = new PgUserRepository(schema.tables);
  });

  afterAll(async () => {
    await database?.close();
    await schema?.drop();
  });

  beforeEach(async () => {
    await schema.truncate(
      'roles',
      'memberships',
      'user_businesses',
      'member_pins',
      'step_up_attempts',
      'audit_events',
    );
    await schema.admin.query(`delete from ${schema.name}.users`);
  });

  describe('PgPinRepository conformance', () => {
    for (const testCase of pinRepositoryConformance) {
      it(testCase.name, () => testCase.run(storage));
    }
  });

  describe('PgStepUpAttemptsRepository conformance', () => {
    for (const testCase of stepUpAttemptsConformance) {
      it(testCase.name, () => testCase.run(storage));
    }
  });

  it('runs the offline use cases to the same result as every other storage', async () => {
    expect(
      await runStepUpParityScenario({
        ...storage,
        users,
        roles: new PgRoleRepository(schema.tables),
        memberships: new PgMembershipRepository(schema.tables),
      }),
    ).toEqual(STEP_UP_PARITY_TRANSCRIPT);
  });

  describe('the tables', () => {
    const MEMBER = '018f0000-0000-7000-8000-000000007001';
    const ROW_1 = '018f0000-0000-7000-8000-000000009001';
    const ROW_2 = '018f0000-0000-7000-8000-000000009002';

    const insertPin = (
      scope: BusinessScope,
      id: string,
      overrides: Partial<{ businessId: string; version: number }> = {},
    ) =>
      inBusiness(
        scope,
        sql`insert into ${table('member_pins')}
              (id, tenant_id, business_id, membership_id, pin_hash,
               pin_version, set_at)
            values (${id}, ${scope.tenantId},
                    ${overrides.businessId ?? scope.businessId}, ${MEMBER},
                    'a-hash', ${overrides.version ?? 1}, ${START})`,
      );

    const insertAttempts = (
      scope: BusinessScope,
      id: string,
      overrides: Partial<{
        businessId: string;
        kind: string;
        subject: string;
        count: number;
      }> = {},
    ) =>
      inBusiness(
        scope,
        sql`insert into ${table('step_up_attempts')}
              (id, tenant_id, business_id, subject_kind, subject_id, count)
            values (${id}, ${scope.tenantId},
                    ${overrides.businessId ?? scope.businessId},
                    ${overrides.kind ?? 'device'},
                    ${overrides.subject ?? 'till-1'}, ${overrides.count ?? 1})`,
      );

    it.each(['member_pins', 'step_up_attempts'] as const)(
      'show a business only its own rows of %s, whatever the SQL says',
      async (name) => {
        const insert = name === 'member_pins' ? insertPin : insertAttempts;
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
        // Another business can neither change nor delete it.
        await inBusiness(DEPOT, sql`delete from ${table(name)}`);
        expect(
          await asAdmin(
            `select count(*)::int as n from ${schema.name}.${name}`,
          ),
        ).toEqual([{ n: 1 }]);
        // And cannot write a row that claims to be the first business's.
        expect(
          await errorOf(() =>
            insert(DEPOT, ROW_2, { businessId: SHOP.businessId }),
          ),
        ).toMatch(/row-level security/);
      },
    );

    it('keep one PIN per member, and let another business have its own', async () => {
      await insertPin(SHOP, ROW_1);
      expect(await errorOf(() => insertPin(SHOP, ROW_2))).toMatch(
        /member_pins_business_membership_uq/,
      );
      await insertPin(DEPOT, ROW_2);
    });

    it.each([
      [
        'a PIN version below one',
        () => insertPin(SHOP, ROW_1, { version: 0 }),
        /member_pins_version/,
      ],
      [
        'a count for something that is neither a device nor a member',
        () => insertAttempts(SHOP, ROW_1, { kind: 'user' }),
        /step_up_attempts_kind/,
      ],
      [
        'a negative count',
        () => insertAttempts(SHOP, ROW_1, { count: -1 }),
        /step_up_attempts_count/,
      ],
      [
        'a count for nothing',
        () => insertAttempts(SHOP, ROW_1, { subject: '' }),
        /step_up_attempts_subject/,
      ],
      [
        'a count for a subject with too long a name',
        () => insertAttempts(SHOP, ROW_1, { subject: 'x'.repeat(65) }),
        /step_up_attempts_subject/,
      ],
    ])('refuse %s', async (_what, insert, constraint) => {
      expect(await errorOf(insert)).toMatch(constraint);
    });

    it('keep one count per subject', async () => {
      await insertAttempts(SHOP, ROW_1);
      expect(await errorOf(() => insertAttempts(SHOP, ROW_2))).toMatch(
        /step_up_attempts_subject_uq/,
      );
      await insertAttempts(SHOP, ROW_2, { kind: 'member' });
    });
  });

  describe('the step-up use cases, on the real database', () => {
    let access: AccessService;
    let stepUp: StepUpService;
    let newId: () => string;
    let clock: FixedClock;
    let owner: string;
    let cashier: string;
    let manager: { userId: string; membershipId: string };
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

    const roles = () => new PgRoleRepository(schema.tables);

    const shared = () => ({
      users,
      roles: roles(),
      memberships: new PgMembershipRepository(schema.tables),
      unitOfWork,
      entitlements: createFixedEntitlements(['sales', 'pos', 'inventory']),
      clock,
    });

    const makeStepUp = (audit?: AccessAudit): StepUpService =>
      createStepUp({
        ...shared(),
        pins: storage.pins,
        stepUpAttempts: storage.stepUpAttempts,
        audit,
        // The real algorithm, with small settings so the tests stay quick.
        pinHasher: createArgon2idPasswordHasher({
          memoryKiB: 64,
          passes: 2,
          parallelism: 1,
        }),
      });

    const join = async (name: string, key: 'cashier' | 'manager') => {
      const userId = await person(name);
      const role = await unitOfWork.tenant(SHOP, () => roles().findByKey(key));
      const membership = await access.addMember({
        scope: SHOP,
        actorUserId: owner,
        userId,
        roleId: role?.id as string,
      });
      return { userId, membershipId: membership.id };
    };

    const approve = (
      pin: string,
      extra: { deviceId?: string; service?: StepUpService } = {},
    ) =>
      (extra.service ?? stepUp).approve({
        scope: SHOP,
        requestedBy: cashier,
        deviceId: extra.deviceId ?? 'till-1',
        approverUserId: manager.userId,
        pin,
        permission: VOID,
      });

    beforeEach(async () => {
      newId = createUuidV7Generator();
      clock = new FixedClock(START);
      phones = 0;
      access = createAccess({
        ...shared(),
        memberSessions: createRecordingMemberSessions(),
        directory: new PgMembershipDirectory(schema.tables),
        newId,
      });
      stepUp = makeStepUp();
      owner = await person('Ada Owner');
      await access.provisionBusiness({ scope: SHOP, ownerUserId: owner });
      cashier = (await join('Kofi Cashier', 'cashier')).userId;
      manager = await join('Mina Manager', 'manager');
      await stepUp.setPin({
        scope: SHOP,
        userId: manager.userId,
        pin: PIN,
        signedInAt: START,
      });
    });

    it('stores an Argon2id hash, and never the PIN', async () => {
      const rows = await asAdmin<{ pin_hash: string; pin_version: number }>(
        `select * from ${schema.name}.member_pins`,
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]?.pin_hash).toMatch(/^\$argon2id\$v=19\$m=64,t=2,p=1\$/);
      expect(rows[0]?.pin_version).toBe(1);
      expect(JSON.stringify(rows)).not.toContain(PIN);
    });

    it('approves with the right PIN and refuses a wrong one', async () => {
      const approval = await approve(PIN);
      expect(approval).toMatchObject({
        approverUserId: manager.userId,
        approverMembershipId: manager.membershipId,
        requestedBy: cashier,
        permission: VOID,
        deviceId: 'till-1',
      });
      expect(await errorOf(() => approve(WRONG_PIN))).toBe(
        IDENTITY_ERRORS.PIN_INVALID,
      );
      // The wrong try is in the database: it was not rolled back with the error.
      expect(
        await asAdmin(
          `select subject_kind, count from ${schema.name}.step_up_attempts
            order by subject_kind`,
        ),
      ).toEqual([
        { subject_kind: 'device', count: 1 },
        { subject_kind: 'member', count: 1 },
      ]);
      await approve(PIN);
      expect(
        await asAdmin(`select 1 from ${schema.name}.step_up_attempts`),
      ).toEqual([]);
    });

    it('checks at most five PINs however many guesses arrive at once', async () => {
      // Twenty guesses at the same moment, each from its own till, so only
      // the approver's own count can stop them.
      const guesses = Array.from({ length: 20 }, (_, index) =>
        errorOf(() =>
          approve(String(100000 + index), { deviceId: `till-${index}` }),
        ),
      );
      const answers = await Promise.all(guesses);
      expect(
        answers.filter((code) => code === IDENTITY_ERRORS.PIN_INVALID),
      ).toHaveLength(5);
      expect(
        answers.filter((code) => code === IDENTITY_ERRORS.PIN_LOCKED),
      ).toHaveLength(15);
      // The right PIN is now refused too, on any till.
      expect(await errorOf(() => approve(PIN, { deviceId: 'till-99' }))).toBe(
        IDENTITY_ERRORS.PIN_LOCKED,
      );
      clock.advance(15 * 60_000);
      expect((await approve(PIN)).approverUserId).toBe(manager.userId);
    });

    it('checks at most five PINs on one till however many arrive at once', async () => {
      const second = await join('Musa Manager', 'manager');
      await stepUp.setPin({
        scope: SHOP,
        userId: second.userId,
        pin: '730164',
        signedInAt: START,
      });
      // Two approvers guessed at alternately on one till: the till's count
      // is what stops it.
      const answers = await Promise.all(
        Array.from({ length: 12 }, (_, index) =>
          errorOf(() =>
            stepUp.approve({
              scope: SHOP,
              requestedBy: cashier,
              deviceId: 'till-1',
              approverUserId: index % 2 === 0 ? manager.userId : second.userId,
              pin: String(100000 + index),
              permission: VOID,
            }),
          ),
        ),
      );
      expect(
        answers.filter((code) => code === IDENTITY_ERRORS.PIN_INVALID),
      ).toHaveLength(5);
      expect(
        answers.filter((code) => code === IDENTITY_ERRORS.PIN_LOCKED),
      ).toHaveLength(7);
    });

    it('keeps one business’s PINs and locks out of another', async () => {
      const dee = await person('Dee Depot');
      await access.provisionBusiness({ scope: DEPOT, ownerUserId: dee });
      for (let n = 0; n < 5; n += 1) await errorOf(() => approve(WRONG_PIN));
      expect(await errorOf(() => approve(PIN))).toBe(
        IDENTITY_ERRORS.PIN_LOCKED,
      );
      // The same till id in another business has its own count.
      expect(
        await unitOfWork.tenant(DEPOT, () =>
          storage.stepUpAttempts.read({ kind: 'device', id: 'till-1' }),
        ),
      ).toEqual({ count: 0, lastAttemptAt: null, lockedUntil: null });
      expect(
        await unitOfWork.tenant(DEPOT, () => storage.pins.membershipsWithPin()),
      ).toEqual([]);
    });

    it('records PIN changes, approvals and lockouts in the business’s audit chain, without the PIN', async () => {
      const log = createAuditLog({
        store: new PgAuditStore(
          schema.tables.auditEvents,
          schema.tables.auditChains,
        ),
        sha256: nodeSha256,
        clock,
        newId,
      });
      const audited = makeStepUp(createAccessAudit(log));
      await audited.setPin({
        scope: SHOP,
        userId: manager.userId,
        pin: '730164',
        currentPin: PIN,
        signedInAt: START,
      });
      await approve('730164', { service: audited });
      for (let n = 0; n < 5; n += 1) {
        await errorOf(() => approve(WRONG_PIN, { service: audited }));
      }
      const events = await unitOfWork.tenant(SHOP, () => log.list(SHOP));
      expect(
        events.map((event) => [
          event.entityType,
          event.action,
          event.actor,
          (event.details as { change?: string }).change ?? null,
        ]),
      ).toEqual([
        [
          'core.member_pin',
          'update',
          { type: 'user', id: manager.userId },
          null,
        ],
        [
          'core.step_up',
          'create',
          { type: 'user', id: manager.userId },
          'approve',
        ],
        ['core.step_up', 'update', { type: 'user', id: cashier }, 'locked'],
      ]);
      const check = await unitOfWork.tenant(SHOP, () => log.verify(SHOP));
      expect(check.ok).toBe(true);
      const written = JSON.stringify(events);
      expect(written).not.toMatch(/482915|730164|argon2/);
    });
  });
});
