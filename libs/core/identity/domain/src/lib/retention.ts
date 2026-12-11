const DAY_SECONDS = 24 * 60 * 60;

/**
 * How long identity keeps what can no longer be used, before core's worker
 * deletes it (ADR 0073). Decided by Henson on 2026-12-05.
 *
 * Deleting any of these never lets anyone in: a code, challenge or token
 * that is gone is refused, as an expired one is. What a margin keeps is
 * what an old row still tells core: a token pair that was replaced is what
 * shows a refresh token was used twice, and so stolen.
 */
export const IDENTITY_RETENTION = {
  /**
   * A one-time code, after it expires. The resend limits look back
   * the resend window only, far less than this.
   */
  codeSecondsAfterExpiry: DAY_SECONDS,
  /** A passkey challenge, after it expires. */
  passkeyChallengeSecondsAfterExpiry: DAY_SECONDS,
  /**
   * A step-up nobody finished, after it expires (ADR 0086). Kept as long as
   * a code: the limit on codes sent counts the starts that sent one.
   */
  stepUpStartSecondsAfterExpiry: DAY_SECONDS,
  /**
   * An authenticator, or new backup codes, set up and never turned on,
   * after the setup expires (ADR 0087). Nothing counts them.
   */
  abandonedSetupSecondsAfterExpiry: DAY_SECONDS,
  /**
   * A sign-in left waiting for its second step, after it expires (ADR
   * 0088). Nothing counts them; kept as long as a code, like the rest.
   */
  pendingSignInSecondsAfterExpiry: DAY_SECONDS,
  /**
   * A recovery, a year after it started, once it ended (ADR 0090). It is
   * kept that long so that a second recovery within 90 days is seen; the
   * account's audit trail keeps every step for good.
   */
  recoverySecondsAfterStart: 365 * DAY_SECONDS,
  /**
   * A change of phone number or email, a year after it was made (ADR 0092).
   * It binds for seven days only; it is kept, like a recovery, for whoever
   * looks into an account taken over, and the audit trail keeps it for good.
   */
  identifierChangeSecondsAfterMade: 365 * DAY_SECONDS,
  /**
   * A replaced token pair, after its refresh token's lifetime ends. Until
   * then, its refresh token coming back ends the session as stolen; after,
   * it is refused as unknown and the session goes on.
   */
  replacedPairSecondsAfterExpiry: 30 * DAY_SECONDS,
  /**
   * A session, with all its pairs, after it ended: signed out, or unused
   * for longer than a refresh token lives. The audit trail keeps the
   * sign-ins and sign-outs themselves.
   */
  endedSessionSeconds: 90 * DAY_SECONDS,
} as const;
