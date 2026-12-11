import {
  RECOVERY_RULES,
  judgeRecovery,
  judgeRecoveryStart,
  recoveryRepeatSince,
  recoveryTimes,
  type RecoveryRequest,
} from './recovery';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const START = new Date('2026-12-11T10:00:00.000Z');
const at = (ms: number) => new Date(START.getTime() + ms);

const recovery = (
  overrides: Partial<RecoveryRequest> = {},
): RecoveryRequest => ({
  id: '018f2c3a-7b1e-7000-8000-000000000001',
  userId: '018f2c3a-7b1e-7000-8000-000000000002',
  identifier: { kind: 'phone', value: '+237600000001' },
  cancelTokenHash: 'a'.repeat(64),
  status: 'open',
  startedAt: START.toISOString(),
  ...recoveryTimes(START, false),
  endedAt: null,
  cancelledBy: null,
  ...overrides,
});

describe('the rules of a tier 2 recovery (ADR 0087, ADR 0090)', () => {
  it('waits 72 hours, or seven days for the owner of an open business, as Henson decided', () => {
    expect(RECOVERY_RULES.waitSeconds).toBe(72 * 60 * 60);
    expect(RECOVERY_RULES.ownerWaitSeconds).toBe(7 * 24 * 60 * 60);
    expect(RECOVERY_RULES.restartBlockSeconds).toBe(24 * 60 * 60);
    expect(RECOVERY_RULES.repeatWindowSeconds).toBe(90 * 24 * 60 * 60);
  });

  it('is ready after its wait, and can be completed for seven days more', () => {
    expect(recoveryTimes(START, false)).toEqual({
      readyAt: at(72 * HOUR).toISOString(),
      expiresAt: at(72 * HOUR + 7 * DAY).toISOString(),
    });
    expect(recoveryTimes(START, true)).toEqual({
      readyAt: at(7 * DAY).toISOString(),
      expiresAt: at(14 * DAY).toISOString(),
    });
  });
});

describe('where a recovery stands', () => {
  it('waits until its wait is over, to the millisecond', () => {
    expect(judgeRecovery(recovery(), START)).toBe('waiting');
    expect(judgeRecovery(recovery(), at(72 * HOUR - 1))).toBe('waiting');
    expect(judgeRecovery(recovery(), at(72 * HOUR))).toBe('ready');
  });

  it('expires when it was not completed in time', () => {
    expect(judgeRecovery(recovery(), at(72 * HOUR + 7 * DAY - 1))).toBe(
      'ready',
    );
    expect(judgeRecovery(recovery(), at(72 * HOUR + 7 * DAY))).toBe('expired');
  });

  it.each(['cancelled', 'completed', 'expired'] as const)(
    'has ended once %s, whatever the time',
    (status) => {
      expect(
        judgeRecovery(
          recovery({ status, endedAt: START.toISOString() }),
          at(80 * HOUR),
        ),
      ).toBe('ended');
    },
  );
});

describe('whether a recovery may start', () => {
  it('may with none open and none cancelled', () => {
    expect(
      judgeRecoveryStart({ open: null, lastCancelledAt: null, now: START }),
    ).toEqual({ allowed: true });
  });

  it.each([
    ['waiting', START],
    ['ready', at(80 * HOUR)],
  ])('may not while one is open and %s', (_state, now) => {
    expect(
      judgeRecoveryStart({ open: recovery(), lastCancelledAt: null, now }),
    ).toEqual({
      allowed: false,
      reason: 'open',
      readyAt: at(72 * HOUR).toISOString(),
    });
  });

  it('may once the open one expired unfinished', () => {
    expect(
      judgeRecoveryStart({
        open: recovery(),
        lastCancelledAt: null,
        now: at(72 * HOUR + 7 * DAY),
      }),
    ).toEqual({ allowed: true });
  });

  it('may not for a day after a cancel, and says how long to wait', () => {
    const cancelledAt = START.toISOString();
    expect(
      judgeRecoveryStart({
        open: null,
        lastCancelledAt: cancelledAt,
        now: at(23 * HOUR + 30 * 60 * 1000),
      }),
    ).toEqual({ allowed: false, reason: 'blocked', retryAfterSeconds: 1800 });
    expect(
      judgeRecoveryStart({
        open: null,
        lastCancelledAt: cancelledAt,
        now: at(24 * HOUR),
      }),
    ).toEqual({ allowed: true });
  });

  it('looks back 90 days for a second recovery', () => {
    expect(recoveryRepeatSince(at(90 * DAY))).toBe(START.toISOString());
  });
});
