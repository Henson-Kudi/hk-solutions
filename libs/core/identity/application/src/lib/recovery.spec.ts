import {
  createFakeEmailSender,
  createFakeSmsSender,
  createFakeWhatsAppSender,
  createMessenger,
} from '@hk/core/comms/application';
import { IDENTITY_ERRORS, type Passkey } from '@hk/core/identity/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { FixedClock, isDomainError } from '@hk/platform/universal';
import { createAccounts, type Accounts } from './accounts';
import { createAuthenticators, type Authenticators } from './authenticators';
import {
  createFakeBusinessOwnership,
  createInMemoryIdentityStore,
  createRecordingAccountAudit,
  createRecordingRecoveryNotices,
  createRecordingSecurityAlerts,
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
import { createRecovery, type Recovery } from './recovery';
import { recoveryConformance } from './recovery-conformance';
import { createSessions, type Sessions } from './sessions';

// Every name, phone number, email and password in this file is invented.

const PHONE = '+237600000601';
const EMAIL = 'recovery-person@example.test';
const STRANGER_PHONE = '+237600000699';
const PASSWORD = 'Harbour71-green'; // gitleaks:allow (made up for the tests)
const START = '2026-12-11T10:00:00.000Z';
const HOUR = 60 * 60;
const DAY = 24 * HOUR;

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

describe('tier 2 recovery (ADR 0087, ADR 0090)', () => {
  let store: InMemoryIdentityStore;
  let clock: FixedClock;
  let otpCodec: ReturnType<typeof createTestOtpCodec>;
  let tokenCodec: ReturnType<typeof createTestTokenCodec>;
  let totp: ReturnType<typeof createTestTotpEngine>;
  let audit: ReturnType<typeof createRecordingAccountAudit>;
  let notices: ReturnType<typeof createRecordingRecoveryNotices>;
  let alerts: ReturnType<typeof createRecordingSecurityAlerts>;
  let ownership: ReturnType<typeof createFakeBusinessOwnership>;
  let authenticators: Authenticators;
  let accounts: Accounts;
  let sessions: Sessions;
  let recovery: Recovery;
  let userId: string;

  const wait = (seconds: number): void => clock.advance(seconds * 1000);
  const lastCode = (): string =>
    otpCodec.issued[otpCodec.issued.length - 1] as string;

  const turnOnAuthenticator = async (): Promise<void> => {
    const prepared = await authenticators.prepare({ userId });
    await authenticators.check({
      userId,
      code: totp.codeAt(prepared.secret, clock.now()),
    });
    await authenticators.turnOn({ userId });
  };

  const addPasskey = async (n: number, name: string): Promise<Passkey> => {
    const passkey: Passkey = {
      id: `018f0000-0000-7000-8000-0000000f0f0${n}`,
      userId,
      credentialId: `credential-${n}`,
      publicKey: `public-key-${n}`,
      signCount: 0,
      transports: ['internal'],
      multiDevice: true,
      backedUp: true,
      name,
      createdAt: clock.now().toISOString(),
      lastUsedAt: null,
    };
    await store.passkeys.create(passkey);
    return passkey;
  };

  /** Asks for a recovery code at `identifier` and starts the recovery with it. */
  const start = async (identifier = PHONE) => {
    await recovery.requestRecoveryCode({ identifier });
    return recovery.startRecovery({ identifier, code: lastCode() });
  };

  /** Asks for a fresh code at `identifier` and completes with it. */
  const complete = async (identifier = PHONE) => {
    await recovery.requestRecoveryCode({ identifier });
    return recovery.completeRecovery({ identifier, code: lastCode() });
  };

  const cancelTokenOf = (index = 0): string => {
    const notice = notices.sent.filter((item) => item.kind === 'started')[
      index
    ];
    if (!notice || notice.kind !== 'started') throw new Error('no notice');
    return notice.cancelToken;
  };

  const signIn = () =>
    sessions.signInWithPassword({
      identifier: EMAIL,
      password: PASSWORD,
      deviceName: 'Laptop',
    });

  beforeEach(async () => {
    store = createInMemoryIdentityStore();
    clock = new FixedClock(START);
    otpCodec = createTestOtpCodec();
    tokenCodec = createTestTokenCodec();
    totp = createTestTotpEngine();
    audit = createRecordingAccountAudit();
    notices = createRecordingRecoveryNotices();
    alerts = createRecordingSecurityAlerts();
    ownership = createFakeBusinessOwnership();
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
      newId: sequentialIds(7),
      appName: 'HK',
      audit,
    };
    accounts = createAccounts({ ...shared, authenticators: null });
    // Sign-in in one step: these tests are about recovery, not sign-in.
    sessions = createSessions({
      strongFactors: createFixedStrongFactors(),
      ...shared,
      tokenCodec,
      pendingSignIns: store.pendingSignIns,
      authenticators: null,
    });
    recovery = createRecovery({
      ...shared,
      recoveries: store.recoveries,
      authenticators: store.authenticators,
      backupCodes: store.backupCodes,
      passkeys: store.passkeys,
      tokenCodec,
      ownership,
      notices,
      alerts,
    });
    ({ userId } = await accounts.signUp({
      name: 'Ama Example',
      phone: PHONE,
      email: EMAIL,
      password: PASSWORD,
      locale: 'fr',
    }));
    await accounts.verifyCode({ identifier: PHONE, code: lastCode() });
    await accounts.verifyCode({ identifier: EMAIL, code: lastCode() });
  });

  describe('asking for a code', () => {
    it('sends a recovery code to a verified phone number', async () => {
      const sent = await recovery.requestRecoveryCode({ identifier: PHONE });
      expect(sent).toMatchObject({ kind: 'phone', channel: 'sms' });
      expect(
        await store.otps.sentTimes(
          { kind: 'phone', value: PHONE },
          'recovery',
          START,
        ),
      ).toEqual([START]);
    });

    it('answers the same for a number with no account, and sends nothing', async () => {
      const before = otpCodec.issued.length;
      const sent = await recovery.requestRecoveryCode({
        identifier: STRANGER_PHONE,
      });
      expect(sent).toMatchObject({ kind: 'phone', channel: 'sms' });
      expect(otpCodec.issued).toHaveLength(before);
    });
  });

  describe('starting', () => {
    it('is refused, once the code is right, to a person with no strong factor to lose', async () => {
      expect(await codeOf(() => start())).toBe(
        IDENTITY_ERRORS.RECOVERY_NOT_NEEDED,
      );
      expect(store.recoveries.all()).toEqual([]);
      expect(notices.sent).toEqual([]);
      expect(alerts.raised).toEqual([]);
    });

    it('waits 72 hours, tells every verified phone number and email, and alerts', async () => {
      await turnOnAuthenticator();
      const view = await start();
      expect(view).toEqual({
        recoveryId: expect.any(String),
        readyAt: '2026-12-14T10:00:00.000Z',
        expiresAt: '2026-12-21T10:00:00.000Z',
      });
      const [stored] = store.recoveries.all();
      expect(stored).toMatchObject({
        id: view.recoveryId,
        userId,
        identifier: { kind: 'phone', value: PHONE },
        status: 'open',
        startedAt: START,
      });
      expect(notices.sent).toEqual([
        {
          kind: 'started',
          recoveryId: view.recoveryId,
          userId,
          identifiers: [
            { kind: 'phone', value: PHONE },
            { kind: 'email', value: EMAIL },
          ],
          locale: 'fr',
          readyAt: view.readyAt,
          cancelToken: expect.stringMatching(/^test-recovery_cancel-token-/),
        },
      ]);
      // Only a hash of the cancel token is kept.
      expect(stored?.cancelTokenHash).toBe(tokenCodec.hash(cancelTokenOf()));
      expect(JSON.stringify(store.recoveries.all())).not.toContain(
        cancelTokenOf(),
      );
      expect(alerts.raised).toEqual([
        {
          event: 'recovery_started',
          userId,
          recoveryId: view.recoveryId,
          repeat: false,
        },
      ]);
      const recorded = audit.events.filter(
        (event) => event.entityType === 'core.recovery',
      );
      expect(recorded).toEqual([
        {
          userId,
          actorUserId: userId,
          action: 'create',
          entityType: 'core.recovery',
          entityId: view.recoveryId,
          details: {
            kind: 'phone',
            readyAt: view.readyAt,
            owner: false,
            repeat: false,
          },
        },
      ]);
      expect(JSON.stringify(audit.events)).not.toContain(PHONE);
    });

    it('waits seven days for the owner of an open business', async () => {
      await addPasskey(1, 'Work phone');
      ownership.owners.add(userId);
      expect((await start(EMAIL)).readyAt).toBe('2026-12-18T10:00:00.000Z');
    });

    it('starts nothing with a wrong code', async () => {
      await turnOnAuthenticator();
      await recovery.requestRecoveryCode({ identifier: PHONE });
      expect(
        await codeOf(() =>
          recovery.startRecovery({ identifier: PHONE, code: '000000' }),
        ),
      ).toBe(IDENTITY_ERRORS.OTP_INVALID);
      expect(store.recoveries.all()).toEqual([]);
    });

    it('answers a number with no account as an expired code', async () => {
      expect(
        await codeOf(() =>
          recovery.startRecovery({
            identifier: STRANGER_PHONE,
            code: '123456',
          }),
        ),
      ).toBe(IDENTITY_ERRORS.OTP_EXPIRED);
    });

    it('allows one open recovery per person', async () => {
      await turnOnAuthenticator();
      await start();
      const error = await failure(() => start(EMAIL));
      expect(error.code).toBe(IDENTITY_ERRORS.RECOVERY_OPEN);
      expect(error.details).toEqual({ readyAt: '2026-12-14T10:00:00.000Z' });
      expect(store.recoveries.all()).toHaveLength(1);
    });

    it('starts again once the open one expired unfinished, and marks that one expired', async () => {
      await turnOnAuthenticator();
      const first = await start();
      wait(72 * HOUR + 7 * DAY);
      const second = await start();
      expect(
        store.recoveries.all().map((item) => [item.id, item.status]),
      ).toEqual([
        [first.recoveryId, 'expired'],
        [second.recoveryId, 'open'],
      ]);
      // The second within 90 days raises the extra alert.
      expect(alerts.raised.at(-1)).toMatchObject({
        event: 'recovery_started',
        repeat: true,
      });
    });
  });

  describe('completing', () => {
    beforeEach(async () => {
      await turnOnAuthenticator();
      await addPasskey(1, 'Work phone');
      await addPasskey(2, 'Laptop key');
    });

    it('waits until the wait is over', async () => {
      await start();
      wait(72 * HOUR - 1);
      const error = await failure(() => complete());
      expect(error.code).toBe(IDENTITY_ERRORS.RECOVERY_WAITING);
      expect(error.details).toEqual({ readyAt: '2026-12-14T10:00:00.000Z' });
      expect(await store.authenticators.find(userId)).not.toBeNull();
    });

    it('removes the authenticator, backup codes and every passkey, ends every session, and lifts the lockout', async () => {
      const tokens = tokensOf(await signIn());
      await store.passwordAttempts.save(userId, {
        count: 5,
        lastAttemptAt: START,
        lockedUntil: '2026-12-31T10:00:00.000Z',
      });
      const { recoveryId } = await start();
      wait(72 * HOUR);
      expect(await complete()).toEqual({ userId, removedPasskeys: 2 });

      expect(await store.authenticators.find(userId)).toBeNull();
      expect(await store.backupCodes.left(userId)).toBe(0);
      expect(await store.passkeys.listForUser(userId)).toEqual([]);
      expect(await store.sessions.findById(tokens.sessionId)).toMatchObject({
        revokeReason: 'recovered',
      });
      expect(store.recoveries.all()).toEqual([
        expect.objectContaining({
          id: recoveryId,
          status: 'completed',
          endedAt: clock.now().toISOString(),
          cancelledBy: null,
        }),
      ]);
      expect(notices.sent.at(-1)).toMatchObject({
        kind: 'completed',
        recoveryId,
        removedPasskeys: ['Work phone', 'Laptop key'],
      });
      expect(alerts.raised.at(-1)).toEqual({
        event: 'recovery_completed',
        userId,
        recoveryId,
      });
      expect(audit.events.at(-1)).toMatchObject({
        action: 'update',
        entityType: 'core.recovery',
        details: {
          status: 'completed',
          passkeysRemoved: 2,
          authenticatorRemoved: true,
          sessionsEnded: 1,
        },
      });
      // The person signs in with a password or a code again.
      expect(await store.passwordAttempts.read(userId)).toMatchObject({
        count: 0,
        lockedUntil: null,
      });
      expect(tokensOf(await signIn()).userId).toBe(userId);
    });

    it('is completed only from the phone number or email it was started with', async () => {
      await start(PHONE);
      wait(72 * HOUR);
      expect(await codeOf(() => complete(EMAIL))).toBe(
        IDENTITY_ERRORS.RECOVERY_NOT_FOUND,
      );
      expect(await store.passkeys.listForUser(userId)).toHaveLength(2);
    });

    it('cannot be completed once it expired', async () => {
      await start();
      wait(72 * HOUR + 7 * DAY);
      expect(await codeOf(() => complete())).toBe(
        IDENTITY_ERRORS.RECOVERY_NOT_FOUND,
      );
      expect(await store.authenticators.find(userId)).not.toBeNull();
    });

    it('cannot be completed with no recovery started', async () => {
      expect(await codeOf(() => complete())).toBe(
        IDENTITY_ERRORS.RECOVERY_NOT_FOUND,
      );
    });

    it('leaves a wrong code counted and nothing removed', async () => {
      await start();
      wait(72 * HOUR);
      await recovery.requestRecoveryCode({ identifier: PHONE });
      expect(
        await codeOf(() =>
          recovery.completeRecovery({ identifier: PHONE, code: '000000' }),
        ),
      ).toBe(IDENTITY_ERRORS.OTP_INVALID);
      expect(await store.passkeys.listForUser(userId)).toHaveLength(2);
    });
  });

  describe('cancelling', () => {
    beforeEach(turnOnAuthenticator);

    it('by the link in a notice, by whoever holds the message', async () => {
      const { recoveryId } = await start();
      await recovery.cancelRecoveryByLink({ token: cancelTokenOf() });
      expect(store.recoveries.all()).toEqual([
        expect.objectContaining({
          status: 'cancelled',
          cancelledBy: 'link',
          endedAt: START,
        }),
      ]);
      expect(notices.sent.at(-1)).toMatchObject({
        kind: 'cancelled',
        recoveryId,
        identifiers: [
          { kind: 'phone', value: PHONE },
          { kind: 'email', value: EMAIL },
        ],
      });
      expect(alerts.raised.at(-1)).toEqual({
        event: 'recovery_cancelled',
        userId,
        recoveryId,
        by: 'link',
      });
      expect(audit.events.at(-1)).toMatchObject({
        actorUserId: null,
        details: { status: 'cancelled', by: 'link' },
      });
    });

    it('answers a second tap of the link the same, and tells nobody twice', async () => {
      await start();
      await recovery.cancelRecoveryByLink({ token: cancelTokenOf() });
      const told = notices.sent.length;
      await recovery.cancelRecoveryByLink({ token: cancelTokenOf() });
      expect(notices.sent).toHaveLength(told);
    });

    it('refuses an unknown link', async () => {
      expect(
        await codeOf(() =>
          recovery.cancelRecoveryByLink({
            token: 'test-recovery_cancel-token-9999',
          }),
        ),
      ).toBe(IDENTITY_ERRORS.RECOVERY_NOT_FOUND);
    });

    it('says a completed recovery is too late to cancel', async () => {
      await start();
      wait(72 * HOUR);
      await complete();
      expect(
        await codeOf(() =>
          recovery.cancelRecoveryByLink({ token: cancelTokenOf() }),
        ),
      ).toBe(IDENTITY_ERRORS.RECOVERY_COMPLETED);
    });

    it('stops it being completed', async () => {
      await start();
      await recovery.cancelRecoveryByLink({ token: cancelTokenOf() });
      wait(72 * HOUR);
      expect(await codeOf(() => complete())).toBe(
        IDENTITY_ERRORS.RECOVERY_NOT_FOUND,
      );
      expect(await store.authenticators.find(userId)).not.toBeNull();
    });

    it('blocks another start for a day, then allows it, with the extra alert', async () => {
      await start();
      wait(HOUR);
      await recovery.cancelRecovery({ userId });
      // The block runs a day from the cancel, not from the start.
      wait(24 * HOUR - 30);
      const error = await failure(() => start());
      expect(error.code).toBe(IDENTITY_ERRORS.RECOVERY_BLOCKED);
      expect(error.details).toEqual({ retryAfterSeconds: 30 });
      wait(30);
      // The refusal did not use the code up: it still starts the recovery.
      await recovery.startRecovery({ identifier: PHONE, code: lastCode() });
      expect(alerts.raised.at(-1)).toMatchObject({
        event: 'recovery_started',
        repeat: true,
      });
    });

    it('from a session of the person, and says when none is open', async () => {
      expect(await codeOf(() => recovery.cancelRecovery({ userId }))).toBe(
        IDENTITY_ERRORS.RECOVERY_NOT_FOUND,
      );
      await start();
      await recovery.cancelRecovery({ userId });
      expect(store.recoveries.all()[0]).toMatchObject({
        status: 'cancelled',
        cancelledBy: 'session',
      });
      expect(audit.events.at(-1)).toMatchObject({ actorUserId: userId });
    });

    it('when the person signs in with a strong factor, quietly when none is open', async () => {
      expect(await recovery.cancelRecoveryOnSignIn({ userId })).toBe(false);
      await start();
      expect(await recovery.cancelRecoveryOnSignIn({ userId })).toBe(true);
      expect(store.recoveries.all()[0]).toMatchObject({
        status: 'cancelled',
        cancelledBy: 'sign_in',
      });
    });

    it('does not cancel one that expired: it is marked expired, and nobody is told', async () => {
      await start();
      wait(72 * HOUR + 7 * DAY);
      const told = notices.sent.length;
      expect(await recovery.cancelRecoveryOnSignIn({ userId })).toBe(false);
      expect(store.recoveries.all()[0]).toMatchObject({
        status: 'expired',
        cancelledBy: null,
      });
      expect(notices.sent).toHaveLength(told);
    });
  });

  describe('the open recovery, for the account page', () => {
    beforeEach(turnOnAuthenticator);

    it('is shown while waiting or ready, and not once it ended or expired', async () => {
      expect(await recovery.openRecovery({ userId })).toBeNull();
      const view = await start();
      expect(await recovery.openRecovery({ userId })).toEqual(view);
      wait(72 * HOUR);
      expect(await recovery.openRecovery({ userId })).toEqual(view);
      wait(7 * DAY);
      expect(await recovery.openRecovery({ userId })).toBeNull();
    });
  });
});

describe('in-memory recovery storage conformance', () => {
  for (const testCase of recoveryConformance) {
    it(testCase.name, async () => {
      const store = createInMemoryIdentityStore();
      await testCase.run({
        recoveries: store.recoveries,
        within: store.unitOfWork.run,
        ensureUser: async () => undefined,
      });
    });
  }
});
