import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { coreTables } from '@hk/core/schema';
import {
  createDatabase,
  loadMigrations,
  runMigrations,
  withSystemTransaction,
} from '@hk/platform/db';
import { createMemoryLogger } from '@hk/platform/logger';
import { createOutbox, type OutboxEvent } from '@hk/platform/outbox';
import { createWorker, type JobContext } from '@hk/platform/queue';
import { closeRedis, createRedis } from '@hk/platform/redis';
import {
  createScratchDatabase,
  packagesMissingFrom,
  postgresTestUrl,
  readBuiltApp,
  redisTestUrl,
  waitFor,
  type ScratchDatabase,
} from '@hk/platform/testing';
import { pgSchema } from 'drizzle-orm/pg-core';

/**
 * Core's worker as it is shipped: the built app, run as a process (ADR 0063,
 * ADR 0072). This is where what only the build can get wrong shows: that
 * the queue library and the database driver load from the image's own
 * packages, and that core's migrations are beside it.
 *
 * The runs against PostgreSQL and Redis need HK_TEST_DATABASE_URL and
 * HK_TEST_REDIS_URL. They connect as the superuser, because no role of the
 * bootstrap file has a password there. The `test` target builds the app
 * first.
 */
const BUILT = join(__dirname, '../../../dist/apps/core-worker');
const CORE_MIGRATIONS = join(
  __dirname,
  '../../../libs/core/schema/src/migrations',
);
const adminUrl = postgresTestUrl();
const redisUrl = redisTestUrl();
const describeWithBoth = adminUrl && redisUrl ? describe : describe.skip;

describe('test setup', () => {
  it('has a PostgreSQL and a Redis to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
      expect(redisUrl).toBeDefined();
    }
  });

  it('has a built app to test', () => {
    // Run it through nx (nx test core-worker), which builds first.
    expect(existsSync(join(BUILT, 'main.js'))).toBe(true);
  });
});

interface Running {
  child: ChildProcess;
  /** Each line the app wrote to stdout so far, parsed. */
  lines: () => Record<string, unknown>[];
  /** Everything it wrote, to either stream, as text. */
  output: () => string;
  /** Resolves with the exit code when the process has ended. */
  ended: Promise<number | null>;
}

const startBuiltApp = (environment: Record<string, string>): Running => {
  const child = spawn(process.execPath, [join(BUILT, 'main.js')], {
    // Nothing of the test's own environment.
    env: { PATH: process.env['PATH'] ?? '', ...environment },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout?.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
  child.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
  const ended = new Promise<number | null>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => resolve(code));
  });
  return {
    child,
    lines: () =>
      stdout
        .split('\n')
        .filter((line) => line.trim().startsWith('{'))
        .flatMap((line) => {
          try {
            return [JSON.parse(line) as Record<string, unknown>];
          } catch {
            // A line still being written.
            return [];
          }
        }),
    output: () => stdout + stderr,
    ended,
  };
};

/** A port nothing listens on. */
const freePort = (): Promise<string> =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(String(port)));
    });
  });

const said = (running: Running, message: string): boolean =>
  running.lines().some((line) => line['message'] === message);

describe('the built worker', () => {
  it('carries every migration of core, unchanged, to compare the schema with', () => {
    const sqlFiles = (folder: string): string[] =>
      readdirSync(folder)
        .filter((name) => name.endsWith('.sql'))
        .sort();
    const built = join(BUILT, 'migrations/core');

    expect(sqlFiles(built)).toEqual(sqlFiles(CORE_MIGRATIONS));
    for (const name of sqlFiles(built)) {
      expect(readFileSync(join(built, name))).toEqual(
        readFileSync(join(CORE_MIGRATIONS, name)),
      );
    }
  });

  it('lists every package it loads, at one exact version, with a lockfile', () => {
    const built = readBuiltApp(BUILT);

    expect(built.packagesLoaded).toEqual(
      expect.arrayContaining([
        '@nestjs/core',
        'bullmq',
        'ioredis',
        'pg',
        'pino',
        'reflect-metadata',
      ]),
    );
    expect(packagesMissingFrom(built)).toEqual([]);
    for (const version of Object.values(built.packagesListed)) {
      expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    }
    expect(built.hasLockfile).toBe(true);
  });

  it('has none of the code of a product in it', () => {
    const inside = readBuiltApp(BUILT).sourceFiles.filter((path) =>
      /^libs\/products\//.test(path),
    );

    expect(inside).toEqual([]);
  });

  it('ends with 1, and one line naming what is missing, when it is not configured', async () => {
    const running = startBuiltApp({});

    expect(await running.ended).toBe(1);
    expect(running.lines()).toEqual([
      expect.objectContaining({
        level: 'error',
        service: 'core-worker',
        message: 'configuration is invalid',
        issues: [
          expect.objectContaining({ key: 'DATABASE_URL' }),
          expect.objectContaining({ key: 'REDIS_URL' }),
          expect.objectContaining({ key: 'S3_BUCKET' }),
          expect.objectContaining({ key: 'S3_REGION' }),
          expect.objectContaining({ key: 'AUDIT_HEADS_BUCKET' }),
          expect.objectContaining({ key: 'BILLING_PRICE_MOVE_NOTICE_DAYS' }),
          expect.objectContaining({ key: 'BILLING_RENEWAL_LEAD_DAYS' }),
          expect.objectContaining({ key: 'BILLING_CHARGE_VALID_DAYS' }),
          expect.objectContaining({ key: 'BILLING_EXPIRY_MARGIN_HOURS' }),
        ],
      }),
    ]);
  }, 30_000);
});

describeWithBoth('the built worker on PostgreSQL and Redis', () => {
  const BOOTSTRAP = readFileSync(
    join(__dirname, '../../../deploy/sql/bootstrap.sql'),
    'utf8',
  );
  let scratch: ScratchDatabase;
  let running: Running | undefined;
  let environment: Record<string, string>;

  const listening = async (server: Running): Promise<string> => {
    const port = (): unknown =>
      server.lines().find((line) => line['message'] === 'listening')?.['port'];
    await waitFor(() => port() !== undefined, 30_000);
    return `http://127.0.0.1:${String(port())}`;
  };

  beforeAll(async () => {
    scratch = await createScratchDatabase({
      adminUrl: adminUrl as string,
      prefix: 'worker_built',
      setup: BOOTSTRAP,
    });
    environment = {
      DATABASE_URL: scratch.url,
      REDIS_URL: redisUrl as string,
      // Nothing is cleared up here, and no audit head saved: the store
      // cannot be reached, which the audit check only warns about.
      S3_BUCKET: 'hk-files',
      S3_REGION: 'us-east-1',
      S3_ENDPOINT: 'http://127.0.0.1:9',
      S3_ACCESS_KEY_ID: 'spec',
      S3_SECRET_ACCESS_KEY: 'spec-only', // gitleaks:allow (made up for the tests)
      AUDIT_HEADS_BUCKET: 'hk-audit-heads',
      BILLING_PRICE_MOVE_NOTICE_DAYS: '30',
      BILLING_RENEWAL_LEAD_DAYS: '7',
      BILLING_CHARGE_VALID_DAYS: '7',
      BILLING_EXPIRY_MARGIN_HOURS: '48',
    };
  }, 120_000);

  afterEach(async () => {
    if (running && running.child.exitCode === null) {
      running.child.kill();
      await running.ended;
    }
    running = undefined;
  });

  afterAll(async () => {
    await scratch?.drop();
    // Dropping a database is slow when the server is busy with other suites.
  }, 120_000);

  it('starts on a schema that has no table yet, says it waits, and is not ready', async () => {
    running = startBuiltApp({ ...environment, PORT: await freePort() });
    const url = await listening(running);
    const current = running;
    await waitFor(
      () => said(current, 'the outbox relay waits for the migrator'),
      30_000,
    );

    const live = await fetch(`${url}/health/live`);
    const ready = await fetch(`${url}/health/ready`);

    expect(live.status).toBe(200);
    expect(ready.status).toBe(503);
    expect(await ready.json()).toMatchObject({
      checks: {
        postgres: { status: 'ok' },
        migrations: { status: 'failed' },
        redis: { status: 'ok' },
      },
    });
    // It made no table itself.
    const tables = await scratch.client.query(
      "select count(*) as n from pg_tables where schemaname = 'core'",
    );
    expect(Number(tables.rows[0].n)).toBe(0);
  }, 60_000);

  it("once the migrator has run: is ready, and hands an event core wrote to its topic's queue", async () => {
    await scratch.client.query('set role hk_core_owner');
    try {
      await runMigrations({
        client: scratch.client,
        schema: 'core',
        migrations: await loadMigrations(CORE_MIGRATIONS),
      });
    } finally {
      await scratch.client.query('reset role');
    }
    const topic = `core.spec-${randomUUID().slice(0, 8)}`;
    const listener = createRedis({
      url: redisUrl as string,
      name: 'spec-listener',
      purpose: 'queue',
    });
    const received: JobContext<OutboxEvent>[] = [];
    const jobs = createWorker<OutboxEvent>({
      name: topic,
      connection: listener,
      logger: createMemoryLogger().logger,
      handler: async (job) => {
        received.push(job);
      },
    });
    const core = createDatabase({ url: scratch.url, name: 'spec-core' });
    try {
      await jobs.ready();
      running = startBuiltApp({ ...environment, PORT: await freePort() });
      const url = await listening(running);
      const current = running;
      await waitFor(() => said(current, 'outbox relay started'), 30_000);

      const ready = await fetch(`${url}/health/ready`);
      expect(ready.status).toBe(200);
      expect(await ready.json()).toMatchObject({
        status: 'ok',
        checks: {
          postgres: { status: 'ok' },
          migrations: { status: 'ok' },
          redis: { status: 'ok' },
        },
      });

      const outbox = createOutbox({
        table: coreTables(pgSchema('core')).outbox,
      });
      const event = await withSystemTransaction(core, (transaction) =>
        outbox.append(transaction, { topic, payload: { invoiceId: 'inv-1' } }),
      );

      await waitFor(() => received.length === 1, 15_000);
      expect(received[0]).toMatchObject({ id: event.id, data: event });

      // Nothing it wrote is an error, and no line holds a password.
      expect(
        running.lines().filter((line) => line['level'] === 'error'),
      ).toEqual([]);
      expect(running.output()).not.toContain(new URL(scratch.url).password);
      expect(new Set(running.lines().map((line) => line['service']))).toEqual(
        new Set(['core-worker']),
      );
    } finally {
      await jobs.close();
      await closeRedis(listener);
      await core.close();
    }
  }, 120_000);

  // On Windows a process cannot be asked to stop: it is ended at once.
  const itWhereSignalsWork = process.platform === 'win32' ? it.skip : it;

  itWhereSignalsWork(
    'stops when asked to, closes its database, and ends with 0',
    async () => {
      running = startBuiltApp({ ...environment, PORT: await freePort() });
      const url = await listening(running);
      const current = running;
      await waitFor(() => said(current, 'outbox relay started'), 30_000);
      await fetch(`${url}/health/ready`);
      const connections = async (): Promise<number> =>
        Number(
          (
            await scratch.client.query(
              "select count(*) as n from pg_stat_activity where datname = current_database() and application_name like '%core-worker%'",
            )
          ).rows[0].n,
        );
      expect(await connections()).toBeGreaterThan(0);

      running.child.kill('SIGTERM');

      expect(await running.ended).toBe(0);
      // PostgreSQL lists a connection for a moment after its client has gone.
      await waitFor(async () => (await connections()) === 0, 5_000);
      expect(await connections()).toBe(0);
    },
    60_000,
  );
});
