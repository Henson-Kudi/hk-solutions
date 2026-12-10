import {
  isFullRereadDay,
  verifyChain,
  type ChainBreak,
  type ChainHead,
  type AuditEvent,
  type AuditScope,
  type ChainProblem,
  type SavedHead,
  type Sha256,
} from '@hk/core/audit/domain';
import type { Clock } from '@hk/platform/universal';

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
   *
   * With a signal, it stops before the next chain once the signal is
   * aborted, and returns what it found so far; a chain not reached is
   * checked on the next run.
   */
  run(options?: { signal?: StopSignal }): Promise<ChainCheckReport>;
}

/**
 * Says when to stop. An AbortController's signal is one; this layer names
 * only what it reads, as it also runs where AbortSignal is not declared.
 */
export interface StopSignal {
  readonly aborted: boolean;
}

/**
 * ChainDirectory's and HeadVault's order: by tenant id, then business id,
 * compared as PostgreSQL compares uuids (character by character).
 */
export const compareChains = (a: AuditScope, b: AuditScope): number => {
  const left = `${a.tenantId}/${a.businessId}`;
  const right = `${b.tenantId}/${b.businessId}`;
  return left < right ? -1 : left > right ? 1 : 0;
};

type Outcome =
  | { ok: true; head: ChainHead | null }
  | { ok: false; reason: ChainBreak | 'missing'; brokenAt: number };

/**
 * Checks every audit chain against its saved head (ADR 0075). Core's worker
 * runs it once a day; not a use case anyone calls.
 *
 * For each chain, in the directory's order merged with the vault's:
 * - with no saved head yet, or on its re-read day, it is read from its
 *   first event, and must pass through the saved head unchanged;
 * - otherwise the event at the saved head must still be there, with the
 *   same hash and content, and every event after it is checked.
 * An intact chain that moved has its new head saved; a broken one never.
 * Each chain is read a page at a time, and nothing is held between chains.
 */
export const createAuditChainCheck = (
  options: AuditChainCheckOptions,
): AuditChainCheck => {
  const { directory, vault, reader, sha256, clock } = options;
  const pageSize = options.pageSize ?? 500;
  const listSize = options.listSize ?? 100;

  /**
   * One chain at a time from a list that is read a page at a time. A plain
   * cursor rather than an async generator: this layer also runs on Hermes,
   * which has none.
   */
  const cursor = (
    list: (after: AuditScope | null, limit: number) => Promise<AuditScope[]>,
  ): (() => Promise<AuditScope | undefined>) => {
    let page: AuditScope[] = [];
    let index = 0;
    let after: AuditScope | null = null;
    let last = false;
    return async () => {
      if (index < page.length) return page[index++];
      if (last) return undefined;
      page = await list(after, listSize);
      index = 0;
      last = page.length < listSize;
      if (page.length === 0) return undefined;
      after = page[page.length - 1] as AuditScope;
      return page[index++];
    };
  };

  /**
   * Every chain, once, in order: the database's and the vault's, merged.
   * Each call gives the next one, or undefined at the end.
   */
  const chains = (): (() => Promise<AuditScope | undefined>) => {
    const fromDirectory = cursor((after, limit) =>
      directory.list(after, limit),
    );
    const fromVault = cursor((after, limit) => vault.list(after, limit));
    let x: Promise<AuditScope | undefined> | undefined;
    let y: Promise<AuditScope | undefined> | undefined;
    return async () => {
      const a = await (x ??= fromDirectory());
      const b = await (y ??= fromVault());
      if (a === undefined && b === undefined) return undefined;
      const order =
        a === undefined ? 1 : b === undefined ? -1 : compareChains(a, b);
      if (order <= 0) x = undefined;
      if (order >= 0) y = undefined;
      return order <= 0 ? a : b;
    };
  };

  /** Verifies pages of events after `head`, to the end of the chain. */
  const verifyOnwards = async (
    scope: AuditScope,
    start: ChainHead | null,
    saved: SavedHead | null,
  ): Promise<Outcome> => {
    let head = start;
    for (;;) {
      const page = await reader.read(scope, {
        afterSequence: head?.sequence ?? 0,
        limit: pageSize,
      });
      const result = verifyChain(scope, page, sha256, { after: head });
      if (!result.ok) {
        return { ok: false, reason: result.reason, brokenAt: result.brokenAt };
      }
      // Passing through the saved head, it must be the same event.
      if (saved) {
        const there = page.find((event) => event.sequence === saved.sequence);
        if (there && there.hash !== saved.hash) {
          return { ok: false, reason: 'head', brokenAt: saved.sequence };
        }
      }
      head = result.head ?? head;
      if (page.length < pageSize) break;
    }
    if (saved && (head === null || head.sequence < saved.sequence)) {
      return head === null
        ? { ok: false, reason: 'missing', brokenAt: saved.sequence }
        : { ok: false, reason: 'head', brokenAt: saved.sequence };
    }
    return { ok: true, head };
  };

  const fromSavedHead = async (
    scope: AuditScope,
    saved: SavedHead,
  ): Promise<Outcome> => {
    const [first] = await reader.read(scope, {
      afterSequence: saved.sequence - 1,
      limit: 1,
    });
    if (!first) {
      const any = await reader.read(scope, { afterSequence: 0, limit: 1 });
      return {
        ok: false,
        reason: any.length === 0 ? 'missing' : 'head',
        brokenAt: saved.sequence,
      };
    }
    if (first.sequence !== saved.sequence || first.hash !== saved.hash) {
      return { ok: false, reason: 'head', brokenAt: saved.sequence };
    }
    // The saved event's own content, against its link to the one before.
    const itself = verifyChain(scope, [first], sha256, {
      after: { sequence: saved.sequence - 1, hash: first.previousHash },
    });
    if (!itself.ok) {
      return { ok: false, reason: itself.reason, brokenAt: itself.brokenAt };
    }
    return verifyOnwards(
      scope,
      { sequence: saved.sequence, hash: saved.hash },
      null,
    );
  };

  return {
    name: 'audit chains',
    run: async (runOptions) => {
      await vault.assertWriteOnce();
      const now = clock.now();
      let count = 0;
      let reread = 0;
      let savedCount = 0;
      const problems: ChainProblem[] = [];
      const failures: ChainCheckFailure[] = [];
      const next = chains();
      for (;;) {
        if (runOptions?.signal?.aborted) break;
        const scope = await next();
        if (scope === undefined) break;
        count += 1;
        try {
          const saved = await vault.latest(scope);
          const full = saved === null || isFullRereadDay(scope, now);
          if (full) reread += 1;
          const outcome = full
            ? await verifyOnwards(scope, null, saved)
            : await fromSavedHead(scope, saved);
          if (!outcome.ok) {
            problems.push({
              scope,
              reason: outcome.reason,
              brokenAt: outcome.brokenAt,
            });
            continue;
          }
          const head = outcome.head;
          if (
            head &&
            (saved === null ||
              saved.sequence !== head.sequence ||
              saved.hash !== head.hash)
          ) {
            await vault.save({ scope, ...head, savedAt: now.toISOString() });
            savedCount += 1;
          }
        } catch (error) {
          failures.push({ scope, error });
        }
      }
      return { chains: count, reread, saved: savedCount, problems, failures };
    },
  };
};
