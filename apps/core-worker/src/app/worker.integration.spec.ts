import { randomUUID } from 'node:crypto';
import { createServer, type AddressInfo } from 'node:net';
import { createMemoryLogger } from '@hk/platform/logger';
import {
  findImplicitInjections,
  HealthController,
  MetricsController,
} from '@hk/platform/nest';
import type { OutboxEvent } from '@hk/platform/outbox';
import { createWorker, type JobContext } from '@hk/platform/queue';
import { closeRedis, createRedis, type RedisClient } from '@hk/platform/redis';
import { postgresTestUrl, redisTestUrl, waitFor } from '@hk/platform/testing';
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

/**
 * Core's worker, as it is served, on a real PostgreSQL and a real Redis
 * (ADR 0072). Needs HK_TEST_DATABASE_URL and HK_TEST_REDIS_URL.
 */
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

      // The relay is between passes, not inside one waiting for Redis.
      const open = await worker.schema.admin.query(
        "select count(*) as n from pg_stat_activity where usename = $1 and state like 'idle in transaction%'",
        [`${worker.schema.name}_app`],
      );
      expect(Number(open.rows[0].n)).toBe(0);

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
        const open = await current.schema.admin.query(
          "select count(*) as n from pg_stat_activity where usename = $1 and state like 'idle in transaction%'",
          [`${current.schema.name}_app`],
        );
        expect(Number(open.rows[0].n)).toBe(0);

        const started = Date.now();
        await current.close();
        expect(Date.now() - started).toBeLessThan(5_000);
      } finally {
        await silent.stop();
      }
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
      const before = await redis();
      expect(before).toBeGreaterThan(0);

      await current.close();

      expect(await postgres()).toBe(0);
      expect(await redis()).toBe(before - 1);
      // Nothing of it works on after the stop, on what is closed.
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      expect(
        current.memory.entries.filter((entry) => entry.level === 'error'),
      ).toEqual([]);
    });
  });
});
