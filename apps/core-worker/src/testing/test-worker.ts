import { coreTables, type CoreTables } from '@hk/core/schema';
import {
  createDatabase,
  runMigrations,
  withSystemTransaction,
  type Database,
  type Migration,
} from '@hk/platform/db';
import { createMemoryLogger, type MemoryLogger } from '@hk/platform/logger';
import { createOutbox, type OutboxEvent } from '@hk/platform/outbox';
import { createTestSchema, type TestSchema } from '@hk/platform/testing';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { WorkerAppModule } from '../app/app.module';
import { setupWorkerApp } from '../app/create-app';
import {
  createWorkerParts,
  type ObjectStoreSettings,
  type WorkerParts,
  type WorkerSettings,
} from '../app/worker-parts';

/**
 * Core's worker for a test: the app as it is served, on a throwaway schema
 * of a real PostgreSQL, with the Redis the test names.
 *
 * The parts are made by createWorkerParts and installed by setupWorkerApp,
 * the same two functions the worker uses. Only the settings differ.
 */
export interface TestWorker {
  app: INestApplication;
  parts: WorkerParts;
  schema: TestSchema<CoreTables>;
  memory: MemoryLogger;
  /** Writes an event in core's outbox, as a use case of core does. */
  write(topic: string, payload?: Record<string, unknown>): Promise<OutboxEvent>;
  /** Applies a migration as the migrator would. */
  migrate(migrations: Migration[]): Promise<void>;
  /** Stops the app as the server is stopped. Once, however often asked. */
  close(): Promise<void>;
  /** Closes the app, if it was not closed yet, and drops the schema. */
  stop(): Promise<void>;
}

/** A migration small enough to apply in a test schema. */
export const migration = (schema: string, name: string): Migration => ({
  name,
  sql: `create table ${schema}.spec_${name.replace(/\W/g, '_')} (id int)`,
});

export interface TestWorkerOptions {
  redisUrl: string;
  /** The migrations the release "was built with". One, by default. */
  built?: (schema: string) => Migration[];
  /** Those the schema "has had". The same as built, by default. */
  applied?: (schema: string) => Migration[];
  /** Replaces settings. */
  settings?: (settings: WorkerSettings) => WorkerSettings;
  /** Where core's files are. One that is never called, by default. */
  objectStore?: ObjectStoreSettings;
}

export const startTestWorker = async (
  adminUrl: string,
  options: TestWorkerOptions,
): Promise<TestWorker> => {
  const schema = await createTestSchema({
    adminUrl,
    prefix: 'worker',
    define: (pgSchema) => coreTables(pgSchema),
  });
  const built = options.built ?? ((name) => [migration(name, '0001_first')]);
  const applied = options.applied ?? built;

  const migrate = async (migrations: Migration[]): Promise<void> => {
    // As the migrator does: as the owner of the schema.
    await schema.admin.query(`set role ${schema.name}_owner`);
    try {
      await runMigrations({
        client: schema.admin,
        schema: schema.name,
        migrations,
      });
    } finally {
      await schema.admin.query('reset role');
    }
    await schema.admin.query(
      `grant select on ${schema.name}.__migrations to ${schema.name}_app`,
    );
  };
  await migrate(applied(schema.name));

  const memory = createMemoryLogger();
  const settings: WorkerSettings = {
    databaseUrl: schema.appUrl,
    redisUrl: options.redisUrl,
    schema: schema.name,
    migrations: built(schema.name),
    publishTimeoutMs: 2_000,
    schemaRetryMs: 100,
    cleanupIntervalMs: 60_000,
    // A store that is never called, unless the test gives its own.
    objectStore: options.objectStore ?? {
      bucket: 'hk-files',
      region: 'us-east-1',
      endpoint: 'http://127.0.0.1:9',
      accessKeyId: 'spec',
      secretAccessKey: 'spec-only', // gitleaks:allow (made up for the tests)
    },
  };
  const parts = createWorkerParts(
    options.settings ? options.settings(settings) : settings,
    memory.logger,
  );

  const moduleRef = await Test.createTestingModule({
    imports: [WorkerAppModule.register(parts)],
  }).compile();
  const app = moduleRef.createNestApplication({ logger: false });
  setupWorkerApp(app, parts);
  await app.init();

  // Core's own connection, to write as a use case does.
  const core: Database = createDatabase({
    url: schema.appUrl,
    name: 'spec-core',
  });
  const outbox = createOutbox({ table: schema.tables.outbox });

  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => (closing ??= app.close());
  return {
    app,
    parts,
    schema,
    memory,
    write: (topic, payload = {}) =>
      withSystemTransaction(core, (transaction) =>
        outbox.append(transaction, { topic, payload }),
      ),
    migrate,
    close,
    stop: async () => {
      await close();
      await core.close();
      await schema.drop();
    },
  };
};
