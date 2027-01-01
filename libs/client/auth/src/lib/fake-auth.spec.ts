import {
  PASSKEYS_OFF,
  REFRESH_COOKIE_MISSING,
  codeSent,
  cookieSessionTokens,
  cookieSignInResult,
  passkeyCeremony,
} from '@hk/contracts/core-api';
import { AuthUnreachable } from './auth-errors';
import { FAKE_CODE, FakeAuth } from './fake-auth';

// Every value is made up.
const PASSWORD = 'Harbour73-green'; // gitleaks:allow (made up for the tests)
const NEW_PASSWORD = 'Lagoon58-amber'; // gitleaks:allow (made up for the tests)
const ADA = {
  name: 'Ada Example',
  identifier: '+237600000001',
  password: PASSWORD,
  passkeyId: 'passkey-ada',
};
const BEA = {
  name: 'Bea Example',
  identifier: 'bea@example.com',
  password: PASSWORD,
  authenticatorCode: '135790',
};

const fake = (options = {}) =>
  new FakeAuth({ accounts: [ADA, BEA], ...options });

describe('the fake of core and the gateway', () => {
  it('answers in the shapes of the contracts', async () => {
    const port = fake();
    const signedIn = await port.signInWithPassword({
      identifier: ADA.identifier,
      password: PASSWORD,
    });
    expect(cookieSignInResult.parse(signedIn)).toEqual(signedIn);
    expect(signedIn).not.toHaveProperty('refreshToken');
    const refreshed = await port.refresh();
    expect(cookieSessionTokens.parse(refreshed)).toEqual(refreshed);
    expect(refreshed).not.toHaveProperty('refreshToken');
    expect(
      passkeyCeremony.parse(await port.passkeySignInOptions()),
    ).toBeTruthy();
    expect(
      codeSent.parse(
        await port.requestSignInCode({ identifier: ADA.identifier }),
      ),
    ).toBeTruthy();
  });

  it('says the same for an identifier nobody holds', async () => {
    const port = fake();
    const known = await port.requestSignInCode({ identifier: ADA.identifier });
    const unknown = await port.requestSignInCode({
      identifier: '+237600000099',
    });
    expect(Object.keys(unknown)).toEqual(Object.keys(known));
    expect(unknown).toMatchObject({ kind: 'phone', channel: 'sms' });
    await expect(
      port.signInWithPassword({
        identifier: '+237600000099',
        password: PASSWORD,
      }),
    ).rejects.toMatchObject({
      problem: { status: 401, code: 'IDENTITY_CREDENTIALS_INVALID' },
    });
  });

  it('shows where a code went without showing it all', async () => {
    const port = fake();
    const phone = await port.requestSignInCode({ identifier: ADA.identifier });
    const email = await port.requestSignInCode({ identifier: BEA.identifier });
    expect(phone.destination).toBe('+237•••••001');
    expect(email.destination).toBe('b•••@example.com');
  });

  it('refuses a refresh without the cookie, as the gateway does', async () => {
    await expect(fake().refresh()).rejects.toMatchObject({
      problem: { status: 401, code: REFRESH_COOKIE_MISSING },
    });
  });

  it('refuses every passkey route where passkeys are off', async () => {
    const port = fake({ passkeys: false });
    const off = { problem: { status: 404, code: PASSKEYS_OFF } };
    await expect(port.passkeySignInOptions()).rejects.toMatchObject(off);
    await expect(
      port.signInWithPasskey({
        challengeId: '00000000-0000-4000-8000-000000000009',
        response: { id: ADA.passkeyId },
      }),
    ).rejects.toMatchObject(off);
  });

  it('signs in with the passkey the device answers with', async () => {
    const port = fake();
    const ceremony = await port.passkeySignInOptions();
    await expect(
      port.signInWithPasskey({
        challengeId: ceremony.challengeId,
        response: { id: ADA.passkeyId },
      }),
    ).resolves.toMatchObject({ outcome: 'signed_in' });
    await expect(
      port.signInWithPasskey({
        challengeId: ceremony.challengeId,
        response: { id: 'someone-else' },
      }),
    ).rejects.toMatchObject({ problem: { code: 'IDENTITY_PASSKEY_INVALID' } });
  });

  it('wants the second step to reset the password of a person with an authenticator', async () => {
    const port = fake();
    const reset = {
      identifier: BEA.identifier,
      code: FAKE_CODE,
      newPassword: NEW_PASSWORD,
    };
    await expect(port.resetPassword(reset)).rejects.toMatchObject({
      problem: { code: 'IDENTITY_SECOND_STEP_REQUIRED' },
    });
    await port.resetPassword({ ...reset, secondStepCode: '135790' });
    await expect(
      port.signInWithPassword({
        identifier: BEA.identifier,
        password: NEW_PASSWORD,
      }),
    ).resolves.toMatchObject({ outcome: 'second_step' });
  });

  it('ends the sessions of a person whose password was reset', async () => {
    const port = fake();
    const signedIn = await port.signInWithPassword({
      identifier: ADA.identifier,
      password: PASSWORD,
    });
    if (signedIn.outcome === 'second_step') throw new Error('no session');
    await port.resetPassword({
      identifier: ADA.identifier,
      code: FAKE_CODE,
      newPassword: NEW_PASSWORD,
    });
    expect(port.isLive(signedIn.accessToken)).toBe(false);
    await expect(port.refresh()).rejects.toMatchObject({
      problem: { status: 401, code: 'IDENTITY_SESSION_INVALID' },
    });
    expect(port.hasCookie).toBe(false);
  });

  it('signs up, and verifies with the code', async () => {
    const port = fake();
    const signedUp = await port.signUp({
      name: 'Cal Example',
      email: 'cal@example.com',
    });
    await expect(
      port.verifyCode({ identifier: 'cal@example.com', code: '000000' }),
    ).rejects.toMatchObject({ problem: { code: 'IDENTITY_OTP_INVALID' } });
    await expect(
      port.verifyCode({ identifier: 'cal@example.com', code: FAKE_CODE }),
    ).resolves.toMatchObject({
      outcome: 'signed_in',
      userId: signedUp.userId,
      complete: true,
      codeSent: null,
    });
    // Signed in, as core does (ADR 0133), and the account is known after.
    expect(port.hasCookie).toBe(true);
    await expect(
      port.requestSignInCode({ identifier: 'cal@example.com' }),
    ).resolves.toMatchObject({ kind: 'email' });
  });

  it('verifies the phone, then the email, then signs in', async () => {
    const port = fake();
    await port.signUp({
      name: 'Cal Example',
      phone: '+237671234568',
      email: 'cal@example.com',
    });
    await expect(
      port.verifyCode({ identifier: '+237671234568', code: FAKE_CODE }),
    ).resolves.toMatchObject({
      outcome: 'next_code',
      codeSent: { kind: 'email', destination: 'c•••@example.com' },
    });
    expect(port.hasCookie).toBe(false);
    await expect(
      port.verifyCode({ identifier: 'cal@example.com', code: FAKE_CODE }),
    ).resolves.toMatchObject({ outcome: 'signed_in' });
    expect(port.hasCookie).toBe(true);
  });

  it('fails a call when told to, and only that call', async () => {
    const port = fake();
    port.failNext('requestSignInCode', 'unreachable');
    port.failNext('requestSignInCode', {
      status: 429,
      code: 'IDENTITY_OTP_RESEND_TOO_SOON',
    });
    const ask = () => port.requestSignInCode({ identifier: ADA.identifier });
    await expect(ask()).rejects.toBeInstanceOf(AuthUnreachable);
    await expect(ask()).rejects.toMatchObject({ problem: { status: 429 } });
    await expect(ask()).resolves.toMatchObject({ kind: 'phone' });
    expect(port.calls).toEqual([
      'requestSignInCode',
      'requestSignInCode',
      'requestSignInCode',
    ]);
  });

  it('refuses a sign-up with a number an account already has, as core', async () => {
    await expect(
      fake().signUp({ name: 'Ada Again', phone: ADA.identifier }),
    ).rejects.toMatchObject({
      problem: { status: 409, code: 'IDENTITY_IDENTIFIER_TAKEN' },
    });
  });
});
