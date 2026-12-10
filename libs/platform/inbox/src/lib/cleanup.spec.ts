import {
  createDatabase,
  withSystemTransaction,
  type Database,
} from '@hk/platform/db';
import {
  createTestSchema,
  postgresTestUrl,
  type TestSchema,
} from '@hk/platform/testing';
import { FixedClock } from '@hk/platform/universal';
import type { PgSchema } from 'drizzle-orm/pg-core';
import { INBOX_RETENTION_DAYS, createInboxCleanup } from './cleanup';
import { createInbox, inboxTable } from './inbox';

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

describe('how long a consumer remembers an event', () => {
  it('is 60 days (ADR 0078): twice what the outbox keeps', () => {
    expect(INBOX_RETENTION_DAYS).toBe(60);
  });
});

const define = (schema: PgSchema) => ({ inbox: inboxTable(schema) });

const NOW = '2026-12-10T12:00:00.000Z';
const DAY_MS = 24 * 60 * 60 * 1_000;
/** An instant `ms` before NOW. */
const before = (ms: number): string =>
  new Date(new Date(NOW).getTime() - ms).toISOString();
const RETENTION_MS = INBOX_RETENTION_DAYS * DAY_MS;
const POSTING = 'core.posting-engine';
const NOTIFY = 'core.notifications';

/** A fixed event id from a small number: invented. */
const eventId = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

describeWithPostgres('inbox cleanup', () => {
  let schema: TestSchema<ReturnType<typeof define>>;
  let database: Database;

  const cleanup = (batchSize?: number) =>
    createInboxCleanup({
      database,
      table: schema.tables.inbox,
      clock: new FixedClock(NOW),
      ...(batchSize === undefined ? {} : { batchSize }),
    });

  /** What `consumer` remembers of event `n`, which arrived at `receivedAt`. */
  const seen = (consumer: string, n: number, receivedAt: string) =>
    schema.admin.query(
      `insert into ${schema.name}.inbox (consumer, event_id, received_at) values ($1, $2, $3)`,
      [consumer, eventId(n), receivedAt],
    );

  const remembered = async (): Promise<string[]> => {
    const result = await schema.admin.query<{ consumer: string; n: string }>(
      `select consumer, right(event_id::text, 4) as n from ${schema.name}.inbox
       order by consumer, event_id`,
    );
    return result.rows.map((row) => `${row.consumer} ${row.n}`);
  };

  beforeAll(async () => {
    schema = await createTestSchema({
      adminUrl: adminUrl as string,
      prefix: 'inclean',
      define,
    });
    database = createDatabase({
      url: schema.appUrl,
      name: 'platform-inbox-cleanup-spec',
    });
  }, 60_000);

  afterAll(async () => {
    await database?.close();
    await schema?.drop();
  });

  beforeEach(async () => {
    await schema.truncate('inbox');
  });

  it.failing('keeps an event that arrived less than 60 days ago', async () => {
    await seen(POSTING, 1, before(RETENTION_MS - 1));
    expect(await cleanup().purge()).toBe(0);
    expect(await remembered()).toEqual([`${POSTING} 0001`]);
  });

  it.failing(
    'forgets the events that arrived 60 days ago or longer, for every consumer, and only those',
    async () => {
      await seen(POSTING, 1, before(RETENTION_MS));
      await seen(POSTING, 2, before(59 * DAY_MS));
      await seen(NOTIFY, 1, before(90 * DAY_MS));
      await seen(NOTIFY, 3, before(10 * DAY_MS));

      expect(await cleanup().purge()).toBe(2);
      expect(await remembered()).toEqual([`${NOTIFY} 0003`, `${POSTING} 0002`]);
    },
  );

  it.failing('deletes a batch at a time, the earliest first', async () => {
    for (const [n, days] of [
      [1, 61],
      [2, 65],
      [3, 70],
      [4, 80],
      [5, 120],
    ] as const) {
      await seen(POSTING, n, before(days * DAY_MS));
    }

    expect(await cleanup(2).purge()).toBe(2);
    expect(await remembered()).toEqual([
      `${POSTING} 0001`,
      `${POSTING} 0002`,
      `${POSTING} 0003`,
    ]);
    expect(await cleanup(2).purge()).toBe(2);
    expect(await cleanup(2).purge()).toBe(1);
    expect(await cleanup(2).purge()).toBe(0);
  });

  it.failing(
    'skips an event another cleanup holds, without waiting for it',
    async () => {
      await seen(POSTING, 1, before(90 * DAY_MS));
      await seen(POSTING, 2, before(70 * DAY_MS));
      // Another worker's cleanup has taken the earliest one, and not finished.
      await schema.admin.query('begin');
      await schema.admin.query(
        `select event_id from ${schema.name}.inbox where event_id = $1 for update`,
        [eventId(1)],
      );
      try {
        const started = Date.now();
        expect(await cleanup().purge()).toBe(1);
        expect(Date.now() - started).toBeLessThan(2_000);
      } finally {
        await schema.admin.query('rollback');
      }
      expect(await remembered()).toEqual([`${POSTING} 0001`]);
    },
  );

  it.failing(
    'leaves a remembered event a duplicate; one forgotten is applied again, as ADR 0078 accepts',
    async () => {
      const inbox = createInbox({ table: schema.tables.inbox });
      await seen(POSTING, 1, before(RETENTION_MS));
      await seen(POSTING, 2, before(RETENTION_MS - DAY_MS));
      await cleanup().purge();

      const deliver = (n: number) =>
        withSystemTransaction(database, (transaction) =>
          inbox.once(
            transaction,
            { consumer: POSTING, eventId: eventId(n) },
            async () => 'applied',
          ),
        );
      expect(await deliver(2)).toEqual({ duplicate: true });
      expect(await deliver(1)).toEqual({ duplicate: false, result: 'applied' });
    },
  );
});
