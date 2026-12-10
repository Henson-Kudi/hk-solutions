import type { Database } from '@hk/platform/db';
import { DomainError, type Clock } from '@hk/platform/universal';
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

export const OUTBOX_CLEANUP_ERRORS = {
  /** Placeholder until the implementation (tests first, ADR 0078). */
  NOT_IMPLEMENTED: 'OUTBOX_CLEANUP_NOT_IMPLEMENTED',
} as const;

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
  _options: OutboxCleanupOptions,
): OutboxCleanup => ({
  purge: async () => {
    throw new DomainError(
      OUTBOX_CLEANUP_ERRORS.NOT_IMPLEMENTED,
      'The outbox cleanup is not built yet.',
      { kind: 'invariant' },
    );
  },
});
