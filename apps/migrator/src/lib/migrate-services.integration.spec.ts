import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MIGRATION_ERRORS, MIGRATIONS_TABLE } from '@hk/platform/db';
import { createMemoryLogger, type MemoryLogger } from '@hk/platform/logger';
import {
  createScratchDatabase,
  postgresTestUrl,
  type ScratchDatabase,
} from '@hk/platform/testing';
import type { Client } from 'pg';
import { migrateServices } from './migrate-services';
import { serviceAt, type MigratedService } from './services';

/**
 * These tests need a real PostgreSQL and a superuser URL. They run when
 * HK_TEST_DATABASE_URL is set.
 *
 * The database is a scratch one with the roles of deploy/sql/bootstrap.sql.
 * No role has a password there, so the tests do not log in as the migrator:
 * the superuser's session becomes it (set session authorization), which
 * gives the session exactly that role's rights and no more.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

const BOOTSTRAP = readFileSync(
  join(__dirname, '../../../../deploy/sql/bootstrap.sql'),
  'utf8',
);
// By its path, not through @hk/core/schema: see services.spec.ts.
const CORE_MIGRATIONS = join(
  __dirname,
  '../../../../libs/core/schema/src/migrations',
);
const MIGRATOR_ROLE = 'hk_migrator';
const DENIED = '42501';

describeWithPostgres('migrating services on PostgreSQL', () => {
  let scratch: ScratchDatabase;
  let client: Client;
  let memory: MemoryLogger;
  const core = serviceAt('core', CORE_MIGRATIONS);

  const loggedInAs = async (role: string): Promise<void> => {
    await client.query('reset session authorization');
    await client.query(`set session authorization ${role}`);
  };

  const whoAmI = async (): Promise<{ current: string; session: string }> =>
    (
      await client.query<{ current: string; session: string }>(
        'select current_user as current, session_user as session',
      )
    ).rows[0] as { current: string; session: string };

  const applied = async (): Promise<string[]> => {
    const table = await client.query<{ found: string | null }>(
      'select to_regclass($1) as found',
      [`core.${MIGRATIONS_TABLE}`],
    );
    if (table.rows[0]?.found == null) return [];
    return (
      await client.query<{ name: string }>(
        `select name from core.${MIGRATIONS_TABLE} order by name`,
      )
    ).rows.map((row) => row.name);
  };

  beforeAll(async () => {
    scratch = await createScratchDatabase({
      adminUrl: adminUrl as string,
      prefix: 'migrator',
      setup: BOOTSTRAP,
    });
    client = scratch.client;
  }, 120_000);

  afterAll(async () => {
    await scratch?.drop();
    // Dropping a database is slow when the server is busy with other suites.
  }, 120_000);

  beforeEach(() => {
    memory = createMemoryLogger();
  });

  afterEach(async () => {
    await client.query('rollback').catch(() => undefined);
    await client.query('reset session authorization');
  });

  it('refuses a login that is not let into the owner, and creates nothing', async () => {
    // A service's own role must not be able to migrate.
    await loggedInAs('hk_core_app');

    await expect(
      migrateServices({ client, services: [core], logger: memory.logger }),
    ).rejects.toMatchObject({ code: DENIED });

    await client.query('reset session authorization');
    expect(await applied()).toEqual([]);
  });

  it('migrates a service as the owner of its schema, then is the migrator again', async () => {
    await loggedInAs(MIGRATOR_ROLE);

    const reports = await migrateServices({
      client,
      services: [core],
      logger: memory.logger,
    });

    expect(reports).toHaveLength(1);
    expect(reports[0]?.service).toBe('core');
    expect(reports[0]?.applied[0]).toBe('0001_initial');
    expect(reports[0]?.ahead).toEqual([]);
    expect(await applied()).toEqual(reports[0]?.applied);
    expect(await whoAmI()).toEqual({
      current: MIGRATOR_ROLE,
      session: MIGRATOR_ROLE,
    });

    // Had the migrations run as the migrator itself, it would own the
    // tables, and a service's role would have been granted nothing on them.
    const owners = await client.query<{ owner: string; tables: string }>(
      `select tableowner as owner, count(*) as tables
         from pg_tables where schemaname = 'core' group by tableowner`,
    );
    expect(owners.rows).toHaveLength(1);
    expect(owners.rows[0]?.owner).toBe(core.ownerRole);
    expect(Number(owners.rows[0]?.tables)).toBeGreaterThan(60);

    expect(memory.entries.map((entry) => entry.message)).toEqual([
      ...(reports[0]?.applied ?? []).map(() => 'migration applied'),
      'service migrated',
    ]);
    expect(memory.entries.at(-1)).toMatchObject({
      // The name of the app that writes the line, which a field of the line
      // must not replace.
      service: 'test',
      schema: 'core',
      known: reports[0]?.applied.length,
      applied: reports[0]?.applied.length,
      ahead: 0,
    });
  }, 120_000);

  it('applies nothing the second time', async () => {
    await loggedInAs(MIGRATOR_ROLE);
    const before = await applied();
    expect(before.length).toBeGreaterThan(0);

    const reports = await migrateServices({
      client,
      services: [core],
      logger: memory.logger,
    });

    expect(reports).toEqual([{ service: 'core', applied: [], ahead: [] }]);
    expect(await applied()).toEqual(before);
    expect(memory.entries).toEqual([
      expect.objectContaining({
        message: 'service migrated',
        known: before.length,
        applied: 0,
      }),
    ]);
  });

  it('stops at the first service that fails, and is the migrator again', async () => {
    await loggedInAs(MIGRATOR_ROLE);
    const before = await applied();
    const broken: MigratedService = {
      ...core,
      load: async () => [
        ...(await core.load()),
        { name: '9998_fine', sql: 'create table core.spec_fine (id int)' },
        { name: '9999_broken', sql: 'select 1 / 0' },
      ],
    };
    const loadNext = jest.fn(async () => []);
    const next: MigratedService = { ...core, name: 'next', load: loadNext };

    await expect(
      migrateServices({
        client,
        services: [broken, next],
        logger: memory.logger,
      }),
    ).rejects.toMatchObject({
      code: MIGRATION_ERRORS.FAILED,
      details: { migration: '9999_broken' },
    });

    expect(loadNext).not.toHaveBeenCalled();
    expect(await whoAmI()).toEqual({
      current: MIGRATOR_ROLE,
      session: MIGRATOR_ROLE,
    });
    // What was applied before the failure stays (ADR 0061).
    expect(await applied()).toEqual([...before, '9998_fine']);
    expect(
      memory.entries.some((entry) => entry.message === 'service migrated'),
    ).toBe(false);
  });

  it('takes the services in the order given', async () => {
    await loggedInAs(MIGRATOR_ROLE);
    const order: string[] = [];
    const named = (name: string): MigratedService => ({
      ...core,
      name,
      load: async () => {
        order.push(name);
        return [];
      },
    });

    const reports = await migrateServices({
      client,
      services: [named('first'), named('second'), named('third')],
      logger: memory.logger,
    });

    expect(order).toEqual(['first', 'second', 'third']);
    expect(reports.map((report) => report.service)).toEqual(order);
  });
});
