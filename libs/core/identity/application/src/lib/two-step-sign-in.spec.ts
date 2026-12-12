import {
  createFakeEmailSender,
  createFakeSmsSender,
  createFakeWhatsAppSender,
  createMessenger,
} from '@hk/core/comms/application';
import { IDENTITY_ERRORS } from '@hk/core/identity/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { FixedClock, isDomainError } from '@hk/platform/universal';
import { createAccounts, type Accounts } from './accounts';
import { createAuthenticators, type Authenticators } from './authenticators';
import {
  createInMemoryIdentityStore,
  createRecordingAccountAudit,
  createTestBackupCodeMaker,
  createTestOtpCodec,
  createTestTokenCodec,
  createTestTotpEngine,
  insecureTestPasswordHasher,
  testSecretBox,
  tokensOf,
  type InMemoryIdentityStore,
  createFixedStrongFactors,
} from './in-memory';
import { pendingSignInConformance } from './pending-sign-in-conformance';
import {
  createSessions,
  type PendingSecondStep,
  type Sessions,
  type SignInResult,
} from './sessions';

// Every name, phone number and password in this file is invented.

const PHONE = '+237600000301';
const PASSWORD = 'Harbour71-green'; // gitleaks:allow (made up for the tests)
const NEW_PASSWORD = 'Lantern58-amber'; // gitleaks:allow (made up for the tests)
const START = '2026-12-11T10:00:00.000Z';

const failure = async (action: () => Promise<unknown>) => {
  try {
    await action();
  } catch (error) {
    if (isDomainError(error)) return error;
    throw error;
  }
  throw new Error('nothing was thrown');
};
const codeOf = async (action: () => Promise<unknown>): Promise<string> =>
  (await failure(action)).code;

const secondStepOf = (result: SignInResult): PendingSecondStep => {
  if (result.outcome !== 'second_step') {
    throw new Error('the sign-in did not ask for a second step');
  }
  return result.secondStep;
};

describe('signing in in two steps (ADR 0087, ADR 0088)', () => {
  let store: InMemoryIdentityStore;
  let clock: FixedClock;
  let otpCodec: ReturnType<typeof createTestOtpCodec>;
  let tokenCodec: ReturnType<typeof createTestTokenCodec>;
  let totp: ReturnType<typeof createTestTotpEngine>;
  let audit: ReturnType<typeof createRecordingAccountAudit>;
  let authenticators: Authenticators;
  let accounts: Accounts;
  let sessions: Sessions;
  let userId: string;
  /** Whom the strong-sign-in hook was called for (ADR 0090). */
  let strongSignIns: string[];

  const wait = (seconds: number): void => clock.advance(seconds * 1000);
  const lastCode = (): string =>
    otpCodec.issued[otpCodec.issued.length - 1] as string;

  /** The secret of the person's app, once it is on. */
  let secret: string;
  let backupCodes: string[];
  /** What the app shows now. */
  const appCode = (): string => totp.codeAt(secret, clock.now());
  /** Six digits the app does not show now, nor a step either side. */
  const wrongAppCode = (): string => {
    for (let n = 0; ; n += 1) {
      const code = String(n).padStart(6, '0');
      if (totp.matchStep({ secret, code, at: clock.now() }) === null) {
        return code;
      }
    }
  };

  const turnOnAuthenticator = async (): Promise<void> => {
    const prepared = await authenticators.prepare({ userId });
    secret = prepared.secret;
    backupCodes = prepared.backupCodes;
    await authenticators.check({ userId, code: appCode() });
    await authenticators.turnOn({ userId });
    // The code used to check is spent: the next one is a new step.
    wait(30);
  };

  const signIn = (password = PASSWORD) =>
    sessions.signInWithPassword({
      identifier: PHONE,
      password,
      deviceName: 'Field phone',
    });

  const passwordCount = async (): Promise<number> =>
    (await store.passwordAttempts.read(userId)).count;

  beforeEach(async () => {
    store = createInMemoryIdentityStore();
    strongSignIns = [];
    clock = new FixedClock(START);
    otpCodec = createTestOtpCodec();
    tokenCodec = createTestTokenCodec();
    totp = createTestTotpEngine();
    audit = createRecordingAccountAudit();
    authenticators = createAuthenticators({
      strongFactors: createFixedStrongFactors(),
      users: store.users,
      authenticators: store.authenticators,
      backupCodes: store.backupCodes,
      unitOfWork: store.unitOfWork,
      totp,
      secretBox: testSecretBox,
      makeBackupCode: createTestBackupCodeMaker(),
      otpCodec,
      clock,
      appName: 'HK',
      audit,
    });
    const shared = {
      users: store.users,
      otps: store.otps,
      sessions: store.sessions,
      passwordAttempts: store.passwordAttempts,
      identifierChanges: store.identifierChanges,
      unitOfWork: store.unitOfWork,
      passwordHasher: insecureTestPasswordHasher,
      otpCodec,
      messenger: createMessenger({
        sms: createFakeSmsSender(clock),
        whatsapp: createFakeWhatsAppSender(clock),
        email: createFakeEmailSender(clock),
      }),
      clock,
      newId: sequentialIds(5),
      appName: 'HK',
      audit,
      pendingSignIns: store.pendingSignIns,
      authenticators,
      afterStrongSignIn: async (id: string) => {
        strongSignIns.push(id);
      },
    };
    accounts = createAccounts(shared);
    sessions = createSessions({
      strongFactors: createFixedStrongFactors(),
      ...shared,
      tokenCodec,
    });
    ({ userId } = await accounts.signUp({
      name: 'Kofi Example',
      phone: PHONE,
      password: PASSWORD,
      locale: 'en',
    }));
    await accounts.verifyCode({ identifier: PHONE, code: lastCode() });
  });

  describe('without an authenticator', () => {
    it('signs in in one step, as before', async () => {
      const tokens = tokensOf(await signIn());
      expect(await store.sessions.findById(tokens.sessionId)).toMatchObject({
        method: 'password',
        secondStep: null,
      });
      expect(store.pendingSignIns.all()).toEqual([]);
      // A password alone is not a strong factor: a recovery stays open.
      expect(strongSignIns).toEqual([]);
    });
  });

  describe('with an authenticator', () => {
    beforeEach(turnOnAuthenticator);

    it('answers a right password with the second step, not a session', async () => {
      const step = secondStepOf(await signIn());
      expect(step).toEqual({
        token: expect.stringMatching(/^test-sign_in-token-/),
        expiresAt: '2026-12-11T10:05:30.000Z',
        methods: ['authenticator', 'backup_code'],
      });
      expect(store.sessions.allPairs()).toEqual([]);
      // Only a hash of the token is kept.
      const [pending] = store.pendingSignIns.all();
      expect(pending).toMatchObject({
        userId,
        method: 'password',
        deviceName: 'Field phone',
        checks: 0,
        tokenHash: tokenCodec.hash(step.token),
      });
      expect(JSON.stringify(store.pendingSignIns.all())).not.toContain(
        step.token,
      );
    });

    it('starts the session with a code from the app, and keeps both factors on record', async () => {
      const { token } = secondStepOf(await signIn());
      const tokens = await sessions.finishSignIn({ token, code: appCode() });
      expect(tokens.userId).toBe(userId);
      expect(await store.sessions.findById(tokens.sessionId)).toMatchObject({
        method: 'password',
        secondStep: 'authenticator',
        deviceName: 'Field phone',
      });
      expect(store.pendingSignIns.all()).toEqual([]);
      expect(audit.events.at(-1)).toMatchObject({
        action: 'login',
        details: { method: 'password', secondStep: 'authenticator' },
      });
      // The app is a strong factor: an open recovery is cancelled.
      expect(strongSignIns).toEqual([userId]);
    });

    it('starts the session with a backup code, which then no longer works', async () => {
      const code = backupCodes[0] as string;
      const first = secondStepOf(await signIn());
      const tokens = await sessions.finishSignIn({
        token: first.token,
        code,
      });
      expect(await store.sessions.findById(tokens.sessionId)).toMatchObject({
        secondStep: 'backup_code',
      });
      const second = secondStepOf(await signIn());
      expect(
        await codeOf(() =>
          sessions.finishSignIn({ token: second.token, code }),
        ),
      ).toBe(IDENTITY_ERRORS.SECOND_STEP_INVALID);
    });

    it('takes a token once', async () => {
      const { token } = secondStepOf(await signIn());
      await sessions.finishSignIn({ token, code: appCode() });
      wait(30);
      expect(
        await codeOf(() => sessions.finishSignIn({ token, code: appCode() })),
      ).toBe(IDENTITY_ERRORS.SECOND_STEP_EXPIRED);
      expect(store.sessions.allPairs()).toHaveLength(1);
    });

    it('takes a code from the app once, even on another sign-in', async () => {
      const code = appCode();
      const first = secondStepOf(await signIn());
      await sessions.finishSignIn({ token: first.token, code });
      const second = secondStepOf(await signIn());
      expect(
        await codeOf(() =>
          sessions.finishSignIn({ token: second.token, code }),
        ),
      ).toBe(IDENTITY_ERRORS.SECOND_STEP_INVALID);
    });

    it('refuses a wrong code, counts it with the wrong passwords, and records it', async () => {
      const { token } = secondStepOf(await signIn());
      const before = await passwordCount();
      const error = await failure(() =>
        sessions.finishSignIn({ token, code: wrongAppCode() }),
      );
      expect(error.code).toBe(IDENTITY_ERRORS.SECOND_STEP_INVALID);
      expect(error.details).toEqual({ attemptsLeft: 4 });
      expect(await passwordCount()).toBe(before + 1);
      expect(store.sessions.allPairs()).toEqual([]);
      expect(audit.events.at(-1)).toMatchObject({
        action: 'login_failed',
        details: {
          method: 'password',
          secondStep: 'authenticator',
          locked: false,
        },
      });
    });

    it('keeps the count of wrong passwords until the second step is done', async () => {
      await failure(() => signIn('Harbour71-wrong'));
      const { token } = secondStepOf(await signIn());
      expect(await passwordCount()).toBe(2);
      await sessions.finishSignIn({ token, code: appCode() });
      expect(await passwordCount()).toBe(0);
    });

    it('ends a token after five wrong codes', async () => {
      const { token } = secondStepOf(await signIn());
      for (let n = 0; n < 5; n += 1) {
        expect(
          await codeOf(() =>
            sessions.finishSignIn({ token, code: wrongAppCode() }),
          ),
        ).toBe(IDENTITY_ERRORS.SECOND_STEP_INVALID);
      }
      expect(
        await codeOf(() => sessions.finishSignIn({ token, code: appCode() })),
      ).toBe(IDENTITY_ERRORS.SECOND_STEP_EXPIRED);
      expect(store.pendingSignIns.all()).toEqual([]);
    });

    it('does not let new sign-ins buy more guesses: the lockout covers them all', async () => {
      // Each right password counts, and so does each wrong code, and the
      // count is not cleared until a session starts: the tenth locks.
      const first = secondStepOf(await signIn());
      for (let n = 0; n < 4; n += 1) {
        await failure(() =>
          sessions.finishSignIn({ token: first.token, code: wrongAppCode() }),
        );
      }
      const second = secondStepOf(await signIn());
      for (let n = 0; n < 4; n += 1) {
        await failure(() =>
          sessions.finishSignIn({ token: second.token, code: wrongAppCode() }),
        );
      }
      expect(await passwordCount()).toBe(10);
      expect(await codeOf(() => signIn())).toBe(IDENTITY_ERRORS.ACCOUNT_LOCKED);
      expect(
        await codeOf(() =>
          sessions.finishSignIn({ token: second.token, code: appCode() }),
        ),
      ).toBe(IDENTITY_ERRORS.ACCOUNT_LOCKED);
      expect(store.sessions.allPairs()).toEqual([]);
    });

    it('lets a token wait five minutes', async () => {
      const { token } = secondStepOf(await signIn());
      wait(5 * 60);
      expect(
        await codeOf(() => sessions.finishSignIn({ token, code: appCode() })),
      ).toBe(IDENTITY_ERRORS.SECOND_STEP_EXPIRED);
      expect(store.pendingSignIns.all()).toEqual([]);
    });

    it('treats an unknown token as expired, and counts nothing', async () => {
      for (const token of ['test-sign_in-token-9999', 'short', '']) {
        expect(
          await codeOf(() => sessions.finishSignIn({ token, code: appCode() })),
        ).toBe(IDENTITY_ERRORS.SECOND_STEP_EXPIRED);
      }
      expect(await passwordCount()).toBe(0);
    });

    it('asks for the second step after a sign-in code too, and the code is used up', async () => {
      await sessions.requestSignInCode({ identifier: PHONE });
      const code = lastCode();
      const { token } = secondStepOf(
        await sessions.signInWithCode({ identifier: PHONE, code }),
      );
      expect(
        await codeOf(() =>
          sessions.signInWithCode({ identifier: PHONE, code }),
        ),
      ).toBe(IDENTITY_ERRORS.OTP_EXPIRED);
      const tokens = await sessions.finishSignIn({ token, code: appCode() });
      expect(await store.sessions.findById(tokens.sessionId)).toMatchObject({
        method: 'otp',
        secondStep: 'authenticator',
      });
    });
  });

  describe('resetting the password', () => {
    const reset = (secondStepCode?: string | null, code = lastCode()) =>
      accounts.resetPassword({
        identifier: PHONE,
        code,
        newPassword: NEW_PASSWORD,
        secondStepCode,
      });
    const passwordIs = async (password: string): Promise<boolean> =>
      insecureTestPasswordHasher.verify(
        password,
        (await store.users.passwordHashOf(userId)) as string,
      );

    it('needs only the reset code without an authenticator', async () => {
      await accounts.requestPasswordReset({ identifier: PHONE });
      await reset();
      expect(await passwordIs(NEW_PASSWORD)).toBe(true);
    });

    describe('with an authenticator', () => {
      beforeEach(turnOnAuthenticator);

      it('asks for the second step once the reset code is right, and keeps the reset code', async () => {
        await accounts.requestPasswordReset({ identifier: PHONE });
        const resetCode = lastCode();
        expect(await codeOf(() => reset(null, resetCode))).toBe(
          IDENTITY_ERRORS.SECOND_STEP_REQUIRED,
        );
        expect(await passwordIs(PASSWORD)).toBe(true);
        await reset(appCode(), resetCode);
        expect(await passwordIs(NEW_PASSWORD)).toBe(true);
      });

      it('says nothing about the authenticator to someone with a wrong reset code', async () => {
        await accounts.requestPasswordReset({ identifier: PHONE });
        expect(await codeOf(() => reset(null, '000000'))).toBe(
          IDENTITY_ERRORS.OTP_INVALID,
        );
      });

      it('refuses a wrong second step, counts it, records it, and keeps the reset code', async () => {
        await accounts.requestPasswordReset({ identifier: PHONE });
        const resetCode = lastCode();
        const error = await failure(() => reset(wrongAppCode(), resetCode));
        expect(error.code).toBe(IDENTITY_ERRORS.SECOND_STEP_INVALID);
        expect(error.details).toEqual({ attemptsLeft: 9 });
        expect(await passwordIs(PASSWORD)).toBe(true);
        expect(await passwordCount()).toBe(1);
        expect(audit.events.at(-1)).toMatchObject({
          action: 'login_failed',
          details: { method: 'password_reset', locked: false },
        });
        await reset(appCode(), resetCode);
        expect(await passwordIs(NEW_PASSWORD)).toBe(true);
        expect(await passwordCount()).toBe(0);
      });

      it('takes a backup code as the second step', async () => {
        await accounts.requestPasswordReset({ identifier: PHONE });
        await reset(backupCodes[1]);
        expect(await passwordIs(NEW_PASSWORD)).toBe(true);
      });

      it('locks after ten wrong second steps', async () => {
        await accounts.requestPasswordReset({ identifier: PHONE });
        const resetCode = lastCode();
        for (let n = 0; n < 10; n += 1) {
          expect(await codeOf(() => reset(wrongAppCode(), resetCode))).toBe(
            IDENTITY_ERRORS.SECOND_STEP_INVALID,
          );
        }
        expect(await codeOf(() => reset(appCode(), resetCode))).toBe(
          IDENTITY_ERRORS.ACCOUNT_LOCKED,
        );
        expect(await passwordIs(PASSWORD)).toBe(true);
      });

      it('does not let a stranger without the reset code run up the count', async () => {
        await accounts.requestPasswordReset({ identifier: PHONE });
        for (let n = 0; n < 3; n += 1) {
          await failure(() => reset(wrongAppCode(), '000000'));
        }
        expect(await passwordCount()).toBe(0);
      });
    });
  });
});

describe('in-memory pending sign-in storage conformance', () => {
  for (const testCase of pendingSignInConformance) {
    it(testCase.name, async () => {
      const store = createInMemoryIdentityStore();
      await testCase.run({
        pendingSignIns: store.pendingSignIns,
        within: store.unitOfWork.run,
        ensureUser: async () => undefined,
      });
    });
  }
});
