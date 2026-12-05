import {
  AUDIT_CHECK_ERRORS,
  type AuditEvent,
  type AuditScope,
  type ChainProblem,
  type SavedHead,
  type Sha256,
} from '@hk/core/audit/domain';
import { DomainError, type Clock } from '@hk/platform/universal';

/**
 * The chains there are to check, from the database: every business that has
 * recorded an audit event, and every account that has one. A page at a
 * time, ordered by tenant id, then business id (an account's chain is filed
 * under ACCOUNT_AUDIT_TENANT_ID with the user's id), after `after`.
 */
export interface ChainDirectory {
  list(after: AuditScope | null, limit: number): Promise<AuditScope[]>;
}

/**
 * Where heads are saved: outside the database, write-once (ADR 0075). In
 * production, an S3 bucket with Object Lock in compliance mode.
 */
export interface HeadVault {
  /**
   * Resolves when what is saved can no longer be changed or deleted, and
   * rejects with AUDIT_HEADS_NOT_WRITE_ONCE otherwise.
   */
  assertWriteOnce(): Promise<void>;
  /** The chain's most recently saved head, or null. */
  latest(scope: AuditScope): Promise<SavedHead | null>;
  /** Saves a head. One saved before is kept, never replaced. */
  save(head: SavedHead): Promise<void>;
  /**
   * The chains that have a saved head, in ChainDirectory's order, after
   * `after`. So a chain whose rows are all gone is still checked.
   */
  list(after: AuditScope | null, limit: number): Promise<AuditScope[]>;
}

/**
 * Reads a chain's events, in order, after a sequence, as AuditStore.read
 * does, each read in the transaction its chain needs: the business's for a
 * business, the system's for an account.
 */
export interface ChainReader {
  read(
    scope: AuditScope,
    query: { afterSequence: number; limit: number },
  ): Promise<AuditEvent[]>;
}

export interface AuditChainCheckOptions {
  directory: ChainDirectory;
  vault: HeadVault;
  reader: ChainReader;
  sha256: Sha256;
  clock: Clock;
  /** Events read at a time. Defaults to 500. */
  pageSize?: number;
  /** Chains listed at a time. Defaults to 100. */
  listSize?: number;
}

/** A chain that could not be checked, such as when its read failed. */
export interface ChainCheckFailure {
  readonly scope: AuditScope;
  readonly error: unknown;
}

export interface ChainCheckReport {
  /** How many chains were looked at. */
  readonly chains: number;
  /** How many of them were read again from their first event. */
  readonly reread: number;
  /** How many new heads were saved. */
  readonly saved: number;
  /** The chains found broken. Their heads are not saved. */
  readonly problems: readonly ChainProblem[];
  /** The chains that could not be checked. Tried again on the next run. */
  readonly failures: readonly ChainCheckFailure[];
}

export interface AuditChainCheck {
  readonly name: 'audit chains';
  /**
   * Checks every chain once, from its saved head (from its first event on
   * its re-read day), and saves the head of each intact chain that moved.
   * Rejects with AUDIT_HEADS_NOT_WRITE_ONCE, having checked nothing, when
   * the vault is not write-once. A broken or unreadable chain does not stop
   * the others.
   */
  run(): Promise<ChainCheckReport>;
}

/**
 * Core's worker runs this once a day (ADR 0075). Not a use case anyone
 * calls. Not built yet: the failure-path tests come first.
 */
export const createAuditChainCheck = (
  _options: AuditChainCheckOptions,
): AuditChainCheck => ({
  name: 'audit chains',
  run: async () => {
    throw new DomainError(
      AUDIT_CHECK_ERRORS.NOT_IMPLEMENTED,
      'Checking the audit chains is not built yet.',
      { kind: 'invariant' },
    );
  },
});
