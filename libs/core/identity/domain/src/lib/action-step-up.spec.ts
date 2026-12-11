import {
  ACTION_STEP_UP_RULES,
  isStepUpStartUsable,
  stepUpStartExpiry,
  strongestFactor,
  type StepUpStart,
} from './action-step-up';

const start: StepUpStart = {
  id: 's-1',
  userId: 'u-1',
  sessionId: 'session-1',
  businessId: null,
  action: 'core.passkeys.remove',
  service: 'core',
  requestHash: 'h',
  idempotencyKey: 'k',
  factor: 'code',
  passkeyChallenge: null,
  codeHash: 'c',
  answers: 0,
  createdAt: '2026-12-11T10:00:00.000Z',
  expiresAt: '2026-12-11T10:05:00.000Z',
};

describe('the strongest way a person can prove it (ADR 0086, ADR 0087)', () => {
  // Every combination: the strongest factor held always wins.
  it.each([
    [true, true, true, 'passkey'],
    [true, true, false, 'passkey'],
    [true, false, true, 'passkey'],
    [true, false, false, 'passkey'],
    [false, true, true, 'authenticator'],
    [false, true, false, 'authenticator'],
    [false, false, true, 'password_and_code'],
    [false, false, false, 'code'],
  ] as const)(
    'with a passkey %s, an authenticator %s and a password %s, is %s',
    (hasPasskey, hasAuthenticator, hasPassword, factor) => {
      expect(
        strongestFactor({ hasPasskey, hasAuthenticator, hasPassword }),
      ).toBe(factor);
    },
  );
});

describe('a step-up start', () => {
  const at = '2026-12-11T10:01:00.000Z';

  it('lives five minutes', () => {
    expect(stepUpStartExpiry(new Date('2026-12-11T10:00:00.000Z'))).toBe(
      '2026-12-11T10:05:00.000Z',
    );
  });

  it('may be proved by its person, in its session, in time', () => {
    expect(isStepUpStartUsable(start, 'u-1', 'session-1', at)).toBe(true);
  });

  it.each([
    ['nothing', null, 'u-1', 'session-1', at],
    ['another person', start, 'u-2', 'session-1', at],
    ['another session', start, 'u-1', 'session-2', at],
    ['too late', start, 'u-1', 'session-1', '2026-12-11T10:05:00.000Z'],
    [
      'after five wrong answers',
      { ...start, answers: ACTION_STEP_UP_RULES.maxAnswers },
      'u-1',
      'session-1',
      at,
    ],
  ])('may not be proved: %s', (_label, value, userId, sessionId, now) => {
    expect(isStepUpStartUsable(value, userId, sessionId, now)).toBe(false);
  });
});
