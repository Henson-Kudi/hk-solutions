import { ACTION_STEP_UP_RULES } from './action-step-up';
import { IDENTIFIER_CHANGE_RULES } from './identifier-change';
import { OTP_RULES } from './otp';
import { RECOVERY_RULES } from './recovery';
import { IDENTITY_RETENTION } from './retention';
import { SESSION_RULES } from './session';

const DAY = 24 * 60 * 60;

describe('how long identity keeps what can no longer be used', () => {
  it('keeps the numbers Henson decided on 2026-12-05', () => {
    expect(IDENTITY_RETENTION).toEqual({
      codeSecondsAfterExpiry: DAY,
      passkeyChallengeSecondsAfterExpiry: DAY,
      stepUpStartSecondsAfterExpiry: DAY,
      abandonedSetupSecondsAfterExpiry: DAY,
      pendingSignInSecondsAfterExpiry: DAY,
      recoverySecondsAfterStart: 365 * DAY,
      identifierChangeSecondsAfterMade: 365 * DAY,
      replacedPairSecondsAfterExpiry: 30 * DAY,
      endedSessionSeconds: 90 * DAY,
    });
  });

  it('never deletes a code the resend limits still count', () => {
    // A code is counted from when it was sent; it is deleted from when it
    // expired, plus the margin.
    expect(
      OTP_RULES.ttlSeconds + IDENTITY_RETENTION.codeSecondsAfterExpiry,
    ).toBeGreaterThan(OTP_RULES.resendWindowSeconds);
  });

  it('keeps a recovery while it could still be open, and while a second one would be seen (ADR 0090)', () => {
    const longestOpen =
      RECOVERY_RULES.ownerWaitSeconds + RECOVERY_RULES.completeWithinSeconds;
    expect(IDENTITY_RETENTION.recoverySecondsAfterStart).toBeGreaterThan(
      longestOpen + RECOVERY_RULES.repeatWindowSeconds,
    );
  });

  it('keeps a change of phone number or email well past the seven days it binds (ADR 0092)', () => {
    expect(IDENTITY_RETENTION.identifierChangeSecondsAfterMade).toBeGreaterThan(
      IDENTIFIER_CHANGE_RULES.settleSeconds,
    );
  });

  it('never deletes a step-up the limit on codes still counts (ADR 0086)', () => {
    expect(
      ACTION_STEP_UP_RULES.startTtlSeconds +
        IDENTITY_RETENTION.stepUpStartSecondsAfterExpiry,
    ).toBeGreaterThan(OTP_RULES.resendWindowSeconds);
  });

  it('keeps a replaced pair past the moment its refresh token could still be retried', () => {
    expect(IDENTITY_RETENTION.replacedPairSecondsAfterExpiry).toBeGreaterThan(
      SESSION_RULES.retryGraceSeconds,
    );
  });
});
