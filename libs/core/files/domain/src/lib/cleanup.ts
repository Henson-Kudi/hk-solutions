/**
 * What can be left behind by a file whose upload or removal did not finish,
 * and how long core waits before clearing it up (ADR 0074). Decided by
 * Henson on 2026-12-05.
 */
export const FILE_CLEANUP_RULES = {
  /**
   * A record still pending this long after its upload began is abandoned.
   * The largest upload accepted (50 MB) takes minutes, so a sweep can never
   * catch one that is still on its way.
   */
  abandonedUploadSeconds: 24 * 60 * 60,
  /**
   * The bytes of a removed file are removed straight after its record. This
   * is how long the sweep leaves them to that, before doing it itself.
   */
  removalGraceSeconds: 60 * 60,
  /** When a clean-up fails, how long before it is tried again. */
  retrySeconds: 60 * 60,
  /**
   * How long one worker holds a clean-up it took before another may take
   * it: far longer than one clean-up takes.
   */
  leaseSeconds: 10 * 60,
} as const;

/**
 * Why a file may need clearing up:
 * - "upload": its upload began and may never finish; its record and any
 *   bytes go if it is still pending when due;
 * - "removal": its record is gone or deleted; its bytes go.
 */
export type FileCleanupReason = 'upload' | 'removal';

export const FILE_CLEANUP_REASONS: readonly FileCleanupReason[] = [
  'upload',
  'removal',
];

/**
 * One file to look at again. It only says where to look: the business's
 * own record decides what is done.
 */
export interface FileCleanup {
  fileId: string;
  tenantId: string;
  businessId: string;
  reason: FileCleanupReason;
  /** When to look at it, as an ISO instant. */
  dueAt: string;
  /** How many times clearing it up has failed. */
  attempts: number;
}
