import {
  AUTHENTICATOR_RULES,
  IDENTITY_RETENTION,
  SESSION_RULES,
} from '@hk/core/identity/domain';
import type { Database } from '@hk/platform/db';
import { systemClock, type Clock } from '@hk/platform/universal';
import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  notExists,
  or,
  sql,
} from 'drizzle-orm';
import type { IdentityTables } from './schema';

/**
 * One kind of row core's worker deletes once nothing needs it (ADR 0073).
 * `purge()` deletes up to `batchSize` rows, oldest first, and returns how
 * many it deleted: call it again while it returns a full batch.
 */
export interface IdentityCleanupJob {
  name: string;
  batchSize: number;
  purge(): Promise<number>;
}

export interface IdentityCleanupOptions {
  database: Database;
  tables: Pick<
    IdentityTables,
    | 'otpChallenges'
    | 'passkeyChallenges'
    | 'sessions'
    | 'sessionTokenPairs'
    | 'stepUpStarts'
    | 'authenticators'
    | 'backupCodes'
    | 'pendingSignIns'
    | 'recoveryRequests'
    | 'identifierChanges'
  >;
  /** Defaults to the system clock. */
  clock?: Clock;
  /** Codes, challenges and pairs deleted per call. Defaults to 1000. */
  batchSize?: number;
  /**
   * Sessions deleted per call. Defaults to 100: each takes its pairs with
   * it, and a session used for months has thousands.
   */
  sessionBatchSize?: number;
}

const before = (now: Date, seconds: number): Date =>
  new Date(now.getTime() - seconds * 1000);

/**
 * The jobs that clear identity's tables of what can no longer be used:
 * expired codes, passkey challenges, step-ups and pending sign-ins,
 * authenticator setups never finished, replaced token pairs, ended
 * sessions, and recoveries and changes of phone number or email a year
 * old. How long each is kept is IDENTITY_RETENTION.
 *
 * Each call is one statement. Its inner query picks the batch and locks it,
 * skipping rows another run holds, so two workers never wait on each other.
 * The tables are not tenant-scoped (see schema.ts), so no business is set.
 */
export const createPgIdentityCleanup = (
  options: IdentityCleanupOptions,
): IdentityCleanupJob[] => {
  const { database } = options;
  const {
    otpChallenges,
    passkeyChallenges,
    sessions,
    sessionTokenPairs,
    stepUpStarts,
    authenticators,
    backupCodes,
    pendingSignIns,
    recoveryRequests,
    identifierChanges,
  } = options.tables;
  const clock = options.clock ?? systemClock;
  const batchSize = options.batchSize ?? 1_000;
  const sessionBatchSize = options.sessionBatchSize ?? 100;
  const db = database.drizzle;

  const expiredCodes: IdentityCleanupJob = {
    name: 'expired one-time codes',
    batchSize,
    purge: async () => {
      const cutoff = before(
        clock.now(),
        IDENTITY_RETENTION.codeSecondsAfterExpiry,
      );
      const batch = db
        .select({ id: otpChallenges.id })
        .from(otpChallenges)
        .where(lte(otpChallenges.expiresAt, cutoff))
        .orderBy(asc(otpChallenges.expiresAt), asc(otpChallenges.id))
        .limit(batchSize)
        .for('update', { skipLocked: true });
      const deleted = await db
        .delete(otpChallenges)
        .where(inArray(otpChallenges.id, batch))
        .returning({ id: otpChallenges.id });
      return deleted.length;
    },
  };

  const expiredPasskeyChallenges: IdentityCleanupJob = {
    name: 'expired passkey challenges',
    batchSize,
    purge: async () => {
      const cutoff = before(
        clock.now(),
        IDENTITY_RETENTION.passkeyChallengeSecondsAfterExpiry,
      );
      const batch = db
        .select({ id: passkeyChallenges.id })
        .from(passkeyChallenges)
        .where(lte(passkeyChallenges.expiresAt, cutoff))
        .orderBy(asc(passkeyChallenges.expiresAt), asc(passkeyChallenges.id))
        .limit(batchSize)
        .for('update', { skipLocked: true });
      const deleted = await db
        .delete(passkeyChallenges)
        .where(inArray(passkeyChallenges.id, batch))
        .returning({ id: passkeyChallenges.id });
      return deleted.length;
    },
  };

  const expiredStepUps: IdentityCleanupJob = {
    name: 'expired step-ups',
    batchSize,
    purge: async () => {
      const cutoff = before(
        clock.now(),
        IDENTITY_RETENTION.stepUpStartSecondsAfterExpiry,
      );
      const batch = db
        .select({ id: stepUpStarts.id })
        .from(stepUpStarts)
        .where(lte(stepUpStarts.expiresAt, cutoff))
        .orderBy(asc(stepUpStarts.expiresAt), asc(stepUpStarts.id))
        .limit(batchSize)
        .for('update', { skipLocked: true });
      const deleted = await db
        .delete(stepUpStarts)
        .where(inArray(stepUpStarts.id, batch))
        .returning({ id: stepUpStarts.id });
      return deleted.length;
    },
  };

  // An authenticator, or new backup codes, never turned on (ADR 0087). A
  // set of backup codes is pending for as long as an authenticator is.
  const abandonedSetups: IdentityCleanupJob = {
    name: 'abandoned authenticator setups',
    batchSize,
    purge: async () => {
      const cutoff = before(
        clock.now(),
        IDENTITY_RETENTION.abandonedSetupSecondsAfterExpiry,
      );
      const setups = db
        .select({ userId: authenticators.userId })
        .from(authenticators)
        .where(
          and(
            eq(authenticators.status, 'pending'),
            lte(authenticators.expiresAt, cutoff),
          ),
        )
        .orderBy(asc(authenticators.expiresAt), asc(authenticators.userId))
        .limit(batchSize)
        .for('update', { skipLocked: true });
      const deletedSetups = await db
        .delete(authenticators)
        .where(inArray(authenticators.userId, setups))
        .returning({ userId: authenticators.userId });

      const createdBy = before(cutoff, AUTHENTICATOR_RULES.pendingTtlSeconds);
      const codes = db
        .select({ userId: backupCodes.userId, codeHash: backupCodes.codeHash })
        .from(backupCodes)
        .where(
          and(
            eq(backupCodes.codeSet, 'pending'),
            lte(backupCodes.createdAt, createdBy),
          ),
        )
        .orderBy(asc(backupCodes.createdAt))
        .limit(batchSize)
        .for('update', { skipLocked: true });
      const deletedCodes = await db
        .delete(backupCodes)
        .where(
          and(
            eq(backupCodes.codeSet, 'pending'),
            sql`(${backupCodes.userId}, ${backupCodes.codeHash}) in ${codes}`,
          ),
        )
        .returning({ userId: backupCodes.userId });
      return deletedSetups.length + deletedCodes.length;
    },
  };

  // Sign-ins left waiting for their second step (ADR 0088).
  const expiredPendingSignIns: IdentityCleanupJob = {
    name: 'expired pending sign-ins',
    batchSize,
    purge: async () => {
      const cutoff = before(
        clock.now(),
        IDENTITY_RETENTION.pendingSignInSecondsAfterExpiry,
      );
      const batch = db
        .select({ id: pendingSignIns.id })
        .from(pendingSignIns)
        .where(lte(pendingSignIns.expiresAt, cutoff))
        .orderBy(asc(pendingSignIns.expiresAt), asc(pendingSignIns.id))
        .limit(batchSize)
        .for('update', { skipLocked: true });
      const deleted = await db
        .delete(pendingSignIns)
        .where(inArray(pendingSignIns.id, batch))
        .returning({ id: pendingSignIns.id });
      return deleted.length;
    },
  };

  // Recoveries a year after they started (ADR 0090), once over. One still
  // open then is long past its end: nobody completed or cancelled it.
  const oldRecoveries: IdentityCleanupJob = {
    name: 'old recoveries',
    batchSize,
    purge: async () => {
      const now = clock.now();
      const cutoff = before(now, IDENTITY_RETENTION.recoverySecondsAfterStart);
      const batch = db
        .select({ id: recoveryRequests.id })
        .from(recoveryRequests)
        .where(
          and(
            lte(recoveryRequests.startedAt, cutoff),
            or(
              ne(recoveryRequests.status, 'open'),
              lte(recoveryRequests.expiresAt, now),
            ),
          ),
        )
        .orderBy(asc(recoveryRequests.startedAt), asc(recoveryRequests.id))
        .limit(batchSize)
        .for('update', { skipLocked: true });
      const deleted = await db
        .delete(recoveryRequests)
        .where(inArray(recoveryRequests.id, batch))
        .returning({ id: recoveryRequests.id });
      return deleted.length;
    },
  };

  // Changes of phone number or email a year after they were made (ADR 0092).
  // Each settled long before: it binds for seven days.
  const oldIdentifierChanges: IdentityCleanupJob = {
    name: 'old identifier changes',
    batchSize,
    purge: async () => {
      const cutoff = before(
        clock.now(),
        IDENTITY_RETENTION.identifierChangeSecondsAfterMade,
      );
      const batch = db
        .select({ id: identifierChanges.id })
        .from(identifierChanges)
        .where(lte(identifierChanges.madeAt, cutoff))
        .orderBy(asc(identifierChanges.madeAt), asc(identifierChanges.id))
        .limit(batchSize)
        .for('update', { skipLocked: true });
      const deleted = await db
        .delete(identifierChanges)
        .where(inArray(identifierChanges.id, batch))
        .returning({ id: identifierChanges.id });
      return deleted.length;
    },
  };

  // Only pairs already replaced. A session's current pair goes with its
  // session, never before.
  const replacedPairs: IdentityCleanupJob = {
    name: 'replaced token pairs',
    batchSize,
    purge: async () => {
      const cutoff = before(
        clock.now(),
        IDENTITY_RETENTION.replacedPairSecondsAfterExpiry,
      );
      const batch = db
        .select({ id: sessionTokenPairs.id })
        .from(sessionTokenPairs)
        .where(
          and(
            isNotNull(sessionTokenPairs.rotatedAt),
            lte(sessionTokenPairs.refreshExpiresAt, cutoff),
          ),
        )
        .orderBy(
          asc(sessionTokenPairs.refreshExpiresAt),
          asc(sessionTokenPairs.id),
        )
        .limit(batchSize)
        .for('update', { skipLocked: true });
      const deleted = await db
        .delete(sessionTokenPairs)
        .where(inArray(sessionTokenPairs.id, batch))
        .returning({ id: sessionTokenPairs.id });
      return deleted.length;
    },
  };

  // A session's pairs are deleted with it (the foreign key cascades).
  const signedOutSessions: IdentityCleanupJob = {
    name: 'signed-out sessions',
    batchSize: sessionBatchSize,
    purge: async () => {
      const cutoff = before(
        clock.now(),
        IDENTITY_RETENTION.endedSessionSeconds,
      );
      const batch = db
        .select({ id: sessions.id })
        .from(sessions)
        .where(
          and(isNotNull(sessions.revokedAt), lte(sessions.revokedAt, cutoff)),
        )
        .orderBy(asc(sessions.revokedAt), asc(sessions.id))
        .limit(sessionBatchSize)
        .for('update', { skipLocked: true });
      const deleted = await db
        .delete(sessions)
        .where(inArray(sessions.id, batch))
        .returning({ id: sessions.id });
      return deleted.length;
    },
  };

  // Unused for longer than a refresh token lives, it ended then. It is kept
  // as long as a signed-out one after that. A session with a refresh token
  // still inside that time is never taken, whatever its last use says.
  const unusedSessions: IdentityCleanupJob = {
    name: 'unused sessions',
    batchSize: sessionBatchSize,
    purge: async () => {
      const now = clock.now();
      const ended = before(now, IDENTITY_RETENTION.endedSessionSeconds);
      const lastUsed = before(
        now,
        SESSION_RULES.refreshTtlSeconds +
          IDENTITY_RETENTION.endedSessionSeconds,
      );
      const batch = db
        .select({ id: sessions.id })
        .from(sessions)
        .where(
          and(
            isNull(sessions.revokedAt),
            lte(sessions.lastUsedAt, lastUsed),
            notExists(
              db
                .select({ one: sql`1` })
                .from(sessionTokenPairs)
                .where(
                  and(
                    eq(sessionTokenPairs.sessionId, sessions.id),
                    gt(sessionTokenPairs.refreshExpiresAt, ended),
                  ),
                ),
            ),
          ),
        )
        .orderBy(asc(sessions.lastUsedAt), asc(sessions.id))
        .limit(sessionBatchSize)
        .for('update', { skipLocked: true });
      const deleted = await db
        .delete(sessions)
        .where(inArray(sessions.id, batch))
        .returning({ id: sessions.id });
      return deleted.length;
    },
  };

  return [
    expiredCodes,
    expiredPasskeyChallenges,
    expiredStepUps,
    abandonedSetups,
    expiredPendingSignIns,
    oldRecoveries,
    oldIdentifierChanges,
    replacedPairs,
    signedOutSessions,
    unusedSessions,
  ];
};
