import {
  auditStoreConformance,
  createAuditLog,
  type AuditLog,
  type AuditStoreSubject,
  type RecordAuditInput,
} from '@hk/core/audit/application';
import {
  AUDIT_ERRORS,
  GENESIS_HASH,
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
import {
  AUDIT_GLOBAL_TABLES,
  accountAuditEventsTable,
  type AccountAuditEventsTable,
} from './account-schema';
import { nodeSha256 } from './node-sha256';
import { PgAccountAuditStore } from './pg-account-audit-store';
import { PgAuditStore } from './pg-audit-store';
import {
  auditChainsTable,
  auditEventsTable,
  type AuditChainsTable,
  type AuditEventsTable,
} from './schema';
import { accountAuditWriteOnceStatements } from './write-once';

/**
 * These need a real PostgreSQL (HK_TEST_DATABASE_URL; `pnpm infra:up`
 * locally). CI always has one. Every id is invented.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const userA = '018f0000-0000-7000-8000-0000000000a1';
const userB = '018f0000-0000-7000-8000-0000000000a2';
const accountA = accountAuditScope(userA);
const accountB = accountAuditScope(userB);
const business: AuditScope = {
  tenantId: '018f0000-0000-7000-8000-00000000000a',
  businessId: '018f0000-0000-7000-8000-00000000000b',
};

const input = (
  overrides: Partial<RecordAuditInput> = {},
): RecordAuditInput => ({
  actor: { type: 'user', id: userA },
  action: 'login',
  entityType: 'core.session',
  entityId: 'session-1',
  details: { method: 'password' },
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

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describe('accountAuditWriteOnceStatements', () => {
  it('revokes update, delete and truncate from the app role', () => {
    expect(
      accountAuditWriteOnceStatements({
        schema: 'core',
        appRole: 'hk_core_app',
      }),
    ).toEqual([
      'revoke update, delete, truncate on table core.account_audit_events from hk_core_app',
    ]);
  });

  it.each([
    ['core; drop table x', 'hk_core_app'],
    ['core', 'hk_core_app; --'],
    ['Core', 'hk_core_app'],
    ['core', ''],
  ])('refuses %j / %j as identifiers', (schema, appRole) => {
    expect(() => accountAuditWriteOnceStatements({ schema, appRole })).toThrow(
      /lower-case letters, digits and underscores/,
    );
  });
});

describeWithPostgres('PgAccountAuditStore', () => {
  let schema: TestSchema<{
    accountAuditEvents: AccountAuditEventsTable;
    auditEvents: AuditEventsTable;
    auditChains: AuditChainsTable;
  }>;
  let database: Database;
  let store: PgAccountAuditStore;
  let log: AuditLog;

  /** One unit of work outside any business. The scope is not needed to open it. */
  const within = <T>(
    _scope: AuditScope,
    action: () => Promise<T>,
  ): Promise<T> => withSystemTransaction(database, action);

  const record = (scope: AuditScope, overrides?: Partial<RecordAuditInput>) =>
    within(scope, () => log.record(scope, input(overrides)));

  const verify = (scope: AuditScope) => within(scope, () => log.verify(scope));

  const table = () => sql.raw(`${schema.name}.account_audit_events`);

  const asAdmin = async <Row extends Record<string, unknown>>(
    query: string,
  ): Promise<Row[]> => (await schema.admin.query(query)).rows as Row[];

  beforeAll(async () => {
    schema = await createTestSchema({
      adminUrl: adminUrl as string,
      prefix: 'acctaudit',
      define: (pgSchema) => ({
        accountAuditEvents: accountAuditEventsTable(pgSchema),
        auditEvents: auditEventsTable(pgSchema),
        auditChains: auditChainsTable(pgSchema),
      }),
    });
    database = createDatabase({ url: schema.appUrl, name: 'acct-audit-spec' });
    store = new PgAccountAuditStore(schema.tables.accountAuditEvents);
    log = createAuditLog({
      store,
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
    await schema.truncate('account_audit_events', 'audit_events');
  });

  describe('conformance', () => {
    // The same suite the business store passes, with two accounts in the
    // place of two businesses.
    const subject = (): AuditStoreSubject => ({
      store,
      sha256: nodeSha256,
      scopeA: accountA,
      scopeB: accountB,
      within,
    });
    for (const testCase of auditStoreConformance) {
      it(testCase.name, () => testCase.run(subject()));
    }
  });

  describe('the table', () => {
    it('is one of the audit tables outside the tenancy rules, with the list of chains and the platform trail, and they are listed as such', () => {
      expect(AUDIT_GLOBAL_TABLES).toEqual([
        'account_audit_events',
        'audit_chains',
        'platform_audit_events',
      ]);
      const flagged = new Set(
        findTenantSchemaViolations(tablesOf(schema.tables)).map(
          (violation) => violation.table,
        ),
      );
      // The business table is not flagged; only these two are.
      expect([...flagged].sort()).toEqual([
        `${schema.name}.account_audit_events`,
        `${schema.name}.audit_chains`,
      ]);
    });

    it('holds an account id and nothing else about the person', async () => {
      const columns = await asAdmin<{ column_name: string }>(
        `select column_name from information_schema.columns
          where table_schema = '${schema.name}'
            and table_name = 'account_audit_events'
          order by column_name`,
      );
      expect(columns.map((column) => column.column_name)).toEqual([
        'action',
        'actor_id',
        'actor_type',
        'created_at',
        'details',
        'entity_id',
        'entity_type',
        'hash',
        'id',
        'occurred_at',
        'previous_hash',
        'request_id',
        'sequence',
        'user_id',
      ]);
    });

    const forge = (sequence: number, hash: string, actorType = 'system') =>
      messageOf(() =>
        within(accountA, async () => {
          await requireSystemTransaction().execute(sql`
            insert into ${table()}
              (id, user_id, sequence, occurred_at, actor_type, action,
               entity_type, details, previous_hash, hash)
            values
              ('018f0000-0000-7000-8000-0000000000f1', ${userA}, ${sequence},
               now(), ${actorType}, 'login', 'core.forged', '{}'::jsonb,
               ${GENESIS_HASH}, ${hash})`);
        }),
      );

    it('refuses two events at the same place in an account’s chain', async () => {
      const first = await record(accountA);
      expect(await forge(first.sequence, 'a'.repeat(64))).toMatch(
        /account_audit_events_user_sequence_uq/,
      );
    });

    it.each([
      [
        'a hash that is not 64 hex characters',
        () => forge(1, 'xyz'),
        /account_audit_events_hash_format/,
      ],
      [
        'a sequence of zero',
        () => forge(0, 'a'.repeat(64)),
        /account_audit_events_sequence_positive/,
      ],
      [
        'an unknown kind of actor',
        () => forge(1, 'a'.repeat(64), 'robot'),
        /account_audit_events_actor_type/,
      ],
    ])('refuses %s', async (_name, attempt, constraint) => {
      expect(await attempt()).toMatch(constraint);
    });
  });

  describe('recording', () => {
    it('records and verifies with real SHA-256', async () => {
      const first = await record(accountA);
      const second = await record(accountA, { action: 'logout' });
      expect(first).toMatchObject({
        ...accountA,
        sequence: 1,
        previousHash: GENESIS_HASH,
      });
      expect(second.previousHash).toBe(first.hash);
      expect(await verify(accountA)).toEqual({
        ok: true,
        checked: 2,
        head: { sequence: 2, hash: second.hash },
      });
      expect(
        await asAdmin(
          `select user_id, sequence::int as sequence, action
             from ${schema.name}.account_audit_events order by sequence`,
        ),
      ).toEqual([
        { user_id: userA, sequence: 1, action: 'login' },
        { user_id: userA, sequence: 2, action: 'logout' },
      ]);
    });

    it('is undone when the transaction it is part of rolls back', async () => {
      await record(accountA);
      await expect(
        within(accountA, async () => {
          await log.record(accountA, input({ entityId: 'session-lost' }));
          throw new Error('the sign-in failed');
        }),
      ).rejects.toThrow('the sign-in failed');
      const events = await within(accountA, () => log.list(accountA));
      expect(events.map((event) => event.entityId)).toEqual(['session-1']);
      expect((await record(accountA)).sequence).toBe(2);
    });

    it('keeps one chain per account when many transactions record at once', async () => {
      await Promise.all([
        ...Array.from({ length: 20 }, (_, n) =>
          record(accountA, { entityId: `session-${n}` }),
        ),
        ...Array.from({ length: 20 }, (_, n) =>
          record(accountB, {
            entityId: `session-${n}`,
            actor: { type: 'user', id: userB },
          }),
        ),
      ]);
      expect(await verify(accountA)).toMatchObject({ ok: true, checked: 20 });
      expect(await verify(accountB)).toMatchObject({ ok: true, checked: 20 });
    });

    it('shows a change made behind its back', async () => {
      await record(accountA);
      await record(accountA);
      await schema.admin.query(
        `update ${schema.name}.account_audit_events
            set action = 'logout' where sequence = 1`,
      );
      expect(await verify(accountA)).toMatchObject({
        ok: false,
        reason: 'hash',
        brokenAt: 1,
      });
    });
  });

  describe('keeping accounts and businesses apart', () => {
    it('refuses a business’s scope', async () => {
      const actions: (() => Promise<unknown>)[] = [
        () => store.head(business),
        () => store.read(business, { afterSequence: 0, limit: 10 }),
        () => log.record(business, input()),
        () => log.verify(business),
      ];
      for (const action of actions) {
        expect(await messageOf(() => within(business, action))).toBe(
          AUDIT_ERRORS.SCOPE_MISMATCH,
        );
      }
      expect(
        await asAdmin(`select 1 from ${schema.name}.account_audit_events`),
      ).toEqual([]);
    });

    it('is refused by the business store, even running as a tenant with the reserved id', async () => {
      const businessStore = new PgAuditStore(
        schema.tables.auditEvents,
        schema.tables.auditChains,
      );
      const message = await messageOf(() =>
        runWithTenantContext(accountA, () =>
          withTenantTransaction(database, () => businessStore.head(accountA)),
        ),
      );
      expect(message).toBe(AUDIT_ERRORS.SCOPE_MISMATCH);
    });

    it('cannot be used inside a business’s transaction, or with none', async () => {
      expect(await messageOf(() => store.head(accountA))).not.toBe(
        'nothing was thrown',
      );
      expect(
        await messageOf(() =>
          runWithTenantContext(business, () =>
            withTenantTransaction(database, () => store.head(accountA)),
          ),
        ),
      ).not.toBe('nothing was thrown');
    });

    it('lists one account’s events and never another’s', async () => {
      await record(accountA);
      await record(accountB, { actor: { type: 'user', id: userB } });
      const mine = await within(accountA, () => log.list(accountA));
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatchObject(accountA);
    });
  });

  describe('write-once', () => {
    // These change the app role's rights, so they run last and restore them.
    const appRole = () => `${schema.name}_app`;

    beforeAll(async () => {
      for (const statement of accountAuditWriteOnceStatements({
        schema: schema.name,
        appRole: appRole(),
      })) {
        await schema.admin.query(statement);
      }
    });

    afterAll(async () => {
      await schema.admin.query(
        `grant update, delete, truncate on table ${schema.name}.account_audit_events to ${appRole()}`,
      );
    });

    it('still lets the application record and read', async () => {
      await record(accountA);
      await record(accountA);
      expect(await verify(accountA)).toMatchObject({ ok: true, checked: 2 });
    });

    it.each([
      ['update', (name: string) => `update ${name} set action = 'logout'`],
      ['delete', (name: string) => `delete from ${name}`],
      ['truncate', (name: string) => `truncate ${name}`],
    ])('refuses the application an %s', async (_verb, statement) => {
      await record(accountA);
      const message = await messageOf(() =>
        within(accountA, async () => {
          await requireSystemTransaction().execute(
            sql.raw(statement(`${schema.name}.account_audit_events`)),
          );
        }),
      );
      expect(message).toMatch(
        /permission denied for table account_audit_events/,
      );
      expect(await verify(accountA)).toMatchObject({ ok: true, checked: 1 });
    });
  });
});
