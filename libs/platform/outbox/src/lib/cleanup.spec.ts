import { createDatabase, type Database } from '@hk/platform/db';
import {
  createTestSchema,
  postgresTestUrl,
  type TestSchema,
} from '@hk/platform/testing';
import { FixedClock } from '@hk/platform/universal';
import type { PgSchema } from 'drizzle-orm/pg-core';
import { OUTBOX_RETENTION_DAYS, createOutboxCleanup } from './cleanup';
import { outboxTable } from './outbox';

/**
 * FAILURE-PATH TESTS FOR A SAFETY NET (ADR 0078).
 *
 * These were written and reviewed before the implementation, and merged
 * while it did not exist, each marked it.failing. They are the contract. If
 * one looks wrong, stop and raise it. Do not edit it to make the code pass.
 *
 * They need a real PostgreSQL (see HK_TEST_DATABASE_URL in the README).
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

describe('how long a published event is kept', () => {
  it('is 30 days (ADR 0078)', () => {
    expect(OUTBOX_RETENTION_DAYS).toBe(30);
  });
});

const define = (schema: PgSchema) => ({ outbox: outboxTable(schema) });

const NOW = '2026-12-10T12:00:00.000Z';
const DAY_MS = 24 * 60 * 60 * 1_000;
/** An instant `ms` before NOW. */
const before = (ms: number): string =>
  new Date(new Date(NOW).getTime() - ms).toISOString();
const RETENTION_MS = OUTBOX_RETENTION_DAYS * DAY_MS;

describeWithPostgres('outbox cleanup', () => {
  let schema: TestSchema<ReturnType<typeof define>>;
  let database: Database;

  const cleanup = (batchSize?: number) =>
    createOutboxCleanup({
      database,
      table: schema.tables.outbox,
      clock: new FixedClock(NOW),
      ...(batchSize === undefined ? {} : { batchSize }),
    });

  /** An event, by name, published at `publishedAt`, or still waiting when null. */
  const event = (
    name: string,
    publishedAt: string | null,
    occurredAt = before(400 * DAY_MS),
  ) =>
    schema.admin.query(
      `insert into ${schema.name}.outbox
         (id, topic, payload, headers, occurred_at, published_at, attempts, next_attempt_at)
       values (gen_random_uuid(), 'spec.thing.happened', $1, '{}', $2, $3, $4, $2)`,
      [JSON.stringify({ name }), occurredAt, publishedAt, publishedAt ? 1 : 40],
    );

  const kept = async (): Promise<string[]> => {
    const result = await schema.admin.query<{ name: string }>(
      `select payload->>'name' as name from ${schema.name}.outbox order by name`,
    );
    return result.rows.map((row) => row.name);
  };

  beforeAll(async () => {
    schema = await createTestSchema({
      adminUrl: adminUrl as string,
      prefix: 'outclean',
      define,
    });
    database = createDatabase({
      url: schema.appUrl,
      name: 'platform-outbox-cleanup-spec',
    });
  }, 60_000);

  afterAll(async () => {
    await database?.close();
    await schema?.drop();
  });

  beforeEach(async () => {
    await schema.truncate('outbox');
  });

  it.failing('keeps an event published less than 30 days ago', async () => {
    await event('recent', before(RETENTION_MS - 1));
    expect(await cleanup().purge()).toBe(0);
    expect(await kept()).toEqual(['recent']);
  });

  it.failing(
    'deletes the events published 30 days ago or longer, and only those',
    async () => {
      await event('exactly-30-days', before(RETENTION_MS));
      await event('45-days', before(45 * DAY_MS));
      await event('29-days', before(29 * DAY_MS));

      expect(await cleanup().purge()).toBe(2);
      expect(await kept()).toEqual(['29-days']);
    },
  );

  it.failing(
    'never deletes an event that is not published, however old',
    async () => {
      // Failing for over a year: something to look at, not to clear away.
      await event('never-published', null, before(400 * DAY_MS));
      await event('old', before(60 * DAY_MS));

      expect(await cleanup().purge()).toBe(1);
      expect(await kept()).toEqual(['never-published']);
    },
  );

  it.failing(
    'deletes a batch at a time, the earliest published first',
    async () => {
      for (const days of [31, 35, 40, 50, 90]) {
        await event(`${days}-days`, before(days * DAY_MS));
      }

      expect(await cleanup(2).purge()).toBe(2);
      expect(await kept()).toEqual(['31-days', '35-days', '40-days']);
      expect(await cleanup(2).purge()).toBe(2);
      expect(await kept()).toEqual(['31-days']);
      expect(await cleanup(2).purge()).toBe(1);
      expect(await cleanup(2).purge()).toBe(0);
    },
  );

  it.failing(
    'skips an event another cleanup holds, without waiting for it',
    async () => {
      await event('held', before(90 * DAY_MS));
      await event('free', before(60 * DAY_MS));
      // Another worker's cleanup has taken the earliest one, and not finished.
      await schema.admin.query('begin');
      await schema.admin.query(
        `select id from ${schema.name}.outbox where payload->>'name' = 'held' for update`,
      );
      try {
        const started = Date.now();
        expect(await cleanup().purge()).toBe(1);
        expect(Date.now() - started).toBeLessThan(2_000);
      } finally {
        await schema.admin.query('rollback');
      }
      expect(await kept()).toEqual(['held']);
      expect(await cleanup().purge()).toBe(1);
      expect(await kept()).toEqual([]);
    },
  );
});
