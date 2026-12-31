import {
  createAuditLog,
  type AuditLog,
  type RecordAuditInput,
} from '@hk/core/audit/application';
import {
  AUDIT_ERRORS,
  GENESIS_HASH,
  PLATFORM_AUDIT_SCOPE,
  accountAuditScope,
  type AuditScope,
} from '@hk/core/audit/domain';
import {
  createDatabase,
  findTenantSchemaViolations,
  requireSystemTransaction,
  runWithTenantContext,
  tablesOf,
  withSystemTransaction,
  withTenantTransaction,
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
  systemClock,
} from '@hk/platform/universal';
import { sql } from 'drizzle-orm';
import { Client } from 'pg';
import {
  accountAuditEventsTable,
  type AccountAuditEventsTable,
} from './account-schema';
import { nodeSha256 } from './node-sha256';
import { PgAccountAuditStore } from './pg-account-audit-store';
import { PgAuditStore } from './pg-audit-store';
import { PgPlatformAuditStore } from './pg-platform-audit-store';
import {
  platformAuditEventsTable,
  type PlatformAuditEventsTable,
} from './platform-schema';
import {
  auditChainsTable,
  auditEventsTable,
  type AuditChainsTable,
  type AuditEventsTable,
} from './schema';
import { platformAuditWriteOnceStatements } from './write-once';

/**
 * The platform trail on a real PostgreSQL (ADR 0120): HK_TEST_DATABASE_URL,
 * or `pnpm infra:up` locally. CI always has one. Every id is invented.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const staffA = '019400c0-0000-7000-8000-0000000000a1';
const staffB = '019400c0-0000-7000-8000-0000000000a2';
const userA = '018f0000-0000-7000-8000-0000000000a1';
const business: AuditScope = {
  tenantId: '018f0000-0000-7000-8000-00000000000a',
  businessId: '018f0000-0000-7000-8000-00000000000b',
};

const input = (
  overrides: Partial<RecordAuditInput> = {},
): RecordAuditInput => ({
  actor: { type: 'staff', id: staffA },
  action: 'create',
  entityType: 'platform.staff_session',
  entityId: 'session-1',
  details: { secondStep: 'authenticator' },
  requestId: 'req-1',
  ...overrides,
});

const messageOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    if (isDomainError(error)) return error.code;
    const cause = (error as { cause?: { message?: string } }).cause;
    return cause?.message ?? (error as Error).message;
  }
  return 'nothing was thrown';
};

describe('platformAuditWriteOnceStatements', () => {
  it('revokes update, delete and truncate from the app role', () => {
    expect(
      platformAuditWriteOnceStatements({
        schema: 'core',
        appRole: 'hk_core_app',
      }),
    ).toEqual([
      'revoke update, delete, truncate on table core.platform_audit_events from hk_core_app',
    ]);
  });

  it.each([
    ['core; drop table x', 'hk_core_app'],
    ['core', 'hk_core_app; --'],
  ])('refuses %j / %j as identifiers', (schema, appRole) => {
    expect(() => platformAuditWriteOnceStatements({ schema, appRole })).toThrow(
      /lower-case letters, digits and underscores/,
    );
  });
});

describeWithPostgres('PgPlatformAuditStore', () => {
  let schema: TestSchema<{
    platformAuditEvents: PlatformAuditEventsTable;
    accountAuditEvents: AccountAuditEventsTable;
    auditEvents: AuditEventsTable;
    auditChains: AuditChainsTable;
  }>;
  let database: Database;
  let log: AuditLog;

  const record = (overrides?: Partial<RecordAuditInput>) =>
    withSystemTransaction(database, () =>
      log.record(PLATFORM_AUDIT_SCOPE, input(overrides)),
    );

  const verify = () =>
    withSystemTransaction(database, () => log.verify(PLATFORM_AUDIT_SCOPE));

  const table = () => sql.raw(`${schema.name}.platform_audit_events`);

  /** Runs a statement as the service's role, and says whether it was allowed. */
  const asService = async (statement: string): Promise<string> => {
    const client = new Client({ connectionString: schema.appUrl });
    await client.connect();
    try {
      await client.query(statement);
      return 'allowed';
    } catch (error) {
      return (error as Error).message;
    } finally {
      await client.end();
    }
  };

  beforeAll(async () => {
    schema = await createTestSchema({
      adminUrl: adminUrl as string,
      prefix: 'platformaudit',
      define: (pgSchema) => ({
        platformAuditEvents: platformAuditEventsTable(pgSchema),
        accountAuditEvents: accountAuditEventsTable(pgSchema),
        auditEvents: auditEventsTable(pgSchema),
        auditChains: auditChainsTable(pgSchema),
      }),
    });
    for (const statement of platformAuditWriteOnceStatements({
      schema: schema.name,
      appRole: `${schema.name}_app`,
    })) {
      await schema.admin.query(statement);
    }
    database = createDatabase({
      url: schema.appUrl,
      name: 'platform-audit-spec',
    });
    log = createAuditLog({
      store: new PgPlatformAuditStore(schema.tables.platformAuditEvents),
      sha256: nodeSha256,
      clock: systemClock,
      newId: createUuidV7Generator(),
    });
  });

  afterAll(async () => {
    await database?.close();
    await schema?.drop();
  });

  beforeEach(async () => {
    await schema.admin.query(
      `truncate ${schema.name}.platform_audit_events, ${schema.name}.account_audit_events, ${schema.name}.audit_events, ${schema.name}.audit_chains`,
    );
  });

  describe('recording', () => {
    it('records a staff member’s actions and the system’s in one chain, verified with real SHA-256', async () => {
      const first = await record({ actor: { type: 'system', id: null } });
      const second = await record();
      const third = await record({ actor: { type: 'staff', id: staffB } });
      expect(first).toMatchObject({
        ...PLATFORM_AUDIT_SCOPE,
        sequence: 1,
        previousHash: GENESIS_HASH,
      });
      expect(second.previousHash).toBe(first.hash);
      expect(await verify()).toEqual({
        ok: true,
        checked: 3,
        head: { sequence: 3, hash: third.hash },
      });
      const read = await withSystemTransaction(database, () =>
        log.list(PLATFORM_AUDIT_SCOPE, { order: 'desc', limit: 2 }),
      );
      expect(read.map((event) => [event.sequence, event.actor])).toEqual([
        [3, { type: 'staff', id: staffB }],
        [2, { type: 'staff', id: staffA }],
      ]);
    });

    it('is undone when the transaction it is part of rolls back', async () => {
      await record();
      await expect(
        withSystemTransaction(database, async () => {
          await log.record(PLATFORM_AUDIT_SCOPE, input({ entityId: 'lost' }));
          throw new Error('the change failed');
        }),
      ).rejects.toThrow('the change failed');
      expect((await record()).sequence).toBe(2);
    });

    it('keeps one chain when many transactions record at once', async () => {
      await Promise.all(
        Array.from({ length: 25 }, (_, n) =>
          record({ entityId: `session-${n}` }),
        ),
      );
      expect(await verify()).toMatchObject({ ok: true, checked: 25 });
    });

    it('refuses a user or a service as the actor: only staff and the system act here', async () => {
      for (const actor of [
        { type: 'user', id: userA },
        { type: 'service', id: 'billing' },
      ] as const) {
        expect(await messageOf(() => record({ actor }))).toBe(
          AUDIT_ERRORS.SCOPE_MISMATCH,
        );
      }
      expect(await verify()).toMatchObject({ ok: true, checked: 0 });
    });
  });

  describe('a staff action on a business (ADR 0125)', () => {
    const businessLog = () =>
      createAuditLog({
        store: new PgAuditStore(
          schema.tables.auditEvents,
          schema.tables.auditChains,
        ),
        sha256: nodeSha256,
        clock: systemClock,
        newId: createUuidV7Generator(),
      });

    /** In the business's tenant transaction: its trail, then the platform's. */
    const inBusiness = (fail: boolean) =>
      runWithTenantContext(business, () =>
        withTenantTransaction(database, async () => {
          await businessLog().record(
            business,
            input({
              entityType: 'core.entitlement_claim',
              entityId: 'claim-1',
            }),
          );
          await log.record(
            PLATFORM_AUDIT_SCOPE,
            input({
              entityType: 'core.entitlement_claim',
              entityId: 'claim-1',
            }),
          );
          if (fail) throw new Error('the change failed');
        }),
      );

    const businessEvents = () =>
      runWithTenantContext(business, () =>
        withTenantTransaction(database, () =>
          businessLog().list(business, { order: 'asc', limit: 10 }),
        ),
      );

    it('is recorded in the business’s own transaction, with the staff member in both trails', async () => {
      await inBusiness(false);
      const [entry] = await businessEvents();
      expect(entry?.actor).toEqual({ type: 'staff', id: staffA });
      const platform = await withSystemTransaction(database, () =>
        log.list(PLATFORM_AUDIT_SCOPE, { order: 'asc', limit: 10 }),
      );
      expect(platform.map((event) => [event.entityId, event.actor])).toEqual([
        ['claim-1', { type: 'staff', id: staffA }],
      ]);
      expect(await verify()).toMatchObject({ ok: true, checked: 1 });
    });

    it('leaves neither trail written when the business’s transaction rolls back', async () => {
      await expect(inBusiness(true)).rejects.toThrow('the change failed');
      expect(await businessEvents()).toEqual([]);
      expect(await verify()).toMatchObject({ ok: true, checked: 0 });
    });

    it('keeps one platform chain when staff work on a business and on the platform at once', async () => {
      await Promise.all(
        Array.from({ length: 10 }, (_, n) =>
          n % 2 === 0
            ? inBusiness(false)
            : record({ entityId: `session-${n}` }),
        ),
      );
      expect(await verify()).toMatchObject({ ok: true, checked: 10 });
    });
  });

  describe('the scopes', () => {
    it('takes the platform trail only, and the other stores never take it', async () => {
      expect(
        await messageOf(() =>
          withSystemTransaction(database, () =>
            log.record(accountAuditScope(userA), input()),
          ),
        ),
      ).toBe(AUDIT_ERRORS.SCOPE_MISMATCH);
      expect(
        await messageOf(() =>
          withSystemTransaction(database, () => log.record(business, input())),
        ),
      ).toBe(AUDIT_ERRORS.SCOPE_MISMATCH);

      const common = {
        sha256: nodeSha256,
        clock: systemClock,
        newId: createUuidV7Generator(),
      };
      const accountLog = createAuditLog({
        ...common,
        store: new PgAccountAuditStore(schema.tables.accountAuditEvents),
      });
      expect(
        await messageOf(() =>
          withSystemTransaction(database, () =>
            accountLog.record(PLATFORM_AUDIT_SCOPE, input()),
          ),
        ),
      ).toBe(AUDIT_ERRORS.SCOPE_MISMATCH);
      const businessLog = createAuditLog({
        ...common,
        store: new PgAuditStore(
          schema.tables.auditEvents,
          schema.tables.auditChains,
        ),
      });
      expect(
        await messageOf(() =>
          runWithTenantContext(PLATFORM_AUDIT_SCOPE, () =>
            withTenantTransaction(database, () =>
              businessLog.record(PLATFORM_AUDIT_SCOPE, input()),
            ),
          ),
        ),
      ).toBe(AUDIT_ERRORS.SCOPE_MISMATCH);
    });
  });

  describe('the table', () => {
    it('is outside the tenancy rules, as a platform table', () => {
      // One finding for each thing a business table has and this has not.
      const flagged = new Set(
        findTenantSchemaViolations(
          tablesOf({ platformAuditEvents: schema.tables.platformAuditEvents }),
        ).map((violation) => violation.table),
      );
      expect([...flagged]).toEqual([`${schema.name}.platform_audit_events`]);
    });

    it('may be added to by the service, and never changed or emptied', async () => {
      await record();
      const name = `${schema.name}.platform_audit_events`;
      for (const statement of [
        `update ${name} set entity_id = 'forged'`,
        `delete from ${name}`,
        `truncate ${name}`,
      ]) {
        expect(await asService(statement)).toMatch(/permission denied/);
      }
      expect(await verify()).toMatchObject({ ok: true, checked: 1 });
    });

    const forge = (
      sequence: number,
      hash: string,
      actorType = 'system',
      actorId: string | null = null,
    ) =>
      messageOf(() =>
        withSystemTransaction(database, async () => {
          await requireSystemTransaction().execute(sql`
            insert into ${table()}
              (id, sequence, occurred_at, actor_type, actor_id, action,
               entity_type, details, previous_hash, hash)
            values
              ('019400c0-0000-7000-8000-0000000000f1', ${sequence}, now(),
               ${actorType}, ${actorId}, 'create', 'platform.forged',
               '{}'::jsonb, ${GENESIS_HASH}, ${hash})`);
        }),
      );

    it('refuses two events at the same place in the chain', async () => {
      const first = await record();
      expect(await forge(first.sequence, 'a'.repeat(64))).toMatch(
        /platform_audit_events_sequence_uq/,
      );
    });

    it.each([
      [
        'a hash that is not 64 hex characters',
        () => forge(1, 'xyz'),
        /platform_audit_events_hash_format/,
      ],
      [
        'a sequence of zero',
        () => forge(0, 'a'.repeat(64)),
        /platform_audit_events_sequence_positive/,
      ],
      [
        'a user as the actor',
        () => forge(1, 'a'.repeat(64), 'user', userA),
        /platform_audit_events_actor/,
      ],
      [
        'a staff actor without an id',
        () => forge(1, 'a'.repeat(64), 'staff', null),
        /platform_audit_events_actor/,
      ],
      [
        'the system with an id',
        () => forge(1, 'a'.repeat(64), 'system', staffA),
        /platform_audit_events_actor/,
      ],
    ])('refuses %s', async (_name, attempt, constraint) => {
      expect(await attempt()).toMatch(constraint);
    });
  });
});
