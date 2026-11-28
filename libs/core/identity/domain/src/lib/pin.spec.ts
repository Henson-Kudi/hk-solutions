import { IDENTITY_ERRORS } from './errors';
import {
  PIN_RULES,
  credentialsAreStale,
  isPinFormat,
  judgePinAttempt,
  parseDeviceId,
  parseNewPin,
  pinAttemptsLeft,
  signedInRecently,
} from './pin';
import {
  LOCKOUT_RULES,
  NO_PASSWORD_ATTEMPTS,
  judgeAttempt,
  judgePasswordAttempt,
  type Attempts,
} from './session';

// Every PIN in this file is made up for the tests.

const NOW = '2026-11-28T09:00:00.000Z';
const at = (seconds: number): Date =>
  new Date(Date.parse(NOW) + seconds * 1000);

const codeOf = (result: { ok: boolean; error?: { code: string } }) =>
  result.ok ? 'ok' : result.error?.code;

describe('PIN rules', () => {
  it('are the ones the ADR records', () => {
    expect(PIN_RULES).toEqual({
      length: 6,
      maxAttempts: 5,
      lockSeconds: 900,
      windowSeconds: 900,
      staleAfterDays: 30,
      freshSignInSeconds: 600,
      deviceIdMaxLength: 64,
    });
  });
});

describe('isPinFormat', () => {
  it('accepts six digits and nothing else', () => {
    expect(isPinFormat('482915')).toBe(true);
    expect(isPinFormat('000000')).toBe(true);
    for (const input of [
      '48291',
      '4829150',
      '48291a',
      ' 482915',
      '482915 ',
      '48 2915',
      '４８２９１５',
      '',
      482915,
      null,
      undefined,
    ]) {
      expect(isPinFormat(input)).toBe(false);
    }
  });
});

describe('parseNewPin', () => {
  it('accepts an ordinary six-digit PIN', () => {
    for (const pin of ['482915', '100000', '121212', '135790', '012346']) {
      expect(parseNewPin(pin)).toEqual({ ok: true, value: pin });
    }
  });

  it('refuses anything that is not six digits', () => {
    for (const pin of ['48291', '4829150', 'abcdef', '', 482915, null]) {
      expect(codeOf(parseNewPin(pin))).toBe(IDENTITY_ERRORS.PIN_FORMAT);
    }
  });

  it('refuses one digit repeated', () => {
    for (const pin of ['000000', '111111', '999999']) {
      expect(codeOf(parseNewPin(pin))).toBe(IDENTITY_ERRORS.PIN_WEAK);
    }
  });

  it('refuses a straight run up or down', () => {
    for (const pin of ['012345', '123456', '456789', '987654', '543210']) {
      expect(codeOf(parseNewPin(pin))).toBe(IDENTITY_ERRORS.PIN_WEAK);
    }
  });

  it('never repeats the PIN in the error', () => {
    const weak = parseNewPin('987654');
    expect(weak.ok).toBe(false);
    if (!weak.ok) {
      expect(
        JSON.stringify([weak.error.message, weak.error.details]),
      ).not.toContain('987654');
    }
    const bad = parseNewPin('48291x');
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.message).not.toContain('48291x');
  });
});

describe('parseDeviceId', () => {
  it('accepts the ids devices give themselves', () => {
    for (const id of [
      'D07',
      '018f0000-0000-7000-8000-00000000d001',
      'till_3',
      'a'.repeat(64),
    ]) {
      expect(parseDeviceId(id)).toEqual({ ok: true, value: id });
    }
  });

  it('refuses an empty, long or odd one', () => {
    for (const id of [
      '',
      'a'.repeat(65),
      '-till',
      '_till',
      'till 3',
      'till/3',
      "till'; drop",
      7,
      null,
      undefined,
    ]) {
      expect(codeOf(parseDeviceId(id))).toBe(IDENTITY_ERRORS.DEVICE_INVALID);
    }
  });
});

describe('credentialsAreStale', () => {
  it('lets a device approve for thirty days after its last sync', () => {
    expect(credentialsAreStale(NOW, NOW)).toBe(false);
    expect(credentialsAreStale(NOW, '2026-12-28T09:00:00.000Z')).toBe(false);
    expect(credentialsAreStale(NOW, '2026-12-28T09:00:00.001Z')).toBe(true);
    expect(credentialsAreStale(NOW, '2027-06-01T00:00:00.000Z')).toBe(true);
  });

  it('does not call a device stale because its clock is behind', () => {
    expect(credentialsAreStale(NOW, '2026-11-27T09:00:00.000Z')).toBe(false);
  });
});

describe('signedInRecently', () => {
  it('is true for ten minutes after signing in', () => {
    expect(signedInRecently(NOW, NOW)).toBe(true);
    expect(signedInRecently(NOW, at(600).toISOString())).toBe(true);
    expect(signedInRecently(NOW, at(601).toISOString())).toBe(false);
  });

  it('is false for a sign-in time in the future, or one that is not a time', () => {
    expect(signedInRecently(at(1).toISOString(), NOW)).toBe(false);
    expect(signedInRecently('yesterday', NOW)).toBe(false);
    expect(signedInRecently('', NOW)).toBe(false);
  });
});

describe('judgePinAttempt', () => {
  const after = (attempts: number, start = 0): Attempts => {
    let state: Attempts = NO_PASSWORD_ATTEMPTS;
    for (let n = 0; n < attempts; n += 1) {
      const verdict = judgePinAttempt(state, at(start + n));
      if (!verdict.allowed) throw new Error('locked too early');
      state = verdict.next;
    }
    return state;
  };

  it('counts each attempt before it is checked', () => {
    expect(judgePinAttempt(NO_PASSWORD_ATTEMPTS, at(0))).toEqual({
      allowed: true,
      next: { count: 1, lastAttemptAt: NOW, lockedUntil: null },
    });
    expect(after(4)).toEqual({
      count: 4,
      lastAttemptAt: at(3).toISOString(),
      lockedUntil: null,
    });
    expect(pinAttemptsLeft(after(4))).toBe(1);
  });

  it('locks for fifteen minutes at the fifth attempt', () => {
    const fifth = after(5);
    expect(fifth).toEqual({
      count: 5,
      lastAttemptAt: at(4).toISOString(),
      lockedUntil: at(4 + 900).toISOString(),
    });
    expect(pinAttemptsLeft(fifth)).toBe(0);
    expect(judgePinAttempt(fifth, at(5))).toEqual({
      allowed: false,
      retryAfterSeconds: 899,
    });
    expect(judgePinAttempt(fifth, at(4 + 899))).toEqual({
      allowed: false,
      retryAfterSeconds: 1,
    });
  });

  it('starts counting again once the lock has run out', () => {
    expect(judgePinAttempt(after(5), at(4 + 900))).toEqual({
      allowed: true,
      next: {
        count: 1,
        lastAttemptAt: at(904).toISOString(),
        lockedUntil: null,
      },
    });
  });

  it('forgets attempts older than fifteen minutes', () => {
    const verdict = judgePinAttempt(after(4), at(3 + 900));
    expect(verdict).toMatchObject({ allowed: true, next: { count: 1 } });
    const justInside = judgePinAttempt(after(4), at(3 + 899));
    expect(justInside).toMatchObject({
      allowed: true,
      next: { count: 5, lockedUntil: at(3 + 899 + 900).toISOString() },
    });
  });
});

describe('judgeAttempt', () => {
  it('is what the password limit is built on, unchanged', () => {
    let state: Attempts = NO_PASSWORD_ATTEMPTS;
    for (let n = 0; n < 9; n += 1) {
      const verdict = judgePasswordAttempt(state, at(n));
      expect(verdict).toEqual(judgeAttempt(state, at(n), LOCKOUT_RULES));
      if (!verdict.allowed) throw new Error('locked too early');
      state = verdict.next;
    }
    expect(state.lockedUntil).toBeNull();
    const tenth = judgePasswordAttempt(state, at(9));
    expect(tenth).toMatchObject({
      allowed: true,
      next: { count: 10, lockedUntil: at(9 + 3600).toISOString() },
    });
  });
});
