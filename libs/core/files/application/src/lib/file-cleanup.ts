import {
  FILE_CLEANUP_RULES,
  objectKeyFor,
  type FileCleanup,
  type FileScope,
} from '@hk/core/files/domain';
import { DomainError, type Clock } from '@hk/platform/universal';
import type {
  FileCleanups,
  FileRecords,
  FileStorage,
  UnitOfWork,
} from './ports';

export const FILE_CLEANUP_INCOMPLETE = 'FILE_CLEANUP_INCOMPLETE';

export interface FileCleanupOptions {
  storage: FileStorage;
  records: FileRecords;
  cleanups: FileCleanups;
  unitOfWork: UnitOfWork;
  clock: Clock;
  /** Clean-ups taken per call. Defaults to 100: each may call the store. */
  batchSize?: number;
}

/** One kind of clean-up for core's worker (ADR 0073), in its shape. */
export interface FileCleanupJob {
  name: string;
  batchSize: number;
  /**
   * Settles up to `batchSize` due clean-ups and returns how many it took.
   * If any failed, each is tried again later, and the call rejects with
   * FILE_CLEANUP_INCOMPLETE once the others are settled.
   */
  purge(): Promise<number>;
}

const secondsAfter = (instant: Date, seconds: number): string =>
  new Date(instant.getTime() + seconds * 1000).toISOString();

/**
 * Clears up after uploads that never ended and removals whose bytes stayed
 * (ADR 0074). Not a use case anyone calls: core's worker runs it.
 *
 * The note only says where to look. For each one it opens that business
 * and reads the file's own record, which decides:
 * - a stored file is never touched: the note is dropped;
 * - a pending record past its time is discarded first, so an upload that
 *   somehow still ends fails then, cleanly, rather than leaving a record
 *   with no bytes; its bytes are then removed;
 * - the bytes of a deleted or missing record are removed.
 * The bytes are removed outside any transaction, and the note is dropped
 * only once they are gone.
 */
export const createFileCleanup = (
  options: FileCleanupOptions,
): FileCleanupJob => {
  const { storage, records, cleanups, unitOfWork, clock } = options;
  const batchSize = options.batchSize ?? 100;

  const settle = async (
    cleanup: FileCleanup,
    leaseUntil: string,
  ): Promise<void> => {
    const scope: FileScope = {
      tenantId: cleanup.tenantId,
      businessId: cleanup.businessId,
    };
    const id = cleanup.fileId;

    // In the business: what its record says, and what that leaves to do.
    const next = await unitOfWork.run(
      scope,
      async (): Promise<'nothing' | 'remove-bytes'> => {
        const record = await records.find(scope, id);
        if (record?.status === 'stored') {
          await cleanups.cancel(scope, id);
          return 'nothing';
        }
        if (record?.status === 'pending') {
          if (cleanup.reason !== 'upload') {
            // Not this note's to decide: watch it as an upload again.
            await cleanups.schedule(scope, {
              fileId: id,
              reason: 'upload',
              dueAt: secondsAfter(
                new Date(record.createdAt),
                FILE_CLEANUP_RULES.abandonedUploadSeconds,
              ),
            });
            return 'nothing';
          }
          await records.discardPending(scope, id);
          await cleanups.schedule(scope, {
            fileId: id,
            reason: 'removal',
            // Still this worker's until its lease ends.
            dueAt: leaseUntil,
          });
        }
        return 'remove-bytes';
      },
    );
    if (next === 'nothing') {
      return;
    }

    // The key is the one every file of the business has; it does not need
    // the record, which may be gone.
    await storage.delete(objectKeyFor(scope, id));
    await unitOfWork.run(scope, () => cleanups.cancel(scope, id));
  };

  return {
    name: 'orphaned files',
    batchSize,
    purge: async () => {
      const now = clock.now();
      const leaseUntil = secondsAfter(now, FILE_CLEANUP_RULES.leaseSeconds);
      const due = await cleanups.claimDue(
        now.toISOString(),
        batchSize,
        leaseUntil,
      );
      let failed = 0;
      let firstError: unknown;
      for (const cleanup of due) {
        try {
          await settle(cleanup, leaseUntil);
        } catch (error) {
          failed += 1;
          firstError ??= error;
          await cleanups
            .retryAt(
              cleanup.fileId,
              secondsAfter(now, FILE_CLEANUP_RULES.retrySeconds),
            )
            .catch(() => undefined);
        }
      }
      if (failed > 0) {
        throw new DomainError(
          FILE_CLEANUP_INCOMPLETE,
          'Some files could not be cleared up. They are tried again later.',
          {
            kind: 'invariant',
            details: { failed, taken: due.length },
            cause: firstError,
          },
        );
      }
      return due.length;
    },
  };
};
