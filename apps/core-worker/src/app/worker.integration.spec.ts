import { randomUUID } from 'node:crypto';
import { createServer, type AddressInfo } from 'node:net';
import {
  InMemoryFileStorage,
  createFileService,
  streamOf,
} from '@hk/core/files/application';
import { objectKeyFor } from '@hk/core/files/domain';
import {
  PgFileCleanups,
  PgFileRecords,
  createPgUnitOfWork,
} from '@hk/core/files/infra-pg';
import {
  S3FileStorage,
  createNodeSha256,
  createS3Client,
  ensureBucket,
} from '@hk/core/files/infra-s3';
import { CreateBucketCommand, type S3Client } from '@aws-sdk/client-s3';
import { createAuditLog } from '@hk/core/audit/application';
import { accountAuditScope } from '@hk/core/audit/domain';
import {
  PgAccountAuditStore,
  PgAuditStore,
  nodeSha256,
} from '@hk/core/audit/infra-pg';
import { S3HeadVault } from '@hk/core/audit/infra-s3';
import { PgRenewalNotes } from '@hk/core/billing/infra-pg';
import {
  createDatabase,
  runWithTenantContext,
  withSystemTransaction,
  withTenantTransaction,
} from '@hk/platform/db';
import { systemClock } from '@hk/platform/universal';
import { createMemoryLogger } from '@hk/platform/logger';
import {
  findImplicitInjections,
  HealthController,
  MetricsController,
} from '@hk/platform/nest';
import type { OutboxEvent } from '@hk/platform/outbox';
import { createWorker, type JobContext } from '@hk/platform/queue';
import { closeRedis, createRedis, type RedisClient } from '@hk/platform/redis';
import {
  acquireObjectStore,
  objectStoreAvailable,
  postgresTestUrl,
  redisTestUrl,
  waitFor,
  type StartedObjectStore,
} from '@hk/platform/testing';
import { ModulesContainer } from '@nestjs/core';
import request from 'supertest';
import { startSilentRedis } from '../testing/silent-redis';
import {
  migration,
  startTestWorker,
  type TestWorker,
} from '../testing/test-worker';
import { PUBLISH_TOO_SLOW } from '../outbox/guarded-publish';
import { WORKER_CONTROLLERS } from './app.module';
import { cleanupJobs } from './worker-parts';

/**
 * Core's worker, as it is served, on a real PostgreSQL and a real Redis
 * (ADR 0072). Needs HK_TEST_DATABASE_URL and HK_TEST_REDIS_URL.
 */
const adminUrl = postgresTestUrl();
const redisUrl = redisTestUrl();
const describeWithBoth = adminUrl && redisUrl ? describe : describe.skip;
const describeWithStore = objectStoreAvailable() ? describe : describe.skip;

describe('test setup', () => {
  it('has a PostgreSQL and a Redis to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
      expect(redisUrl).toBeDefined();
    }
  });
});

/** A topic no other test, and no earlier run, has used. */
const aTopic = (): string => `core.spec-${randomUUID().slice(0, 8)}`;

/** A port nothing listens on. */
const nobodyAt = async (): Promise<string> => {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return `redis://127.0.0.1:${port}`;
};

jest.setTimeout(60_000);

describeWithBoth("core's worker", () => {
  let worker: TestWorker | undefined;
  let listener: RedisClient;

  beforeAll(() => {
    listener = createRedis({
      url: redisUrl as string,
      name: 'spec-listener',
      purpose: 'queue',
    });
  });

  afterEach(async () => {
    await worker?.stop();
    worker = undefined;
  });

  afterAll(async () => {
    await closeRedis(listener);
  });

  /** Collects what reaches the queue of a topic. */
  const listen = async (topic: string) => {
    const received: JobContext<OutboxEvent>[] = [];
    const jobs = createWorker<OutboxEvent>({
      name: topic,
      connection: listener,
      logger: createMemoryLogger().logger,
      handler: async (job) => {
        received.push(job);
      },
    });
    await jobs.ready();
    return { received, close: () => jobs.close() };
  };

  const rowOf = async (event: OutboxEvent) => {
    const rows = await (worker as TestWorker).schema.admin.query(
      `select published_at, attempts from ${(worker as TestWorker).schema.name}.outbox where id = $1`,
      [event.id],
    );
    return rows.rows[0] as { published_at: Date | null; attempts: number };
  };

  /**
   * The worker's transactions that have been open for more than `olderThanMs`
   * while idle: one the relay left open, or one waiting on Redis. Every
   * transaction is idle for a moment between its statements, so a count of
   * all of them at one instant fails at random; their age does not.
   */
  const heldTransactions = async (olderThanMs: number): Promise<number> => {
    const current = worker as TestWorker;
    const rows = await current.schema.admin.query(
      `select count(*) as n from pg_stat_activity
       where usename = $1 and state like 'idle in transaction%'
         and now() - xact_start > make_interval(secs => $2::float / 1000)`,
      [`${current.schema.name}_app`, olderThanMs],
    );
    return Number(rows.rows[0].n);
  };

  const messages = (): string[] =>
    (worker as TestWorker).memory.entries.map((entry) => entry.message);

  describe('the outbox', () => {
    it('hands an event core wrote to the queue named after its topic, once, and marks it published', async () => {
      worker = await startTestWorker(adminUrl as string, {
        redisUrl: redisUrl as string,
      });
      const topic = aTopic();
      const queue = await listen(topic);
      try {
        const event = await worker.write(topic, { invoiceId: 'inv-1' });

        await waitFor(() => queue.received.length === 1, 10_000);
        expect(queue.received[0]).toMatchObject({
          id: event.id,
          name: topic,
          data: event,
        });
        await waitFor(
          async () => (await rowOf(event)).published_at !== null,
          10_000,
        );
        expect((await rowOf(event)).attempts).toBe(1);
        // Long enough for several more passes.
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        expect(queue.received).toHaveLength(1);
        expect(messages()).toContain('outbox relay started');
      } finally {
        await queue.close();
      }
    });

    it('lets no event out while the schema is older than the code, and does once the migrator has run', async () => {
      worker = await startTestWorker(adminUrl as string, {
        redisUrl: redisUrl as string,
        built: (schema) => [
          migration(schema, '0001_first'),
          migration(schema, '0002_second'),
        ],
        applied: (schema) => [migration(schema, '0001_first')],
      });
      const topic = aTopic();
      const queue = await listen(topic);
      try {
        const event = await worker.write(topic);
        // Long enough for several questions to the schema.
        await new Promise((resolve) => setTimeout(resolve, 1_000));

        expect(queue.received).toEqual([]);
        expect((await rowOf(event)).attempts).toBe(0);
        expect(messages().filter((line) => line.includes('outbox'))).toEqual([
          'the outbox relay waits for the migrator',
        ]);
        const ready = await request(worker.app.getHttpServer()).get(
          '/health/ready',
        );
        expect(ready.status).toBe(503);
        expect(ready.body).toMatchObject({
          checks: { migrations: { status: 'failed' } },
        });

        await worker.migrate([
          migration(worker.schema.name, '0001_first'),
          migration(worker.schema.name, '0002_second'),
        ]);

        await waitFor(() => queue.received.length === 1, 10_000);
        expect(queue.received[0]?.id).toBe(event.id);
      } finally {
        await queue.close();
      }
    });

    it('keeps the event while Redis is away, holds no transaction open, says so, and stops at once', async () => {
      worker = await startTestWorker(adminUrl as string, {
        redisUrl: await nobodyAt(),
      });
      const event = await worker.write(aTopic());

      await waitFor(async () => (await rowOf(event)).attempts >= 1, 10_000);
      const row = await rowOf(event);
      expect(row.published_at).toBeNull();
      expect(
        worker.memory.entries.find(
          (entry) => entry.message === 'outbox publish failed',
        ),
      ).toMatchObject({ level: 'warn', eventId: event.id });

      // The relay refuses at once, between passes, and never waits for Redis
      // inside one: a pass that waited would hold its transaction for the
      // test worker's 2 seconds. Watched for 3 seconds, over two passes.
      const held: number[] = [];
      for (let sample = 0; sample < 30; sample += 1) {
        held.push(await heldTransactions(500));
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(Math.max(...held)).toBe(0);

      const ready = await request(worker.app.getHttpServer()).get(
        '/health/ready',
      );
      expect(ready.status).toBe(503);
      expect(ready.body).toMatchObject({
        checks: {
          postgres: { status: 'ok' },
          migrations: { status: 'ok' },
          redis: { status: expect.stringMatching(/failed|timeout/) },
        },
      });
      // The worker itself is fine: nothing to restart it for.
      expect(
        (await request(worker.app.getHttpServer()).get('/health/live')).status,
      ).toBe(200);

      const started = Date.now();
      await worker.close();
      expect(Date.now() - started).toBeLessThan(5_000);
    });

    it('gives up on a hand-over that takes too long, keeps the event, and holds no transaction open after', async () => {
      // Connected, then answers nothing: a hand-over would wait forever.
      const silent = await startSilentRedis();
      try {
        worker = await startTestWorker(adminUrl as string, {
          redisUrl: silent.url,
          // Short, so the test is quick; the test worker's own is 2 seconds.
          settings: (settings) => ({ ...settings, publishTimeoutMs: 500 }),
        });
        const current = worker;
        const event = await current.write(aTopic());

        await waitFor(
          () =>
            current.memory.entries.some(
              (entry) => entry.message === 'outbox publish failed',
            ),
          5_000,
        );
        const failed = current.memory.entries.find(
          (entry) => entry.message === 'outbox publish failed',
        );
        expect(failed).toMatchObject({ eventId: event.id });
        expect(String((failed?.['err'] as Error | undefined)?.message)).toBe(
          PUBLISH_TOO_SLOW,
        );
        await waitFor(async () => (await rowOf(event)).attempts >= 1, 5_000);
        expect((await rowOf(event)).published_at).toBeNull();
        // A transaction the hand-over left open would still be there 2
        // seconds on, older than any the worker holds on purpose: the
        // relay's pass is open while it publishes, up to the 500 ms above.
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        expect(await heldTransactions(1_500)).toBe(0);

        const started = Date.now();
        await current.close();
        expect(Date.now() - started).toBeLessThan(5_000);
      } finally {
        await silent.stop();
      }
    });
  });

  describe('the cleanup', () => {
    it('sweeps its jobs in this order', async () => {
      worker = await startTestWorker(adminUrl as string, {
        redisUrl: redisUrl as string,
      });
      const database = createDatabase({
        url: worker.schema.appUrl,
        name: 'spec-jobs',
      });
      try {
        expect(
          cleanupJobs(
            database,
            worker.schema.tables,
            new InMemoryFileStorage(),
          ).map((job) => job.name),
        ).toEqual([
          'expired one-time codes',
          'expired passkey challenges',
          'expired step-ups',
          'abandoned authenticator setups',
          'expired pending sign-ins',
          'old recoveries',
          'old identifier changes',
          'replaced token pairs',
          'signed-out sessions',
          'unused sessions',
          'expired idempotency keys',
          'published outbox events',
          'inbox rows past their retention',
          'orphaned files',
        ]);
      } finally {
        await database.close();
      }
    });

    describeWithStore('with the object store', () => {
      let store: StartedObjectStore;
      const bucket = `spec-${randomUUID().slice(0, 8)}`;

      beforeAll(async () => {
        store = (await acquireObjectStore()) as StartedObjectStore;
        const client = createS3Client(store);
        await ensureBucket(client, bucket);
        client.destroy();
      });

      afterAll(async () => {
        await store?.stop();
      });

      it('removes the record and the bytes of an upload that never ended, and leaves a stored file alone', async () => {
        const objectStore = {
          bucket,
          region: store.region,
          endpoint: store.endpoint,
          accessKeyId: store.accessKeyId,
          secretAccessKey: store.secretAccessKey,
        };
        worker = await startTestWorker(adminUrl as string, {
          redisUrl: redisUrl as string,
          objectStore,
          settings: (settings) => ({ ...settings, cleanupIntervalMs: 200 }),
        });
        const current = worker;
        const scope = { tenantId: randomUUID(), businessId: randomUUID() };
        const database = createDatabase({
          url: current.schema.appUrl,
          name: 'spec-files',
        });
        const client = createS3Client(store);
        try {
          const storage = new S3FileStorage({ client, bucket });
          const records = new PgFileRecords(current.schema.tables.files);
          const cleanups = new PgFileCleanups(
            current.schema.tables.fileCleanups,
            database,
          );
          const unitOfWork = createPgUnitOfWork(database);
          const files = createFileService({
            storage,
            records,
            cleanups,
            unitOfWork,
            createHasher: createNodeSha256,
            clock: systemClock,
            newId: () => randomUUID(),
          });
          const pdf = new Uint8Array(500).fill(0x20);
          pdf.set(Array.from('%PDF-1.7\n', (char) => char.charCodeAt(0)));
          const kept = await files.upload(scope, {
            purpose: 'attachment',
            name: 'invoice.pdf',
            declaredType: 'application/pdf',
            body: streamOf(pdf),
          });
          // An upload that never ended: its record, its note, its bytes,
          // and a day gone by.
          const abandoned = randomUUID();
          // The bytes first: once the note is due, the worker may take it at
          // any moment, and bytes written after that would never be removed.
          await storage.put(objectKeyFor(scope, abandoned), streamOf(pdf), {
            contentType: 'application/pdf',
          });
          await unitOfWork.run(scope, async () => {
            await records.create(scope, {
              id: abandoned,
              purpose: 'attachment',
              name: 'scan.pdf',
              contentType: 'application/pdf',
              objectKey: objectKeyFor(scope, abandoned),
              createdAt: new Date().toISOString(),
              createdBy: null,
            });
            await cleanups.schedule(scope, {
              fileId: abandoned,
              reason: 'upload',
              dueAt: new Date(Date.now() - 1000).toISOString(),
            });
          });

          await waitFor(
            async () => !(await storage.exists(objectKeyFor(scope, abandoned))),
            10_000,
          );

          expect(await storage.exists(kept.objectKey)).toBe(true);
          const rows = await current.schema.admin.query(
            `select id, status from ${current.schema.name}.files`,
          );
          expect(rows.rows).toEqual([{ id: kept.id, status: 'stored' }]);
          await waitFor(
            async () =>
              (
                await current.schema.admin.query(
                  `select 1 from ${current.schema.name}.file_cleanups`,
                )
              ).rows.length === 0,
            5_000,
          );
          expect(
            current.memory.entries.filter(
              (entry) => entry.message === 'cleanup deleted rows',
            ),
          ).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ job: 'orphaned files', deleted: 1 }),
            ]),
          );
        } finally {
          client.destroy();
          await database.close();
        }
      });
    });

    it('deletes, every interval, the codes and idempotency keys that can no longer be used, keeps the rest, and says so', async () => {
      worker = await startTestWorker(adminUrl as string, {
        redisUrl: redisUrl as string,
        settings: (settings) => ({ ...settings, cleanupIntervalMs: 200 }),
      });
      const current = worker;
      const at = (name: string): string => `${current.schema.name}.${name}`;
      const day = 24 * 60 * 60 * 1000;
      const ago = (ms: number): Date => new Date(Date.now() - ms);
      // Written after the first pass: the next one must find them.
      await waitFor(() => messages().includes('outbox relay started'), 10_000);
      const code = async (expiresAt: Date): Promise<string> => {
        const id = randomUUID();
        await current.schema.admin.query(
          `insert into ${at('otp_challenges')}
             (id, user_id, identifier_kind, identifier_value, purpose, channel,
              code_hash, created_at, expires_at)
           values ($1, $2, 'email', 'ada@example.com', 'login', 'email', 'hash', $3, $3)`,
          [id, randomUUID(), expiresAt],
        );
        return id;
      };
      const key = async (expiresAt: Date): Promise<string> => {
        const id = randomUUID();
        await current.schema.admin.query(
          `insert into ${at('idempotency_keys')}
             (id, scope, key, operation, request_hash, status, created_at, expires_at)
           values ($1, 'spec', $2, 'spec.op', 'hash', 'COMPLETED', $3, $3)`,
          [id, `key-${id}`, expiresAt],
        );
        return id;
      };
      const ids = async (name: string): Promise<string[]> =>
        (
          await current.schema.admin.query<{ id: string }>(
            `select id from ${at(name)}`,
          )
        ).rows.map((row) => row.id);

      await code(ago(2 * day));
      const recentCode = await code(ago(60_000));
      await key(ago(60_000));
      const liveKey = await key(new Date(Date.now() + day));

      await waitFor(
        async () =>
          (await ids('otp_challenges')).length === 1 &&
          (await ids('idempotency_keys')).length === 1,
        10_000,
      );
      expect(await ids('otp_challenges')).toEqual([recentCode]);
      expect(await ids('idempotency_keys')).toEqual([liveKey]);
      const said = current.memory.entries.filter(
        (entry) => entry.message === 'cleanup deleted rows',
      );
      expect(said).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            level: 'info',
            job: 'expired one-time codes',
            deleted: 1,
          }),
          expect.objectContaining({
            level: 'info',
            job: 'expired idempotency keys',
            deleted: 1,
          }),
        ]),
      );
      expect(
        current.memory.entries.filter((entry) => entry.level === 'warn'),
      ).toEqual([]);

      // And again, a pass later: the interval is the setting's.
      await code(ago(3 * day));
      await waitFor(
        async () => (await ids('otp_challenges')).length === 1,
        5_000,
      );
      expect(await ids('otp_challenges')).toEqual([recentCode]);
    });

    it('deletes events published 30 days ago and inbox rows received 60 days ago, and never an event not yet published (ADR 0078)', async () => {
      worker = await startTestWorker(adminUrl as string, {
        redisUrl: redisUrl as string,
        settings: (settings) => ({ ...settings, cleanupIntervalMs: 200 }),
      });
      const current = worker;
      const at = (name: string): string => `${current.schema.name}.${name}`;
      const day = 24 * 60 * 60 * 1000;
      const ago = (ms: number): Date => new Date(Date.now() - ms);
      await waitFor(() => messages().includes('outbox relay started'), 10_000);
      const event = async (
        name: string,
        publishedAt: Date | null,
      ): Promise<void> => {
        // Not due again for a day: the relay leaves an unpublished one alone.
        await current.schema.admin.query(
          `insert into ${at('outbox')}
             (id, topic, payload, headers, occurred_at, published_at, attempts, next_attempt_at)
           values ($1, 'spec.thing.happened', $2, '{}', $3, $4, 1, $5)`,
          [
            randomUUID(),
            JSON.stringify({ name }),
            ago(400 * day),
            publishedAt,
            new Date(Date.now() + day),
          ],
        );
      };
      const seen = (consumer: string, receivedAt: Date) =>
        current.schema.admin.query(
          `insert into ${at('inbox')} (consumer, event_id, received_at) values ($1, $2, $3)`,
          [consumer, randomUUID(), receivedAt],
        );
      const events = async (): Promise<string[]> =>
        (
          await current.schema.admin.query<{ name: string }>(
            `select payload->>'name' as name from ${at('outbox')} order by name`,
          )
        ).rows.map((row) => row.name);
      const consumers = async (): Promise<string[]> =>
        (
          await current.schema.admin.query<{ consumer: string }>(
            `select consumer from ${at('inbox')} order by consumer`,
          )
        ).rows.map((row) => row.consumer);

      await event('published-31-days-ago', ago(31 * day));
      await event('published-yesterday', ago(day));
      await event('never-published', null);
      await seen('spec.received-61-days-ago', ago(61 * day));
      await seen('spec.received-59-days-ago', ago(59 * day));

      await waitFor(
        async () =>
          (await events()).length === 2 && (await consumers()).length === 1,
        10_000,
      );
      expect(await events()).toEqual([
        'never-published',
        'published-yesterday',
      ]);
      expect(await consumers()).toEqual(['spec.received-59-days-ago']);
      expect(
        current.memory.entries.filter(
          (entry) => entry.message === 'cleanup deleted rows',
        ),
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            job: 'published outbox events',
            deleted: 1,
          }),
          expect.objectContaining({
            job: 'inbox rows past their retention',
            deleted: 1,
          }),
        ]),
      );
    });

    it('deletes more than one batch of keys in a pass, a thousand at a time', async () => {
      worker = await startTestWorker(adminUrl as string, {
        redisUrl: redisUrl as string,
        // Behind, so that the worker's own sweeper leaves the keys to us.
        built: (schema) => [
          migration(schema, '0001_first'),
          migration(schema, '0002_second'),
        ],
        applied: (schema) => [migration(schema, '0001_first')],
      });
      const current = worker;
      await current.schema.admin.query(
        `insert into ${current.schema.name}.idempotency_keys
           (id, scope, key, operation, request_hash, status, created_at, expires_at)
         select gen_random_uuid(), 'spec', 'key-' || n, 'spec.op', 'hash', 'COMPLETED',
                now() - interval '2 days', now() - interval '1 day'
         from generate_series(1, 1500) as n`,
      );

      // One pass, run by hand as the worker would: the parts' own jobs.
      const database = createDatabase({
        url: current.schema.appUrl,
        name: 'spec-jobs',
      });
      try {
        const keys = cleanupJobs(
          database,
          current.schema.tables,
          new InMemoryFileStorage(),
        ).find((job) => job.name === 'expired idempotency keys');
        expect(keys?.batchSize).toBe(1_000);
        expect(await keys?.purge()).toBe(1_000);
        expect(await keys?.purge()).toBe(500);
      } finally {
        await database.close();
      }
    });

    it('stops sweeping when the worker stops, and touches nothing after', async () => {
      worker = await startTestWorker(adminUrl as string, {
        redisUrl: redisUrl as string,
        settings: (settings) => ({ ...settings, cleanupIntervalMs: 50 }),
      });
      const current = worker;
      await waitFor(() => messages().includes('outbox relay started'), 10_000);

      await current.close();
      // Many intervals.
      await new Promise((resolve) => setTimeout(resolve, 1_000));

      expect(
        current.memory.entries.filter(
          (entry) => entry.level === 'warn' || entry.level === 'error',
        ),
      ).toEqual([]);
    });

    it('deletes nothing while the schema is older than the code', async () => {
      worker = await startTestWorker(adminUrl as string, {
        redisUrl: redisUrl as string,
        built: (schema) => [
          migration(schema, '0001_first'),
          migration(schema, '0002_second'),
        ],
        applied: (schema) => [migration(schema, '0001_first')],
        settings: (settings) => ({ ...settings, cleanupIntervalMs: 100 }),
      });
      const current = worker;
      await current.schema.admin.query(
        `insert into ${current.schema.name}.idempotency_keys
           (id, scope, key, operation, request_hash, status, created_at, expires_at)
         values ($1, 'spec', 'key-old', 'spec.op', 'hash', 'COMPLETED', now() - interval '2 days', now() - interval '1 day')`,
        [randomUUID()],
      );
      // Several intervals.
      await new Promise((resolve) => setTimeout(resolve, 800));

      const left = await current.schema.admin.query(
        `select count(*) as n from ${current.schema.name}.idempotency_keys`,
      );
      expect(Number(left.rows[0].n)).toBe(1);
      expect(messages()).toContain('cleanup waits for the migrator');
      expect(messages()).not.toContain('cleanup deleted rows');
    });
  });

  describe('its server', () => {
    it('is ready when its database, its schema and Redis are', async () => {
      worker = await startTestWorker(adminUrl as string, {
        redisUrl: redisUrl as string,
      });
      const http = request(worker.app.getHttpServer());
      await waitFor(() => messages().includes('outbox relay started'), 10_000);

      const ready = await http.get('/health/ready');
      const live = await http.get('/health/live');
      const metrics = await http.get('/metrics');

      expect(ready.status).toBe(200);
      expect(ready.body).toMatchObject({
        status: 'ok',
        checks: {
          postgres: { status: 'ok' },
          migrations: { status: 'ok' },
          redis: { status: 'ok' },
        },
      });
      expect(live.status).toBe(200);
      expect(metrics.status).toBe(200);
    });

    it('serves its health and metrics, and nothing else', async () => {
      worker = await startTestWorker(adminUrl as string, {
        redisUrl: redisUrl as string,
      });
      const served = [...worker.app.get(ModulesContainer).values()]
        .flatMap((module) => [...module.controllers.values()])
        .map((wrapper) => wrapper.metatype);

      expect(new Set(served)).toEqual(new Set(WORKER_CONTROLLERS));
      expect(new Set(WORKER_CONTROLLERS)).toEqual(
        new Set([HealthController, MetricsController]),
      );
      const nothing = await request(worker.app.getHttpServer()).post(
        '/nothing',
      );
      expect(nothing.status).toBe(404);
      expect(nothing.headers['content-type']).toContain(
        'application/problem+json',
      );
    });

    it('has Nest inject nothing by its type alone', async () => {
      worker = await startTestWorker(adminUrl as string, {
        redisUrl: redisUrl as string,
      });

      expect(findImplicitInjections(worker.app)).toEqual([]);
    });

    it('closes its connections to PostgreSQL and Redis when it is stopped', async () => {
      worker = await startTestWorker(adminUrl as string, {
        redisUrl: redisUrl as string,
      });
      const current = worker;
      await waitFor(() => messages().includes('outbox relay started'), 10_000);
      await request(current.app.getHttpServer()).get('/health/ready');
      const postgres = async (): Promise<number> =>
        Number(
          (
            await current.schema.admin.query(
              "select count(*) as n from pg_stat_activity where usename = $1 and application_name like '%core-worker%'",
              [`${current.schema.name}_app`],
            )
          ).rows[0].n,
        );
      const redis = async (): Promise<number> =>
        ((await listener.client('LIST')) as string)
          .split('\n')
          .filter((line) => line.includes('name=core-worker-outbox ')).length;
      expect(await postgres()).toBeGreaterThan(0);
      // Only this worker's, once those of earlier tests have gone.
      await waitFor(async () => (await redis()) === 1, 5_000);

      await current.close();

      // PostgreSQL lists a connection until its server process has ended,
      // a moment after the client closed it: wait for that, not longer. A
      // connection left open never reaches 0, and fails here.
      await waitFor(async () => (await postgres()) === 0, 5_000);
      expect(await postgres()).toBe(0);
      expect(await redis()).toBe(0);
      // Nothing of it works on after the stop, on what is closed.
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      expect(
        current.memory.entries.filter((entry) => entry.level === 'error'),
      ).toEqual([]);
    });
  });

  describe('renewals (ADR 0077)', () => {
    it('looks at each business noted as due, every interval, and removes the note of one with nothing to renew', async () => {
      worker = await startTestWorker(adminUrl as string, {
        redisUrl: redisUrl as string,
        settings: (settings) => ({
          ...settings,
          renewals: {
            billingSettings: {
              priceMoveNoticeDays: 30,
              renewalLeadDays: 7,
              chargeValidDays: 7,
              expiryMarginHours: 48,
            },
            intervalMs: 200,
            batchSize: 100,
            leaseMs: 60 * 60 * 1000,
          },
        }),
      });
      const current = worker;
      const said = (message: string) =>
        current.memory.entries.filter((entry) => entry.message === message);
      const notes = async () =>
        (
          await current.schema.admin.query(
            `select business_id from ${current.schema.name}.billing_renewals`,
          )
        ).rows;
      const scope = { tenantId: randomUUID(), businessId: randomUUID() };
      const database = createDatabase({
        url: current.schema.appUrl,
        name: 'spec-renewals',
      });
      try {
        // As a billing use case does, in the business's own transaction. The
        // business has no subscription: there is nothing to renew.
        await runWithTenantContext(scope, () =>
          withTenantTransaction(database, () =>
            new PgRenewalNotes(
              current.schema.tables.renewals,
              database,
            ).noteDue(scope, new Date().toISOString()),
          ),
        );
        expect(await notes()).toEqual([{ business_id: scope.businessId }]);

        await waitFor(() => said('renewals done').length >= 1, 10_000);
        expect(said('renewals done')[0]).toMatchObject({
          level: 'info',
          looked: 1,
          issued: 0,
          expired: 0,
          failed: 0,
        });
        expect(await notes()).toEqual([]);
        expect(said('renewal not done')).toEqual([]);
      } finally {
        await database.close();
      }
    });
  });

  describeWithStore('the audit check, with the object store (ADR 0075)', () => {
    let store: StartedObjectStore;
    const headsBucket = `spec-heads-${randomUUID().slice(0, 8)}`;
    let s3: S3Client;

    beforeAll(async () => {
      store = (await acquireObjectStore()) as StartedObjectStore;
      s3 = createS3Client(store);
      // As the platform makes it: with Object Lock on.
      await s3.send(
        new CreateBucketCommand({
          Bucket: headsBucket,
          ObjectLockEnabledForBucket: true,
        }),
      );
    });

    afterAll(async () => {
      s3?.destroy();
      await store?.stop();
    });

    it('saves the head of every chain where nobody can change it, and finds an edit made in the database after', async () => {
      worker = await startTestWorker(adminUrl as string, {
        redisUrl: redisUrl as string,
        objectStore: {
          bucket: 'hk-files',
          region: store.region,
          endpoint: store.endpoint,
          accessKeyId: store.accessKeyId,
          secretAccessKey: store.secretAccessKey,
        },
        settings: (settings) => ({
          ...settings,
          auditCheck: { headsBucket, intervalMs: 200 },
        }),
      });
      const current = worker;
      const scope = { tenantId: randomUUID(), businessId: randomUUID() };
      const userId = randomUUID();
      const database = createDatabase({
        url: current.schema.appUrl,
        name: 'spec-audit',
      });
      const common = {
        sha256: nodeSha256,
        clock: systemClock,
        newId: () => randomUUID(),
      };
      const tables = current.schema.tables;
      const businessLog = createAuditLog({
        ...common,
        store: new PgAuditStore(tables.auditEvents, tables.auditChains),
      });
      const accountLog = createAuditLog({
        ...common,
        store: new PgAccountAuditStore(tables.accountAuditEvents),
      });
      const vault = new S3HeadVault({ client: s3, bucket: headsBucket });
      const said = (message: string) =>
        current.memory.entries.filter((entry) => entry.message === message);
      try {
        // The first check runs at start, on no chain at all.
        await waitFor(() => said('audit chains checked').length >= 1, 10_000);
        expect(said('audit chains checked')[0]).toMatchObject({
          chains: 0,
          saved: 0,
        });

        for (const entityId of ['inv-1', 'inv-2', 'inv-3']) {
          await runWithTenantContext(scope, () =>
            withTenantTransaction(database, () =>
              businessLog.record(scope, {
                actor: { type: 'system', id: null },
                action: 'update',
                entityType: 'sales.invoice',
                entityId,
              }),
            ),
          );
        }
        await withSystemTransaction(database, () =>
          accountLog.record(accountAuditScope(userId), {
            actor: { type: 'user', id: userId },
            action: 'login',
            entityType: 'core.user',
            entityId: userId,
          }),
        );

        // A check or two later, both heads are in the bucket.
        await waitFor(
          async () =>
            (await vault.latest(scope))?.sequence === 3 &&
            (await vault.latest(accountAuditScope(userId)))?.sequence === 1,
          10_000,
        );
        expect(said('audit chain broken')).toEqual([]);

        // Someone with the owner's rights edits the last event.
        await current.schema.admin.query(
          `update ${current.schema.name}.audit_events set entity_id = 'inv-forged' where sequence = 3`,
        );

        await waitFor(() => said('audit chain broken').length >= 1, 10_000);
        await current.close();
        expect(said('audit chain broken')[0]).toMatchObject({
          level: 'error',
          tenantId: scope.tenantId,
          businessId: scope.businessId,
          reason: 'hash',
          brokenAt: 3,
        });
        // The broken chain's head is not replaced.
        expect(await vault.latest(scope)).toMatchObject({ sequence: 3 });
      } finally {
        await database.close();
      }
    });
  });
});
