import type { Database } from '@hk/platform/db';
import { DomainError, type Clock } from '@hk/platform/universal';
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

export const INBOX_CLEANUP_ERRORS = {
  /** Placeholder until the implementation (tests first, ADR 0078). */
  NOT_IMPLEMENTED: 'INBOX_CLEANUP_NOT_IMPLEMENTED',
} as const;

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
  _options: InboxCleanupOptions,
): InboxCleanup => ({
  purge: async () => {
    throw new DomainError(
      INBOX_CLEANUP_ERRORS.NOT_IMPLEMENTED,
      'The inbox cleanup is not built yet.',
      { kind: 'invariant' },
    );
  },
});
