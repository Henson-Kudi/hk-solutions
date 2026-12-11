import { createAuditLog } from '@hk/core/audit/application';
import { InMemoryAuditStore } from '@hk/core/audit/application';
import {
  accountAuditScope,
  insecureTestHash,
  type AuditEvent,
} from '@hk/core/audit/domain';
import {
  createFakeEmailSender,
  createFakeSmsSender,
  createFakeWhatsAppSender,
  createMessenger,
} from '@hk/core/comms/application';
import { IDENTITY_ERRORS } from '@hk/core/identity/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { FixedClock, isDomainError } from '@hk/platform/universal';
import { createAccountAudit } from './account-audit';
import { createAccounts, type Accounts } from './accounts';
import {
  FakePasskeyDevice,
  createFakePasskeyVerifier,
  createInMemoryIdentityStore,
  createRecordingAccountAudit,
  createTestOtpCodec,
  createTestTokenCodec,
  insecureTestPasswordHasher,
  tokensOf,
  type InMemoryIdentityStore,
} from './in-memory';
import { createPasskeys, type Passkeys } from './passkeys';
import type { AccountAudit } from './ports';
import { createSessions, type Sessions } from './sessions';

// Every phone number, address, password and id in this file is invented.

const START = '2026-11-28T09:00:00.000Z';
const PHONE = '+237600000001';
const EMAIL = 'ada@example.test';
const PASSWORD = 'Sunrise42-blue'; // gitleaks:allow (made up for the tests)
const NEW_PASSWORD = 'Harbour77-green'; // gitleaks:allow (made up for the tests)
const WRONG = 'Sunrise42-grey';

const codeOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    if (isDomainError(error)) return error.code;
    throw error;
  }
  return 'nothing was thrown';
};

describe('createAccountAudit', () => {
  it('files an event under the account’s own chain, as the acting user or the system', async () => {
    const recorded: unknown[] = [];
    const audit = createAccountAudit({
      record: async (scope, input) => {
        recorded.push({ scope, input });
        return {} as AuditEvent;
      },
    });
    const userId = '018f0000-0000-7000-8000-0000000000a1';
    await audit.record(userId, {
      actorUserId: userId,
      action: 'login',
      entityType: 'core.session',
      entityId: 'session-1',
      details: { method: 'password' },
    });
    await audit.record(userId, {
      actorUserId: null,
      action: 'logout',
      entityType: 'core.session',
      entityId: 'session-1',
      details: { reason: 'reuse_detected' },
    });
    expect(recorded).toEqual([
      {
        scope: accountAuditScope(userId),
        input: {
          actor: { type: 'user', id: userId },
          action: 'login',
          entityType: 'core.session',
          entityId: 'session-1',
          details: { method: 'password' },
        },
      },
      {
        scope: accountAuditScope(userId),
        input: {
          actor: { type: 'system', id: null },
          action: 'logout',
          entityType: 'core.session',
          entityId: 'session-1',
          details: { reason: 'reuse_detected' },
        },
      },
    ]);
  });
});

describe('the trail of an account', () => {
  let store: InMemoryIdentityStore;
  let clock: FixedClock;
  let otpCodec: ReturnType<typeof createTestOtpCodec>;
  let audit: ReturnType<typeof createRecordingAccountAudit>;
  let accounts: Accounts;
  let sessions: Sessions;
  let passkeys: Passkeys;

  const lastCode = (): string =>
    otpCodec.issued[otpCodec.issued.length - 1] as string;

  const build = (sink: AccountAudit | undefined) => {
    const shared = {
      users: store.users,
      otps: store.otps,
      sessions: store.sessions,
      passwordAttempts: store.passwordAttempts,
      unitOfWork: store.unitOfWork,
      passwordHasher: insecureTestPasswordHasher,
      otpCodec,
      tokenCodec: createTestTokenCodec(),
      messenger: createMessenger({
        sms: createFakeSmsSender(clock),
        whatsapp: createFakeWhatsAppSender(clock),
        email: createFakeEmailSender(clock),
      }),
      clock,
      newId: sequentialIds(9),
      appName: 'HK',
      audit: sink,
      pendingSignIns: store.pendingSignIns,
      authenticators: null,
    };
    return {
      accounts: createAccounts(shared),
      sessions: createSessions(shared),
      passkeys: createPasskeys({
        ...shared,
        passkeys: store.passkeys,
        passkeyChallenges: store.passkeyChallenges,
        verifier: createFakePasskeyVerifier(),
      }),
    };
  };

  /** An account with a verified phone and a password. */
  const account = async (): Promise<string> => {
    const { userId } = await accounts.signUp({
      name: 'Ada Example',
      phone: PHONE,
      email: EMAIL,
      password: PASSWORD,
    });
    await accounts.verifyCode({ identifier: PHONE, code: lastCode() });
    return userId;
  };

  const signIn = async (password = PASSWORD) =>
    tokensOf(
      await sessions.signInWithPassword({ identifier: PHONE, password }),
    );

  /** What was recorded, without the ids that vary. */
  const trail = () =>
    audit.events.map((event) => [
      event.action,
      event.entityType,
      event.details,
    ]);

  beforeEach(() => {
    store = createInMemoryIdentityStore();
    clock = new FixedClock(START);
    otpCodec = createTestOtpCodec();
    audit = createRecordingAccountAudit();
    ({ accounts, sessions, passkeys } = build(audit));
  });

  it('starts when the person verifies something, not when they sign up', async () => {
    const { userId } = await accounts.signUp({
      name: 'Ada Example',
      phone: PHONE,
      email: EMAIL,
      password: PASSWORD,
    });
    // Anyone can type a phone number into a sign-up form. Nothing is
    // recorded until someone proves the account is theirs.
    expect(audit.events).toEqual([]);

    await accounts.verifyCode({ identifier: PHONE, code: lastCode() });
    expect(audit.events).toEqual([
      {
        userId,
        actorUserId: userId,
        action: 'update',
        entityType: 'core.user',
        entityId: userId,
        details: {
          change: 'identifier_verified',
          kind: 'phone',
          activated: true,
        },
      },
    ]);

    // The second identifier is verified on an account already active.
    await accounts.verifyCode({ identifier: EMAIL, code: lastCode() });
    expect(audit.events[1]?.details).toEqual({
      change: 'identifier_verified',
      kind: 'email',
      activated: false,
    });
  });

  it('records nothing for a wrong verification code', async () => {
    await accounts.signUp({ name: 'Ada Example', phone: PHONE });
    expect(
      await codeOf(() =>
        accounts.verifyCode({ identifier: PHONE, code: '000000' }),
      ),
    ).toBe(IDENTITY_ERRORS.OTP_INVALID);
    expect(audit.events).toEqual([]);
  });

  it('records each sign-in with how it was done', async () => {
    const userId = await account();
    audit.events.length = 0;

    const byPassword = await signIn();
    clock.advance(120_000);
    await sessions.requestSignInCode({ identifier: PHONE });
    const byCode = tokensOf(
      await sessions.signInWithCode({
        identifier: PHONE,
        code: lastCode(),
      }),
    );
    const device = new FakePasskeyDevice('credential-phone');
    const begun = await passkeys.beginRegistration({ userId });
    const passkey = await passkeys.finishRegistration({
      userId,
      challengeId: begun.challengeId,
      response: device.register(begun.options),
    });
    const start = await passkeys.beginSignIn();
    const byPasskey = await passkeys.finishSignIn({
      challengeId: start.challengeId,
      response: device.authenticate(start.options),
    });

    expect(audit.events).toEqual([
      {
        userId,
        actorUserId: userId,
        action: 'login',
        entityType: 'core.session',
        entityId: byPassword.sessionId,
        details: { method: 'password' },
      },
      {
        userId,
        actorUserId: userId,
        action: 'login',
        entityType: 'core.session',
        entityId: byCode.sessionId,
        details: { method: 'otp' },
      },
      {
        userId,
        actorUserId: userId,
        action: 'create',
        entityType: 'core.passkey',
        entityId: passkey.id,
        details: { multiDevice: passkey.multiDevice },
      },
      {
        userId,
        actorUserId: userId,
        action: 'login',
        entityType: 'core.session',
        entityId: byPasskey.sessionId,
        details: { method: 'passkey' },
      },
    ]);
  });

  it('records a wrong password as the system’s finding, and says when it locked the account', async () => {
    const userId = await account();
    audit.events.length = 0;
    for (let attempt = 1; attempt <= 10; attempt += 1) {
      expect(await codeOf(() => signIn(WRONG))).toBe(
        IDENTITY_ERRORS.CREDENTIALS_INVALID,
      );
    }
    expect(audit.events).toHaveLength(10);
    expect(audit.events[0]).toEqual({
      userId,
      actorUserId: null,
      action: 'login_failed',
      entityType: 'core.user',
      entityId: userId,
      details: { method: 'password', locked: false },
    });
    expect(audit.events.map((event) => event.details['locked'])).toEqual([
      ...Array.from({ length: 9 }, () => false),
      true,
    ]);

    // While locked, nothing more is written: the trail cannot be filled by
    // someone hammering at a locked account.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect(await codeOf(() => signIn(PASSWORD))).toBe(
        IDENTITY_ERRORS.ACCOUNT_LOCKED,
      );
    }
    expect(audit.events).toHaveLength(10);
  });

  it('records nothing for an identifier with no account', async () => {
    await account();
    audit.events.length = 0;
    expect(
      await codeOf(() =>
        sessions.signInWithPassword({
          identifier: '+237600000099',
          password: PASSWORD,
        }),
      ),
    ).toBe(IDENTITY_ERRORS.CREDENTIALS_INVALID);
    expect(audit.events).toEqual([]);
  });

  it('records signing out, once', async () => {
    const userId = await account();
    const tokens = await signIn();
    audit.events.length = 0;
    await sessions.signOut({ userId, sessionId: tokens.sessionId });
    // A second sign-out of the same session ends nothing and records nothing.
    await sessions.signOut({ userId, sessionId: tokens.sessionId });
    // Nor does one for somebody else's session.
    await sessions.signOut({
      userId: '018f0000-0000-7000-8000-0000000000ff',
      sessionId: tokens.sessionId,
    });
    expect(audit.events).toEqual([
      {
        userId,
        actorUserId: userId,
        action: 'logout',
        entityType: 'core.session',
        entityId: tokens.sessionId,
        details: { reason: 'signed_out' },
      },
    ]);
  });

  it('records signing out everywhere, with how many sessions it ended', async () => {
    const userId = await account();
    const keep = await signIn();
    await signIn();
    await signIn();
    audit.events.length = 0;
    await sessions.signOutEverywhere({
      userId,
      exceptSessionId: keep.sessionId,
    });
    expect(trail()).toEqual([
      [
        'logout',
        'core.user',
        { reason: 'signed_out_everywhere', sessionsEnded: 2 },
      ],
    ]);
    // Nothing left to end: nothing recorded.
    await sessions.signOutEverywhere({
      userId,
      exceptSessionId: keep.sessionId,
    });
    expect(audit.events).toHaveLength(1);
  });

  it('records a session ended because its refresh token was used twice', async () => {
    const userId = await account();
    const first = await signIn();
    await sessions.refresh({ refreshToken: first.refreshToken });
    audit.events.length = 0;
    // Well after the short window in which a retry is forgiven.
    clock.advance(60_000);
    expect(
      await codeOf(() =>
        sessions.refresh({ refreshToken: first.refreshToken }),
      ),
    ).toBe(IDENTITY_ERRORS.SESSION_INVALID);
    expect(audit.events).toEqual([
      {
        userId,
        actorUserId: null,
        action: 'logout',
        entityType: 'core.session',
        entityId: first.sessionId,
        details: { reason: 'reuse_detected' },
      },
    ]);
    // The record survived the error that reported the reuse, and is not
    // written again for the session that is already ended.
    expect(
      await codeOf(() =>
        sessions.refresh({ refreshToken: first.refreshToken }),
      ),
    ).toBe(IDENTITY_ERRORS.SESSION_INVALID);
    expect(audit.events).toHaveLength(1);
  });

  it('does not record an ordinary renewal of a session', async () => {
    await account();
    const first = await signIn();
    audit.events.length = 0;
    await sessions.refresh({ refreshToken: first.refreshToken });
    await sessions.authenticate({
      accessToken: (await signIn()).accessToken,
    });
    expect(trail()).toEqual([
      ['login', 'core.session', { method: 'password' }],
    ]);
  });

  it('records a password reset, a change and a first password', async () => {
    const userId = await account();
    await signIn();
    audit.events.length = 0;

    clock.advance(120_000);
    await accounts.requestPasswordReset({ identifier: PHONE });
    await accounts.resetPassword({
      identifier: PHONE,
      code: lastCode(),
      newPassword: NEW_PASSWORD,
    });
    const session = await signIn(NEW_PASSWORD);
    await signIn(NEW_PASSWORD);
    await accounts.changePassword({
      userId,
      currentPassword: NEW_PASSWORD,
      newPassword: PASSWORD,
      keepSessionId: session.sessionId,
    });
    expect(trail()).toEqual([
      ['update', 'core.user', { change: 'password_reset', sessionsEnded: 1 }],
      ['login', 'core.session', { method: 'password' }],
      ['login', 'core.session', { method: 'password' }],
      ['update', 'core.user', { change: 'password_changed', sessionsEnded: 1 }],
    ]);

    // Someone who signs in with codes only sets a first password.
    const other = await accounts.signUp({
      name: 'Cy Example',
      phone: '+237600000002',
    });
    await accounts.verifyCode({
      identifier: '+237600000002',
      code: lastCode(),
    });
    // A session alone is not enough: a code proves it (Henson, 2026-12-11).
    await accounts.requestPasswordCode({ userId: other.userId });
    audit.events.length = 0;
    await accounts.changePassword({
      userId: other.userId,
      currentPassword: null,
      code: lastCode(),
      newPassword: NEW_PASSWORD,
    });
    expect(trail()).toEqual([
      ['update', 'core.user', { change: 'password_set', sessionsEnded: 0 }],
    ]);
  });

  it('records nothing for a password change that was refused', async () => {
    const userId = await account();
    audit.events.length = 0;
    expect(
      await codeOf(() =>
        accounts.changePassword({
          userId,
          currentPassword: WRONG,
          newPassword: NEW_PASSWORD,
        }),
      ),
    ).toBe(IDENTITY_ERRORS.CREDENTIALS_INVALID);
    expect(audit.events).toEqual([]);
  });

  it('records a passkey removed, and not one that was not there', async () => {
    const userId = await account();
    const device = new FakePasskeyDevice('credential-phone');
    const begun = await passkeys.beginRegistration({ userId });
    const passkey = await passkeys.finishRegistration({
      userId,
      challengeId: begun.challengeId,
      response: device.register(begun.options),
    });
    audit.events.length = 0;
    await passkeys.removePasskey({ userId, passkeyId: passkey.id });
    expect(
      await codeOf(() =>
        passkeys.removePasskey({ userId, passkeyId: passkey.id }),
      ),
    ).toBe(IDENTITY_ERRORS.PASSKEY_NOT_FOUND);
    expect(audit.events).toEqual([
      {
        userId,
        actorUserId: userId,
        action: 'delete',
        entityType: 'core.passkey',
        entityId: passkey.id,
        details: {},
      },
    ]);
  });

  it('never writes a phone number, an address, a password, a code or a token', async () => {
    const userId = await account();
    const tokens = await signIn();
    await codeOf(() => signIn(WRONG));
    clock.advance(120_000);
    await sessions.requestSignInCode({ identifier: PHONE });
    const code = lastCode();
    tokensOf(await sessions.signInWithCode({ identifier: PHONE, code }));
    await accounts.changePassword({
      userId,
      currentPassword: PASSWORD,
      newPassword: NEW_PASSWORD,
    });
    const written = JSON.stringify(audit.events);
    for (const secret of [
      PHONE,
      PHONE.slice(1),
      EMAIL,
      PASSWORD,
      NEW_PASSWORD,
      WRONG,
      code,
      tokens.accessToken,
      tokens.refreshToken,
      'Ada Example',
    ]) {
      expect(written).not.toContain(secret);
    }
  });

  describe('is written with the change, or not at all', () => {
    const broken: AccountAudit = {
      record: async () => {
        throw new Error('the audit log is down');
      },
    };

    it('lets nobody sign in without a record of it', async () => {
      const userId = await account();
      const failing = build(broken);
      await expect(
        failing.sessions.signInWithPassword({
          identifier: PHONE,
          password: PASSWORD,
        }),
      ).rejects.toThrow('the audit log is down');
      expect(
        await store.unitOfWork.run(() =>
          store.sessions.listLiveForUser(userId, clock.now().toISOString()),
        ),
      ).toEqual([]);
    });

    it('does not change a password without a record of it', async () => {
      const userId = await account();
      const failing = build(broken);
      await expect(
        failing.accounts.changePassword({
          userId,
          currentPassword: PASSWORD,
          newPassword: NEW_PASSWORD,
        }),
      ).rejects.toThrow('the audit log is down');
      // The old password still works.
      expect((await signIn(PASSWORD)).userId).toBe(userId);
      expect(await codeOf(() => signIn(NEW_PASSWORD))).toBe(
        IDENTITY_ERRORS.CREDENTIALS_INVALID,
      );
    });

    it('does not verify an identifier without a record of it', async () => {
      const failing = build(broken);
      await failing.accounts.signUp({ name: 'Ada Example', phone: PHONE });
      const code = lastCode();
      await expect(
        failing.accounts.verifyCode({ identifier: PHONE, code }),
      ).rejects.toThrow('the audit log is down');
      // Nothing was used up: the same code works once the log is back.
      const done = await accounts.verifyCode({ identifier: PHONE, code });
      expect(done.complete).toBe(true);
    });
  });

  it('works with no audit at all', async () => {
    ({ accounts, sessions, passkeys } = build(undefined));
    const userId = await account();
    const tokens = await signIn();
    await sessions.signOut({ userId, sessionId: tokens.sessionId });
    expect(audit.events).toEqual([]);
  });

  it('builds a chain that verifies, one per account, on the real audit log', async () => {
    const auditStore = new InMemoryAuditStore();
    const log = createAuditLog({
      store: auditStore,
      sha256: insecureTestHash,
      clock,
      newId: sequentialIds(10),
    });
    ({ accounts, sessions, passkeys } = build(createAccountAudit(log)));
    const ada = await account();
    await signIn();
    await codeOf(() => signIn(WRONG));
    const cy = await accounts.signUp({
      name: 'Cy Example',
      phone: '+237600000002',
    });
    await accounts.verifyCode({
      identifier: '+237600000002',
      code: lastCode(),
    });

    const adas = await log.list(accountAuditScope(ada));
    expect(adas.map((event) => [event.sequence, event.action])).toEqual([
      [1, 'update'],
      [2, 'login'],
      [3, 'login_failed'],
    ]);
    expect(await log.verify(accountAuditScope(ada))).toMatchObject({
      ok: true,
      checked: 3,
    });
    expect(await log.list(accountAuditScope(cy.userId))).toHaveLength(1);
  });
});
