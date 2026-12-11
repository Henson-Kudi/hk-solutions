import type { Identifier } from './identifier';

/**
 * Tier 2 recovery (ADR 0087, ADR 0090): for a person who can no longer
 * prove it is them with a strong factor (a passkey, the authenticator app or
 * a backup code) but still holds a verified phone number or email.
 *
 * They start it with a code sent there. Then they wait, and every phone
 * number, email and session of theirs is told and can cancel it. After the
 * wait, a fresh code to the same phone number or email completes it: the
 * authenticator, the backup codes and every passkey are removed. The delay
 * is the protection: someone who took the mailbox still has to get past the
 * real person noticing.
 */
export const RECOVERY_RULES = {
  /** The wait before it can be completed. */
  waitSeconds: 72 * 60 * 60,
  /** The wait for a person who owns a business that is open. */
  ownerWaitSeconds: 7 * 24 * 60 * 60,
  /**
   * How long it can be completed once the wait is over. After that it
   * expires, so that a recovery nobody finished does not stay ready for
   * months (ADR 0090).
   */
  completeWithinSeconds: 7 * 24 * 60 * 60,
  /** After a cancel, how long before another can start. */
  restartBlockSeconds: 24 * 60 * 60,
  /** A second recovery started within this window raises an extra alert. */
  repeatWindowSeconds: 90 * 24 * 60 * 60,
} as const;

export const RECOVERY_STATUSES = [
  /** Started: waiting, or ready to complete, until it expires. */
  'open',
  'cancelled',
  'completed',
  /** Not completed in time. */
  'expired',
] as const;
export type RecoveryStatus = (typeof RECOVERY_STATUSES)[number];

/** Who cancelled a recovery. */
export const RECOVERY_CANCELLERS = [
  /** The link in a notice, which anyone holding the message may use. */
  'link',
  /** A session of the person. */
  'session',
  /** A sign-in with a strong factor: the person evidently has one. */
  'sign_in',
] as const;
export type RecoveryCanceller = (typeof RECOVERY_CANCELLERS)[number];

export interface RecoveryRequest {
  id: string;
  userId: string;
  /** The phone number or email it was started with; only it completes it. */
  identifier: Identifier;
  /** A hash of the token in the notices' cancel link. Never the token. */
  cancelTokenHash: string;
  status: RecoveryStatus;
  /** ISO 8601 instants. */
  startedAt: string;
  /** When it can be completed. */
  readyAt: string;
  /** When it can no longer be completed. */
  expiresAt: string;
  /** When it was cancelled, completed or marked expired. Null while open. */
  endedAt: string | null;
  /** Who cancelled it. Null unless cancelled. */
  cancelledBy: RecoveryCanceller | null;
}

const plus = (at: Date, seconds: number): Date =>
  new Date(at.getTime() + seconds * 1000);

/** When a recovery started at `now` can be completed, and until when. */
export const recoveryTimes = (
  now: Date,
  ownsOpenBusiness: boolean,
): { readyAt: string; expiresAt: string } => {
  const ready = plus(
    now,
    ownsOpenBusiness
      ? RECOVERY_RULES.ownerWaitSeconds
      : RECOVERY_RULES.waitSeconds,
  );
  return {
    readyAt: ready.toISOString(),
    expiresAt: plus(ready, RECOVERY_RULES.completeWithinSeconds).toISOString(),
  };
};

export type RecoveryVerdict =
  /** Open, before its wait is over. */
  | 'waiting'
  /** Open, and can be completed now. */
  | 'ready'
  /** Open, but not completed in time. */
  | 'expired'
  /** Cancelled, completed or marked expired. */
  | 'ended';

/** Where a recovery stands at `now`. */
export const judgeRecovery = (
  recovery: RecoveryRequest,
  now: Date,
): RecoveryVerdict => {
  if (recovery.status !== 'open') return 'ended';
  const at = now.toISOString();
  if (at >= recovery.expiresAt) return 'expired';
  if (at < recovery.readyAt) return 'waiting';
  return 'ready';
};

export type RecoveryStartVerdict =
  | { allowed: true }
  /** One is open already: one per person. */
  | { allowed: false; reason: 'open'; readyAt: string }
  /** One was cancelled less than a day ago. */
  | { allowed: false; reason: 'blocked'; retryAfterSeconds: number };

/**
 * Whether a person may start a recovery at `now`, given the one still open
 * (if any) and when one was last cancelled (if ever).
 */
export const judgeRecoveryStart = (input: {
  open: RecoveryRequest | null;
  lastCancelledAt: string | null;
  now: Date;
}): RecoveryStartVerdict => {
  const { open, lastCancelledAt, now } = input;
  if (open) {
    const verdict = judgeRecovery(open, now);
    if (verdict === 'waiting' || verdict === 'ready') {
      return { allowed: false, reason: 'open', readyAt: open.readyAt };
    }
  }
  if (lastCancelledAt) {
    const until = plus(
      new Date(lastCancelledAt),
      RECOVERY_RULES.restartBlockSeconds,
    );
    if (until > now) {
      return {
        allowed: false,
        reason: 'blocked',
        retryAfterSeconds: Math.ceil((until.getTime() - now.getTime()) / 1000),
      };
    }
  }
  return { allowed: true };
};

/** Where the window for "a second recovery" starts, seen from `now`. */
export const recoveryRepeatSince = (now: Date): string =>
  plus(now, -RECOVERY_RULES.repeatWindowSeconds).toISOString();
