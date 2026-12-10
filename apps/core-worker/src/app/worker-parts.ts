import {
  createFileCleanup,
  type FileStorage,
} from '@hk/core/files/application';
import {
  PgFileCleanups,
  PgFileRecords,
  createPgUnitOfWork,
} from '@hk/core/files/infra-pg';
import {
  S3FileStorage,
  createS3Client,
  type S3ClientConfig,
} from '@hk/core/files/infra-s3';
import { createAuditChainCheck } from '@hk/core/audit/application';
import {
  PgChainDirectory,
  PgChainReader,
  nodeSha256,
} from '@hk/core/audit/infra-pg';
import { S3HeadVault } from '@hk/core/audit/infra-s3';
import { createPgIdentityCleanup } from '@hk/core/identity/infra-pg';
import { assembleBilling } from '@hk/core/assembly';
import { PgRenewalNotes } from '@hk/core/billing/infra-pg';
import type { BillingSettings } from '@hk/core/entitlements/application';
import { aePack } from '@hk/country-packs/ae';
import { cmPack } from '@hk/country-packs/cm';
import { createPackRegistry } from '@hk/country-packs/kernel';
import { createUuidV7Generator, systemClock } from '@hk/platform/universal';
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
import { createInboxCleanup } from '@hk/platform/inbox';
import {
  createOutboxCleanup,
  createOutboxRelay,
  createQueuePublisher,
} from '@hk/platform/outbox';
import { closeRedis, createRedis, pingRedis } from '@hk/platform/redis';
import { pgSchema } from 'drizzle-orm/pg-core';
import { createChainCheckRunner } from '../audit/chain-check-runner';
import { createSweeper, type CleanupJob } from '../cleanup/sweeper';
import { guardedPublish } from '../outbox/guarded-publish';
import { createRelayRunner } from '../outbox/relay-runner';
import { createRenewalsRunner } from '../renewals/renewals-runner';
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
  /**
   * Where core's files are. The secret access key, when given, is never
   * logged.
   */
  objectStore: ObjectStoreSettings;
  /**
   * The check of the audit chains (ADR 0075). Always set from the
   * configuration; left out only by a test that is not about it.
   */
  auditCheck?: AuditCheckSettings;
  /**
   * The renewals scheduler (ADR 0077). Always set from the configuration;
   * left out only by a test that is not about it.
   */
  renewals?: RenewalsSettings;
}

export interface RenewalsSettings {
  /** HK's own billing settings, the same as core's. */
  billingSettings: BillingSettings;
  /** How long from the end of one pass to the start of the next. */
  intervalMs: number;
  /** How many businesses are taken at a time. */
  batchSize: number;
  /** How long a business taken is kept from other workers. */
  leaseMs: number;
}

export interface AuditCheckSettings {
  /** The Object Lock bucket for heads, in the object store above. */
  headsBucket: string;
  /** How long from the end of one check to the start of the next. */
  intervalMs: number;
}

export interface ObjectStoreSettings {
  bucket: string;
  region: string;
  /** Left out for Amazon S3. */
  endpoint?: string;
  /** Both or neither: left out, the SDK finds credentials itself. */
  accessKeyId?: string;
  secretAccessKey?: string;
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
  objectStore: {
    bucket: config.S3_BUCKET,
    region: config.S3_REGION,
    ...(config.S3_ENDPOINT === undefined
      ? {}
      : { endpoint: config.S3_ENDPOINT }),
    ...(config.S3_ACCESS_KEY_ID === undefined ||
    config.S3_SECRET_ACCESS_KEY === undefined
      ? {}
      : {
          accessKeyId: config.S3_ACCESS_KEY_ID,
          secretAccessKey: config.S3_SECRET_ACCESS_KEY,
        }),
  },
  auditCheck: {
    headsBucket: config.AUDIT_HEADS_BUCKET,
    intervalMs: 24 * 60 * 60 * 1000,
  },
  renewals: {
    billingSettings: {
      priceMoveNoticeDays: config.BILLING_PRICE_MOVE_NOTICE_DAYS,
      renewalLeadDays: config.BILLING_RENEWAL_LEAD_DAYS,
      chargeValidDays: config.BILLING_CHARGE_VALID_DAYS,
      expiryMarginHours: config.BILLING_EXPIRY_MARGIN_HOURS,
    },
    intervalMs: 15 * 60 * 1000,
    batchSize: 100,
    leaseMs: 60 * 60 * 1000,
  },
});

/** The object store client's settings, from the worker's. */
export const s3ClientConfigOf = (
  settings: ObjectStoreSettings,
): S3ClientConfig => ({
  region: settings.region,
  ...(settings.endpoint === undefined ? {} : { endpoint: settings.endpoint }),
  ...(settings.accessKeyId === undefined
    ? {}
    : { accessKeyId: settings.accessKeyId }),
  ...(settings.secretAccessKey === undefined
    ? {}
    : { secretAccessKey: settings.secretAccessKey }),
});

/** Rows deleted per batch of the idempotency keys' job. */
const IDEMPOTENCY_BATCH = 1_000;

/** Rows deleted per batch of the outbox's and the inbox's jobs (ADR 0078). */
const RETENTION_BATCH = 1_000;

/**
 * What the worker deletes once nothing needs it (ADR 0073), in the order
 * it is swept: identity's expired codes and challenges, replaced token
 * pairs and ended sessions, the idempotency keys whose replay is no longer
 * promised (ADR 0006), the events published 30 days ago and the inbox
 * rows of events received 60 days ago (ADR 0078), then the files whose
 * upload or removal never finished (ADR 0074).
 */
export const cleanupJobs = (
  database: Database,
  tables: CoreTables,
  storage: FileStorage,
): CleanupJob[] => {
  const idempotency = createIdempotencyCleanup({
    database,
    table: tables.idempotencyKeys,
    batchSize: IDEMPOTENCY_BATCH,
  });
  const outbox = createOutboxCleanup({
    database,
    table: tables.outbox,
    batchSize: RETENTION_BATCH,
  });
  const inbox = createInboxCleanup({
    database,
    table: tables.inbox,
    batchSize: RETENTION_BATCH,
  });
  return [
    ...createPgIdentityCleanup({ database, tables }),
    {
      name: 'expired idempotency keys',
      batchSize: IDEMPOTENCY_BATCH,
      purge: () => idempotency.purge(),
    },
    {
      name: 'published outbox events',
      batchSize: RETENTION_BATCH,
      purge: () => outbox.purge(),
    },
    {
      name: 'inbox rows past their retention',
      batchSize: RETENTION_BATCH,
      purge: () => inbox.purge(),
    },
    createFileCleanup({
      storage,
      records: new PgFileRecords(tables.files),
      cleanups: new PgFileCleanups(tables.fileCleanups, database),
      unitOfWork: createPgUnitOfWork(database),
      clock: systemClock,
    }),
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
 *   (ADR 0073);
 * - the check of the audit chains: once a day, it checks every chain
 *   against the head it saved last, and saves the new head where nobody
 *   can change it (ADR 0075);
 * - renewals: every 15 minutes, it looks at each business whose
 *   subscription is due, issues its renewal charge when the lead days
 *   begin, and expires a charge left unpaid past its margin (ADR 0077).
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
  // Used by the cleanup, to remove the bytes of files nobody holds, and by
  // the audit check, to save heads in their own bucket.
  const objects = createS3Client(s3ClientConfigOf(settings.objectStore));
  const storage = new S3FileStorage({
    client: objects,
    bucket: settings.objectStore.bucket,
  });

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
    jobs: cleanupJobs(database, tables, storage),
    schemaReady: () => migrations.check(),
    logger,
    intervalMs: settings.cleanupIntervalMs,
  });

  const auditCheck =
    settings.auditCheck === undefined
      ? undefined
      : createChainCheckRunner({
          check: createAuditChainCheck({
            directory: new PgChainDirectory(tables, database),
            vault: new S3HeadVault({
              client: objects,
              bucket: settings.auditCheck.headsBucket,
            }),
            reader: new PgChainReader(tables, database),
            sha256: nodeSha256,
            clock: systemClock,
          }),
          schemaReady: () => migrations.check(),
          logger,
          intervalMs: settings.auditCheck.intervalMs,
          retryMs: settings.schemaRetryMs,
        });

  const renewals =
    settings.renewals === undefined
      ? undefined
      : createRenewalsRunner({
          notes: new PgRenewalNotes(tables.renewals, database),
          charging: assembleBilling({
            database,
            tables,
            packs: createPackRegistry([cmPack, aePack]),
            clock: systemClock,
            newId: createUuidV7Generator(),
            billingSettings: settings.renewals.billingSettings,
          }).charging,
          clock: systemClock,
          schemaReady: () => migrations.check(),
          logger,
          intervalMs: settings.renewals.intervalMs,
          retryMs: settings.schemaRetryMs,
          batchSize: settings.renewals.batchSize,
          leaseMs: settings.renewals.leaseMs,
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
      auditCheck?.start();
      renewals?.start();
    },
    close: async () => {
      // The work first: it uses the connections.
      await Promise.all([
        runner.stop(),
        sweeper.stop(),
        auditCheck?.stop(),
        renewals?.stop(),
      ]);
      await publisher.close();
      await closeRedis(redis);
      await database.close();
      objects.destroy();
    },
  };
};
