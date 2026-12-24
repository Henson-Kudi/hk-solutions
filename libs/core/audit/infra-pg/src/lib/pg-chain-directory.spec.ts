import {
  InMemoryHeadVault,
  chainDirectoryConformance,
  createAuditChainCheck,
  createAuditLog,
  type AuditLog,
} from '@hk/core/audit/application';
import {
  PLATFORM_AUDIT_SCOPE,
  accountAuditScope,
  type AuditScope,
} from '@hk/core/audit/domain';
import {
  createDatabase,
  runWithTenantContext,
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
import { Client } from 'pg';
import {
  accountAuditEventsTable,
  type AccountAuditEventsTable,
} from './account-schema';
import { nodeSha256 } from './node-sha256';
import { PgAccountAuditStore } from './pg-account-audit-store';
import { PgAuditStore } from './pg-audit-store';
import { PgChainDirectory } from './pg-chain-directory';
import { PgChainReader } from './pg-chain-reader';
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
import { auditChainsWriteOnceStatements } from './write-once';

/**
 * Finding and reading the chains for core's worker, on a real PostgreSQL
 * (ADR 0075): HK_TEST_DATABASE_URL, or `pnpm infra:up` locally. CI always
 * has one. Every id is invented.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const scopeA: AuditScope = {
  tenantId: '018f0000-0000-7000-8000-00000000000a',
  businessId: '018f0000-0000-7000-8000-00000000000b',
};
const userA = '018f0000-0000-7000-8000-0000000000a1';

describe('auditChainsWriteOnceStatements', () => {
  it('takes update, delete and truncate away from the service', () => {
    expect(
      auditChainsWriteOnceStatements({
        schema: 'core',
        appRole: 'hk_core_app',
      }),
    ).toEqual([
      'revoke update, delete, truncate on table core.audit_chains from hk_core_app',
    ]);
  });

  it.each([
    ['core; drop table x', 'hk_core_app'],
    ['core', 'hk_core_app; --'],
  ])('refuses %j / %j as identifiers', (schema, appRole) => {
    expect(() => auditChainsWriteOnceStatements({ schema, appRole })).toThrow(
      /lower-case letters, digits and underscores/,
    );
  });
});

describeWithPostgres('the audit chains, for core’s worker', () => {
  let schema: TestSchema<{
    auditEvents: AuditEventsTable;
    auditChains: AuditChainsTable;
    accountAuditEvents: AccountAuditEventsTable;
    platformAuditEvents: PlatformAuditEventsTable;
  }>;
  let database: Database;
  let businessLog: AuditLog;
  let accountLog: AuditLog;
  let platformLog: AuditLog;
  let directory: PgChainDirectory;
  let reader: PgChainReader;

  const inBusiness = <T>(scope: AuditScope, action: () => Promise<T>) =>
    runWithTenantContext(scope, () => withTenantTransaction(database, action));

  const recordFor = (scope: AuditScope, n = 1) =>
    inBusiness(scope, () =>
      businessLog.record(scope, {
        actor: { type: 'system', id: null },
        action: 'update',
        entityType: 'sales.invoice',
        entityId: `inv-${n}`,
      }),
    );

  const recordForAccount = (userId: string) =>
    withSystemTransaction(database, () =>
      accountLog.record(accountAuditScope(userId), {
        actor: { type: 'user', id: userId },
        action: 'login',
        entityType: 'core.user',
        entityId: userId,
      }),
    );

  const staffA = '019400c0-0000-7000-8000-0000000000a1';
  const recordForPlatform = (n = 1) =>
    withSystemTransaction(database, () =>
      platformLog.record(PLATFORM_AUDIT_SCOPE, {
        actor: { type: 'staff', id: staffA },
        action: 'update',
        entityType: 'platform.staff_role',
        entityId: `role-${n}`,
      }),
    );

  const chainRows = async (): Promise<Record<string, unknown>[]> =>
    (
      await schema.admin.query(
        `select tenant_id, business_id from ${schema.name}.audit_chains order by tenant_id, business_id`,
      )
    ).rows;

  /** Runs a statement as the service's role, and says whether it was allowed. */
  const refusal = async (statement: string): Promise<string> => {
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
      prefix: 'auditchains',
      define: (pgSchema) => ({
        auditEvents: auditEventsTable(pgSchema),
        auditChains: auditChainsTable(pgSchema),
        accountAuditEvents: accountAuditEventsTable(pgSchema),
        platformAuditEvents: platformAuditEventsTable(pgSchema),
      }),
    });
    for (const statement of auditChainsWriteOnceStatements({
      schema: schema.name,
      appRole: `${schema.name}_app`,
    })) {
      await schema.admin.query(statement);
    }
    database = createDatabase({ url: schema.appUrl, name: 'chains-spec' });
    const common = {
      sha256: nodeSha256,
      clock: systemClock,
      newId: createUuidV7Generator(),
    };
    businessLog = createAuditLog({
      ...common,
      store: new PgAuditStore(
        schema.tables.auditEvents,
        schema.tables.auditChains,
      ),
    });
    accountLog = createAuditLog({
      ...common,
      store: new PgAccountAuditStore(schema.tables.accountAuditEvents),
    });
    platformLog = createAuditLog({
      ...common,
      store: new PgPlatformAuditStore(schema.tables.platformAuditEvents),
    });
    directory = new PgChainDirectory(schema.tables, database);
    reader = new PgChainReader(schema.tables, database);
  });

  afterAll(async () => {
    await database?.close();
    await schema?.drop();
  });

  beforeEach(async () => {
    await schema.truncate(
      'audit_events',
      'audit_chains',
      'account_audit_events',
      'platform_audit_events',
    );
  });

  describe('PgChainDirectory conformance', () => {
    for (const testCase of chainDirectoryConformance) {
      it(testCase.name, () =>
        testCase.run({
          directory,
          addBusinessChain: async (scope) => {
            await recordFor(scope);
          },
          addAccountChain: async (userId) => {
            await recordForAccount(userId);
          },
        }),
      );
    }
  });

  describe('the list of chains', () => {
    it('gains a business with its first audit event, and only then', async () => {
      await recordFor(scopeA, 1);
      await recordFor(scopeA, 2);
      await recordFor(scopeA, 3);

      expect(await chainRows()).toEqual([
        { tenant_id: scopeA.tenantId, business_id: scopeA.businessId },
      ]);
    });

    it('is written in the event’s transaction, or not at all', async () => {
      await expect(
        inBusiness(scopeA, async () => {
          await businessLog.record(scopeA, {
            actor: { type: 'system', id: null },
            action: 'update',
            entityType: 'sales.invoice',
          });
          throw new Error('something failed');
        }),
      ).rejects.toThrow('something failed');

      expect(await chainRows()).toEqual([]);
    });

    it('may be added to by the service, and never changed or emptied', async () => {
      await recordFor(scopeA);
      const table = `${schema.name}.audit_chains`;

      for (const statement of [
        `update ${table} set created_at = now()`,
        `delete from ${table}`,
        `truncate ${table}`,
      ]) {
        expect(await refusal(statement)).toMatch(/permission denied/);
      }
      expect(await refusal(`select count(*) from ${table}`)).toBe('allowed');
      expect(await chainRows()).toHaveLength(1);
    });
  });

  it('lists an account with many events once', async () => {
    await recordForAccount(userA);
    await recordForAccount(userA);
    await recordForAccount(userA);

    expect(await directory.list(null, 10)).toEqual([accountAuditScope(userA)]);
  });

  describe('the platform trail (ADR 0120)', () => {
    it('is not listed before its first event, then is listed first, once', async () => {
      await recordFor(scopeA);
      await recordForAccount(userA);
      expect(await directory.list(null, 10)).toEqual([
        accountAuditScope(userA),
        scopeA,
      ]);
      await recordForPlatform(1);
      await recordForPlatform(2);
      expect(await directory.list(null, 10)).toEqual([
        PLATFORM_AUDIT_SCOPE,
        accountAuditScope(userA),
        scopeA,
      ]);
    });

    it('pages on to the accounts and the businesses after it', async () => {
      await recordForPlatform();
      await recordForAccount(userA);
      await recordFor(scopeA);
      const first = await directory.list(null, 1);
      expect(first).toEqual([PLATFORM_AUDIT_SCOPE]);
      const second = await directory.list(PLATFORM_AUDIT_SCOPE, 1);
      expect(second).toEqual([accountAuditScope(userA)]);
      expect(await directory.list(accountAuditScope(userA), 1)).toEqual([
        scopeA,
      ]);
      // Two at a time: the platform and the account, no more.
      expect(await directory.list(null, 2)).toEqual([
        PLATFORM_AUDIT_SCOPE,
        accountAuditScope(userA),
      ]);
    });

    it('is read by the reader, a page at a time', async () => {
      for (let n = 1; n <= 3; n += 1) {
        await recordForPlatform(n);
      }
      const page = await reader.read(PLATFORM_AUDIT_SCOPE, {
        afterSequence: 1,
        limit: 1,
      });
      expect(page.map((event) => [event.sequence, event.entityId])).toEqual([
        [2, 'role-2'],
      ]);
    });

    it('is checked by the daily check, which finds an edited event', async () => {
      for (let n = 1; n <= 3; n += 1) {
        await recordForPlatform(n);
      }
      const check = () =>
        createAuditChainCheck({
          directory,
          vault: new InMemoryHeadVault(),
          reader,
          sha256: nodeSha256,
          clock: systemClock,
        }).run();
      expect(await check()).toMatchObject({ chains: 1, problems: [] });
      await schema.admin.query(
        `update ${schema.name}.platform_audit_events set entity_id = 'role-forged' where sequence = 2`,
      );
      expect((await check()).problems).toEqual([
        { scope: PLATFORM_AUDIT_SCOPE, reason: 'hash', brokenAt: 2 },
      ]);
    });
  });

  describe('PgChainReader', () => {
    it('reads a business’s chain inside that business, a page at a time', async () => {
      for (let n = 1; n <= 5; n += 1) {
        await recordFor(scopeA, n);
      }

      const page = await reader.read(scopeA, { afterSequence: 2, limit: 2 });

      expect(page.map((event) => event.sequence)).toEqual([3, 4]);
      expect(
        page.every((event) => event.businessId === scopeA.businessId),
      ).toBe(true);
    });

    it('reads an account’s chain', async () => {
      await recordForAccount(userA);
      await recordForAccount(userA);

      const events = await reader.read(accountAuditScope(userA), {
        afterSequence: 0,
        limit: 10,
      });

      expect(events.map((event) => event.sequence)).toEqual([1, 2]);
    });
  });

  describe('the check, on PostgreSQL', () => {
    it('finds an event a superuser edited in the database', async () => {
      for (let n = 1; n <= 4; n += 1) {
        await recordFor(scopeA, n);
      }
      await recordForAccount(userA);
      const vault = new InMemoryHeadVault();
      const check = createAuditChainCheck({
        directory,
        vault,
        reader,
        sha256: nodeSha256,
        clock: systemClock,
      });
      expect(await check.run()).toMatchObject({
        chains: 2,
        saved: 2,
        problems: [],
        failures: [],
      });

      // The app role cannot change an event; the table's owner can.
      await schema.admin.query(
        `update ${schema.name}.audit_events set entity_id = 'inv-forged' where sequence = 2`,
      );
      await recordFor(scopeA, 5);
      // A full read from the first event finds it whatever the day.
      const full = await createAuditChainCheck({
        directory,
        vault: new InMemoryHeadVault(),
        reader,
        sha256: nodeSha256,
        clock: systemClock,
      }).run();

      expect(full.problems).toEqual([
        { scope: scopeA, reason: 'hash', brokenAt: 2 },
      ]);
      expect(isDomainError(full.failures[0]?.error)).toBe(false);
    });
  });
});
