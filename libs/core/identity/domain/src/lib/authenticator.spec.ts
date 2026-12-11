import {
  AUTHENTICATOR_RULES,
  BACKUP_CODE_ALPHABET,
  BACKUP_CODE_RULES,
  formatBackupCode,
  isAuthenticatorCode,
  isPendingAuthenticatorUsable,
  normalizeBackupCode,
  pendingAuthenticatorExpiry,
  type Authenticator,
} from './authenticator';

const pending: Authenticator = {
  userId: 'u-1',
  status: 'pending',
  secret: { ciphertext: 'sealed', keyId: 'k-1' },
  checkedAt: null,
  checks: 0,
  lastStep: null,
  createdAt: '2026-12-11T10:00:00.000Z',
  confirmedAt: null,
  expiresAt: '2026-12-11T10:10:00.000Z',
};

describe('the authenticator app (ADR 0087)', () => {
  it('works as every app does: six digits, thirty seconds, one step of drift, 160-bit secrets', () => {
    expect(AUTHENTICATOR_RULES).toMatchObject({
      digits: 6,
      periodSeconds: 30,
      driftSteps: 1,
      secretBytes: 20,
    });
  });

  it('waits ten minutes to be checked and turned on, and takes five wrong codes', () => {
    expect(
      pendingAuthenticatorExpiry(new Date('2026-12-11T10:00:00.000Z')),
    ).toBe('2026-12-11T10:10:00.000Z');
    const at = '2026-12-11T10:05:00.000Z';
    expect(isPendingAuthenticatorUsable(pending, at)).toBe(true);
    expect(isPendingAuthenticatorUsable(null, at)).toBe(false);
    expect(
      isPendingAuthenticatorUsable(pending, '2026-12-11T10:10:00.000Z'),
    ).toBe(false);
    expect(isPendingAuthenticatorUsable({ ...pending, checks: 5 }, at)).toBe(
      false,
    );
    expect(
      isPendingAuthenticatorUsable(
        { ...pending, status: 'active', expiresAt: null },
        at,
      ),
    ).toBe(false);
  });

  it('takes six digits as an app code, nothing else', () => {
    expect(isAuthenticatorCode('012345')).toBe(true);
    for (const value of ['12345', '1234567', '12 345', 'abcdef', 123456]) {
      expect(isAuthenticatorCode(value)).toBe(false);
    }
  });
});

describe('backup codes (ADR 0087)', () => {
  it('are ten, of ten characters, with no letters that look like others', () => {
    expect(BACKUP_CODE_RULES).toMatchObject({ count: 10, length: 10 });
    for (const lookAlike of ['0', '1', 'I', 'L', 'O']) {
      expect(BACKUP_CODE_ALPHABET).not.toContain(lookAlike);
    }
  });

  it('are shown in two halves, and read back however they were typed', () => {
    expect(formatBackupCode('ABCDE23456')).toBe('ABCDE-23456');
    expect(normalizeBackupCode('abcde-23456')).toBe('ABCDE23456');
    expect(normalizeBackupCode(' ABCDE 23456 ')).toBe('ABCDE23456');
  });

  it('refuse anything that cannot be one', () => {
    for (const value of [
      'ABCDE-2345',
      'ABCDE-234567',
      'ABCDE-2345O',
      '0BCDE-23456',
      null,
      'x'.repeat(41),
    ]) {
      expect(normalizeBackupCode(value)).toBeNull();
    }
  });
});
