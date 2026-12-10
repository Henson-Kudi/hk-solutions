import type { Database } from '@hk/platform/db';
import { systemClock, type Clock } from '@hk/platform/universal';
import { sql } from 'drizzle-orm';
import type { InboxTable } from './inbox';

/**
 * A safety net (ADR 0078). The tests in cleanup.spec.ts were written and
 * reviewed before this implementation, and are not to be changed to make
 * code pass. Changes here need Henson's line-by-line review.
 */

/**
 * How long a consumer remembers an event it applied, in days (ADR 0078):
 * twice the outbox's retention, so a replay of the oldest event an outbox
 * still holds is recognised as a duplicate. Once forgotten, the same event
 * delivered again is applied again.
 */
export const INBOX_RETENTION_DAYS = 60;

const DAY_MS = 24 * 60 * 60 * 1_000;

export interface InboxCleanupOptions {
  database: Database;
  table: InboxTable;
  /** Defaults to the system clock. */
  clock?: Clock;
  /** Rows deleted per call, so one call never holds a long lock. Defaults to 1000. */
  batchSize?: number;
}

export interface InboxCleanup {
  /**
   * Deletes what consumers remember of events that arrived
   * `INBOX_RETENTION_DAYS` ago or longer, the earliest first, up to the
   * batch size, and returns how many it deleted. Call it again while it
   * returns a full batch. Rows another cleanup is deleting at the same
   * moment are skipped, not waited for.
   */
  purge(): Promise<number>;
}

export const createInboxCleanup = (
  options: InboxCleanupOptions,
): InboxCleanup => {
  const { database, table } = options;
  const clock = options.clock ?? systemClock;
  const batchSize = options.batchSize ?? 1_000;
  return {
    purge: async () => {
      const cutoff = new Date(
        clock.now().getTime() - INBOX_RETENTION_DAYS * DAY_MS,
      );
      // One statement. The CTE picks the batch and locks it, skipping rows
      // another cleanup already holds. The key is (consumer, event_id).
      const result = await database.drizzle.execute(sql`
        with batch as (
          select ${table.consumer} as consumer, ${table.eventId} as event_id
          from ${table}
          where ${table.receivedAt} <= ${cutoff.toISOString()}::timestamptz
          order by ${table.receivedAt}, ${table.consumer}, ${table.eventId}
          limit ${batchSize}
          for update skip locked
        )
        delete from ${table}
        using batch
        where ${table.consumer} = batch.consumer and ${table.eventId} = batch.event_id
        returning 1`);
      return result.rows.length;
    },
  };
};
