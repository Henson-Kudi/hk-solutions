import { createPgIdentityCleanup } from '@hk/core/identity/infra-pg';
import { CORE_SCHEMA, coreTables, type CoreTables } from '@hk/core/schema';
import {
  createDatabase,
  createMigrationsCheck,
  type Database,
  type Migration,
} from '@hk/platform/db';
import { createIdempotencyCleanup } from '@hk/platform/idempotency';
import type { Logger } from '@hk/platform/logger';
import {
  HealthRegistry,
  createMetrics,
  type Metrics,
} from '@hk/platform/observability';
import { createOutboxRelay, createQueuePublisher } from '@hk/platform/outbox';
import { closeRedis, createRedis, pingRedis } from '@hk/platform/redis';
import { pgSchema } from 'drizzle-orm/pg-core';
import { createSweeper, type CleanupJob } from '../cleanup/sweeper';
import { guardedPublish } from '../outbox/guarded-publish';
import { createRelayRunner } from '../outbox/relay-runner';
import type { WorkerConfig } from './config';

/** How the worker names itself: in the log, and to PostgreSQL and Redis. */
export const SERVICE_NAME = 'core-worker';

/** What a deployment decides, as the parts need it. */
export interface WorkerSettings {
  /** Where to connect, as core's own role. */
  databaseUrl: string;
  /** Where core's queues are. May hold a password: never logged. */
  redisUrl: string;
  /** The schema core's tables are in: "core", except in a test. */
  schema: string;
  /** The migrations this release was built with. */
  migrations: readonly Migration[];
  /** How long one event may take to be handed to the queue. */
  publishTimeoutMs: number;
  /** How long to wait before asking again whether the schema is ready. */
  schemaRetryMs: number;
  /** How long from the end of one cleanup pass to the start of the next. */
  cleanupIntervalMs: number;
}

export const settingsFrom = (
  config: WorkerConfig,
  migrations: readonly Migration[],
): WorkerSettings => ({
  databaseUrl: config.DATABASE_URL,
  redisUrl: config.REDIS_URL,
  schema: CORE_SCHEMA,
  migrations,
  publishTimeoutMs: 5_000,
  schemaRetryMs: 5_000,
  cleanupIntervalMs: 60 * 60 * 1000,
});

/** Rows deleted per batch of the idempotency keys' job. */
const IDEMPOTENCY_BATCH = 1_000;

/**
 * What the worker deletes once nothing needs it (ADR 0073), in the order
 * it is swept: identity's expired codes and challenges, replaced token
 * pairs and ended sessions, then the idempotency keys whose replay is no
 * longer promised (ADR 0006).
 */
export const cleanupJobs = (
  database: Database,
  tables: CoreTables,
): CleanupJob[] => {
  const idempotency = createIdempotencyCleanup({
    database,
    table: tables.idempotencyKeys,
    batchSize: IDEMPOTENCY_BATCH,
  });
  return [
    ...createPgIdentityCleanup({ database, tables }),
    {
      name: 'expired idempotency keys',
      batchSize: IDEMPOTENCY_BATCH,
      purge: () => idempotency.purge(),
    },
  ];
};

/** Everything the worker is made of, built outside Nest. */
export interface WorkerParts {
  logger: Logger;
  health: HealthRegistry;
  metrics: Metrics;
  /** Starts the work. Returns at once: the work waits for the schema. */
  start(): void;
  /** Stops the work after what is in progress, then closes the connections. */
  close(): Promise<void>;
}

/**
 * Makes the worker (ADR 0072). Nothing is connected to yet: the database's
 * pool opens a connection when one is first needed, and Redis connects in
 * the background.
 *
 * Its jobs so far:
 * - core's outbox relay. It reads the events core's use cases wrote in
 *   their transactions, and hands each to the queue named after its topic
 *   (ADR 0003, platform/outbox);
 * - the cleanup: every hour, it deletes what can no longer be used
 *   (ADR 0073).
 */
export const createWorkerParts = (
  settings: WorkerSettings,
  logger: Logger,
): WorkerParts => {
  const database = createDatabase({
    url: settings.databaseUrl,
    name: SERVICE_NAME,
    logger,
  });
  const tables = coreTables(pgSchema(settings.schema));

  // A connection that gives up on a command, not one that waits for Redis
  // for as long as it takes: the relay must not wait inside its
  // transaction. A queue's producer may use one (a worker of jobs may not).
  const redis = createRedis({
    url: settings.redisUrl,
    name: `${SERVICE_NAME}-outbox`,
    logger,
  });
  const publisher = createQueuePublisher({ connection: redis });
  const relay = createOutboxRelay({
    database,
    table: tables.outbox,
    publish: guardedPublish({
      publish: publisher.publish,
      connection: redis,
      timeoutMs: settings.publishTimeoutMs,
    }),
    logger,
  });

  const migrations = createMigrationsCheck({
    name: SERVICE_NAME,
    url: settings.databaseUrl,
    schema: settings.schema,
    migrations: settings.migrations,
  });
  const runner = createRelayRunner({
    relay,
    schemaReady: () => migrations.check(),
    logger,
    retryMs: settings.schemaRetryMs,
  });
  const sweeper = createSweeper({
    jobs: cleanupJobs(database, tables),
    schemaReady: () => migrations.check(),
    logger,
    intervalMs: settings.cleanupIntervalMs,
  });

  // Nothing is sent to a worker, so ready says only whether it can work.
  // What an orchestrator restarts it on is /health/live.
  const health = new HealthRegistry({
    // The report itself says only "failed". Why is here.
    onFailure: (check, error) => {
      logger.warn('health check failed', { check: check.name, err: error });
    },
  })
    .register({
      name: 'postgres',
      kind: 'readiness',
      check: () => database.ping(),
    })
    .register(migrations)
    .register({
      name: 'redis',
      kind: 'readiness',
      check: () => pingRedis(redis),
    });

  return {
    logger,
    health,
    metrics: createMetrics({ service: SERVICE_NAME }),
    start: () => {
      runner.start();
      sweeper.start();
    },
    close: async () => {
      // The work first: it uses the connections.
      await Promise.all([runner.stop(), sweeper.stop()]);
      await publisher.close();
      await closeRedis(redis);
      await database.close();
    },
  };
};
