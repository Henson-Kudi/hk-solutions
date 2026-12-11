import {
  PENDING_SIGN_IN_RULES,
  judgePendingSignIn,
  pendingSignInExpiry,
  secondStepMethodOf,
  type PendingSignIn,
} from './pending-sign-in';

const made = new Date('2026-12-11T10:00:00.000Z');

const pending = (overrides: Partial<PendingSignIn> = {}): PendingSignIn => ({
  id: 'pending-1',
  tokenHash: 'hash',
  userId: 'user-1',
  method: 'password',
  deviceName: null,
  checks: 0,
  createdAt: made.toISOString(),
  expiresAt: pendingSignInExpiry(made),
  ...overrides,
});

const after = (seconds: number): Date =>
  new Date(made.getTime() + seconds * 1000);

describe('a pending sign-in', () => {
  it('lives five minutes', () => {
    expect(pendingSignInExpiry(made)).toBe('2026-12-11T10:05:00.000Z');
    expect(judgePendingSignIn(pending(), after(299))).toBe('live');
    expect(judgePendingSignIn(pending(), after(300))).toBe('expired');
  });

  it('dies after five wrong codes', () => {
    expect(PENDING_SIGN_IN_RULES.maxChecks).toBe(5);
    expect(judgePendingSignIn(pending({ checks: 4 }), after(1))).toBe('live');
    expect(judgePendingSignIn(pending({ checks: 5 }), after(1))).toBe(
      'exhausted',
    );
  });

  it('is expired before it is exhausted', () => {
    expect(judgePendingSignIn(pending({ checks: 5 }), after(300))).toBe(
      'expired',
    );
  });
});

describe('which second step a code is', () => {
  it.each([
    ['123456', 'authenticator'],
    ['ABCDE-FGHJK', 'backup_code'],
    ['abcdefghjk', 'backup_code'],
    ['12345', 'backup_code'],
  ] as const)('%s is %s', (code, method) => {
    expect(secondStepMethodOf(code)).toBe(method);
  });
});
