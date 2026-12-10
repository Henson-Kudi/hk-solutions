import type { Database } from '@hk/platform/db';
import { systemClock, type Clock } from '@hk/platform/universal';
import { and, asc, inArray, isNotNull, lte } from 'drizzle-orm';
import type { OutboxTable } from './outbox';

/**
 * A safety net (ADR 0078). The tests in cleanup.spec.ts were written and
 * reviewed before this implementation, and are not to be changed to make
 * code pass. Changes here need Henson's line-by-line review.
 */

/**
 * How long a published event is kept, in days, before it is deleted
 * (ADR 0078). Long enough to notice a broken consumer and replay what it
 * missed. An event not yet published is never deleted.
 */
export const OUTBOX_RETENTION_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1_000;

export interface OutboxCleanupOptions {
  database: Database;
  table: OutboxTable;
  /** Defaults to the system clock. */
  clock?: Clock;
  /** Rows deleted per call, so one call never holds a long lock. Defaults to 1000. */
  batchSize?: number;
}

export interface OutboxCleanup {
  /**
   * Deletes the events published `OUTBOX_RETENTION_DAYS` ago or longer,
   * the earliest published first, up to the batch size, and returns how
   * many it deleted. Call it again while it returns a full batch.
   *
   * An event not yet published is never deleted, however old. Rows another
   * cleanup is deleting at the same moment are skipped, not waited for.
   */
  purge(): Promise<number>;
}

export const createOutboxCleanup = (
  options: OutboxCleanupOptions,
): OutboxCleanup => {
  const { database, table } = options;
  const clock = options.clock ?? systemClock;
  const batchSize = options.batchSize ?? 1_000;
  return {
    purge: async () => {
      const cutoff = new Date(
        clock.now().getTime() - OUTBOX_RETENTION_DAYS * DAY_MS,
      );
      // One statement. The inner query picks the batch and locks it,
      // skipping rows another cleanup already holds; an event not yet
      // published has no published_at, and is never picked.
      const batch = database.drizzle
        .select({ id: table.id })
        .from(table)
        .where(
          and(isNotNull(table.publishedAt), lte(table.publishedAt, cutoff)),
        )
        .orderBy(asc(table.publishedAt), asc(table.id))
        .limit(batchSize)
        .for('update', { skipLocked: true });
      const deleted = await database.drizzle
        .delete(table)
        .where(inArray(table.id, batch))
        .returning({ id: table.id });
      return deleted.length;
    },
  };
};
