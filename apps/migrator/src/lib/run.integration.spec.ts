import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemoryLogger, type MemoryLogger } from '@hk/platform/logger';
import {
  createScratchDatabase,
  postgresTestUrl,
  waitFor,
  type ScratchDatabase,
} from '@hk/platform/testing';
import { EXIT_FAILED, EXIT_OK, run } from './run';

/**
 * Whole runs against a real PostgreSQL, from the source. They need
 * HK_TEST_DATABASE_URL.
 *
 * The migrations here are small ones written for the test, in the schema
 * "core" of a scratch database. The run connects by URL, so as the
 * superuser: no role of the bootstrap file has a password there.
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

describeWithPostgres('a run of the migrator on PostgreSQL', () => {
  let scratch: ScratchDatabase;
  let root: string;
  let memory: MemoryLogger;

  const migration = (name: string, sql: string): Promise<void> =>
    writeFile(join(root, 'core', `${name}.sql`), sql);

  const start = (): Promise<number> =>
    run({
      environment: { DATABASE_URL: scratch.url, HK_SERVICES: 'core' },
      args: [],
      migrationsRoot: root,
      createLogger: () => memory.logger,
    });

  /** The run's own connections to the scratch database that are still open. */
  const connections = async (): Promise<number[]> =>
    (
      await scratch.client.query<{ pid: number }>(
        `select pid from pg_stat_activity
          where datname = current_database() and application_name = 'hk-migrator'`,
      )
    ).rows.map((row) => row.pid);

  const history = async (): Promise<string[]> =>
    (
      await scratch.client.query<{ name: string }>(
        'select name from core.__migrations order by name',
      )
    ).rows.map((row) => row.name);

  beforeAll(async () => {
    scratch = await createScratchDatabase({
      adminUrl: adminUrl as string,
      prefix: 'migrator_run',
      setup: BOOTSTRAP,
    });
    root = await mkdtemp(join(tmpdir(), 'hk-migrator-spec-'));
    await mkdir(join(root, 'core'));
  }, 120_000);

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
    await scratch?.drop();
    // Dropping a database is slow when the server is busy with other suites.
  }, 120_000);

  beforeEach(() => {
    memory = createMemoryLogger();
  });

  it('migrates, ends with 0 and leaves no connection behind', async () => {
    await migration('0001_first', 'create table core.spec_first (id int)');

    const code = await start();

    expect(memory.entries.map((entry) => entry.message)).toEqual([
      'migration applied',
      'service migrated',
      'migrations done',
    ]);
    expect(memory.entries.at(-1)).toMatchObject({
      level: 'info',
      services: ['core'],
    });
    expect(code).toBe(EXIT_OK);
    expect(await history()).toEqual(['0001_first']);
    expect(await connections()).toEqual([]);
    // As the owner of the schema, though the login was another role.
    const owner = await scratch.client.query<{ owner: string }>(
      "select tableowner as owner from pg_tables where schemaname = 'core' and tablename = 'spec_first'",
    );
    expect(owner.rows).toEqual([{ owner: 'hk_core_owner' }]);
  }, 60_000);

  it('ends with 1 when a migration fails, says which, and leaves no connection behind', async () => {
    await migration('0002_broken', 'select 1 / 0');

    const code = await start();

    expect(code).toBe(EXIT_FAILED);
    expect(memory.entries).toEqual([
      expect.objectContaining({
        level: 'error',
        message: 'migrations failed',
        err: expect.objectContaining({
          code: 'MIGRATION_FAILED',
          details: { migration: '0002_broken' },
        }),
      }),
    ]);
    expect(memory.text()).not.toContain(new URL(scratch.url).password);
    expect(await history()).toEqual(['0001_first']);
    expect(await connections()).toEqual([]);
  }, 60_000);

  it('ends with 1, and does not crash, when the database goes away in the middle', async () => {
    // Slow enough to be caught in the act.
    await migration('0002_broken', 'select pg_sleep(20)');
    const running = start();
    await waitFor(async () => (await connections()).length === 1, 20_000);

    await scratch.client.query('select pg_terminate_backend($1)', [
      (await connections())[0],
    ]);

    expect(await running).toBe(EXIT_FAILED);
    expect(memory.entries).toEqual([
      expect.objectContaining({ level: 'error', message: 'migrations failed' }),
    ]);
    expect(await history()).toEqual(['0001_first']);
    expect(await connections()).toEqual([]);
  }, 60_000);
});
