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
import { identifierChangeConformance } from './identifier-change-conformance';
import {
  createIdentifierChanges,
  type IdentifierChanges,
} from './identifier-changes';
import {
  createFakeBusinessOwnership,
  createInMemoryIdentityStore,
  createRecordingAccountAudit,
  createRecordingIdentifierChangeNotices,
  createRecordingRecoveryNotices,
  createRecordingSecurityAlerts,
  createTestBackupCodeMaker,
  createTestOtpCodec,
  createTestTokenCodec,
  createTestTotpEngine,
  insecureTestPasswordHasher,
  testSecretBox,
  type InMemoryIdentityStore,
  createFixedStrongFactors,
} from './in-memory';
import { createRecovery, type Recovery } from './recovery';
import { createSessions, type Sessions } from './sessions';

// Every name, phone number, email and password in this file is invented.

const PHONE = '+237600000701';
const NEW_PHONE = '+237600000702';
const EMAIL = 'change-person@example.test';
const NEW_EMAIL = 'change-person-new@example.test';
const OTHER_PHONE = '+237600000703';
const PASSWORD = 'Meadow42-copper'; // gitleaks:allow (made up for the tests)
const START = '2026-12-12T10:00:00.000Z';
const DAY = 24 * 60 * 60;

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

describe('adding or changing a phone number or email (ADR 0087, ADR 0092)', () => {
  let store: InMemoryIdentityStore;
  let clock: FixedClock;
  let otpCodec: ReturnType<typeof createTestOtpCodec>;
  let tokenCodec: ReturnType<typeof createTestTokenCodec>;
  let totp: ReturnType<typeof createTestTotpEngine>;
  let audit: ReturnType<typeof createRecordingAccountAudit>;
  let notices: ReturnType<typeof createRecordingIdentifierChangeNotices>;
  let alerts: ReturnType<typeof createRecordingSecurityAlerts>;
  let authenticators: Authenticators;
  let accounts: Accounts;
  let sessions: Sessions;
  let changes: IdentifierChanges;
  let recovery: Recovery;
  let userId: string;

  const wait = (seconds: number): void => clock.advance(seconds * 1000);
  const lastCode = (): string =>
    otpCodec.issued[otpCodec.issued.length - 1] as string;

  /** Asks for a code at `identifier` and changes to it with the code. */
  const change = async (identifier: string, who = userId) => {
    await changes.requestIdentifierCode({ userId: who, identifier });
    return changes.changeIdentifier({
      userId: who,
      identifier,
      code: lastCode(),
    });
  };

  const cancelTokenOf = (index = 0): string => {
    const notice = notices.sent.filter((item) => item.kind === 'made')[index];
    if (!notice || notice.kind !== 'made') throw new Error('no notice');
    return notice.cancelToken;
  };

  const identifiersOf = async (id = userId) =>
    (await store.users.findById(id))?.identifiers.map((item) => ({
      kind: item.kind,
      value: item.value,
      verified: item.verifiedAt !== null,
    }));

  /** A verified account, with a password: the phone, the email, or both. */
  const person = async (input: {
    name: string;
    phone?: string;
    email?: string;
  }): Promise<string> => {
    const { userId: id } = await accounts.signUp({
      name: input.name,
      phone: input.phone ?? null,
      email: input.email ?? null,
      password: PASSWORD,
      locale: 'en',
    });
    for (const identifier of [input.phone, input.email]) {
      if (identifier) {
        await accounts.verifyCode({ identifier, code: lastCode() });
      }
    }
    return id;
  };

  const signIn = (identifier: string) =>
    sessions.signInWithPassword({
      identifier,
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
    notices = createRecordingIdentifierChangeNotices();
    alerts = createRecordingSecurityAlerts();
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
      newId: sequentialIds(8),
      appName: 'HK',
      audit,
    };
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
    accounts = createAccounts({ ...shared, authenticators: null });
    sessions = createSessions({
      strongFactors: createFixedStrongFactors(),
      ...shared,
      tokenCodec,
      pendingSignIns: store.pendingSignIns,
      authenticators: null,
    });
    changes = createIdentifierChanges({
      ...shared,
      changes: store.identifierChanges,
      tokenCodec,
      notices,
      alerts,
    });
    recovery = createRecovery({
      ...shared,
      recoveries: store.recoveries,
      authenticators: store.authenticators,
      backupCodes: store.backupCodes,
      passkeys: store.passkeys,
      tokenCodec,
      ownership: createFakeBusinessOwnership(),
      notices: createRecordingRecoveryNotices(),
      alerts,
    });
    userId = await person({ name: 'Kofi Example', phone: PHONE, email: EMAIL });
  });

  describe('asking for a code', () => {
    it('sends a code for this purpose to the new phone number, and to nothing else', async () => {
      const sent = await changes.requestIdentifierCode({
        userId,
        identifier: NEW_PHONE,
      });
      expect(sent).toMatchObject({ kind: 'phone', channel: 'sms' });
      expect(
        await store.otps.sentTimes(
          { kind: 'phone', value: NEW_PHONE },
          'identifier_change',
          START,
        ),
      ).toEqual([START]);
      expect(await identifiersOf()).toEqual([
        { kind: 'phone', value: PHONE, verified: true },
        { kind: 'email', value: EMAIL, verified: true },
      ]);
    });

    it('refuses the one the person already has, and sends nothing', async () => {
      const before = otpCodec.issued.length;
      expect(
        await codeOf(() =>
          changes.requestIdentifierCode({ userId, identifier: PHONE }),
        ),
      ).toBe(IDENTITY_ERRORS.IDENTIFIER_UNCHANGED);
      expect(otpCodec.issued).toHaveLength(before);
    });

    it('refuses one another account has verified, as sign-up does', async () => {
      await person({ name: 'Esi Example', phone: OTHER_PHONE });
      const before = otpCodec.issued.length;
      expect(
        await codeOf(() =>
          changes.requestIdentifierCode({ userId, identifier: OTHER_PHONE }),
        ),
      ).toBe(IDENTITY_ERRORS.IDENTIFIER_TAKEN);
      expect(otpCodec.issued).toHaveLength(before);
    });

    it('refuses something that is not a phone number or email, and an unknown account', async () => {
      expect(
        await codeOf(() =>
          changes.requestIdentifierCode({ userId, identifier: 'not one' }),
        ),
      ).toBe(IDENTITY_ERRORS.IDENTIFIER_INVALID);
      expect(
        await codeOf(() =>
          changes.requestIdentifierCode({
            userId: '018f0000-0000-7000-8000-000000000404',
            identifier: NEW_PHONE,
          }),
        ),
      ).toBe(IDENTITY_ERRORS.USER_NOT_FOUND);
    });
  });

  describe('changing', () => {
    it('puts the new phone number in place, verified, and the old one is gone', async () => {
      const view = await change(NEW_PHONE);
      expect(view).toEqual({
        changeId: expect.any(String),
        kind: 'phone',
        added: false,
        settlesAt: '2026-12-19T10:00:00.000Z',
      });
      expect(await identifiersOf()).toEqual([
        { kind: 'phone', value: NEW_PHONE, verified: true },
        { kind: 'email', value: EMAIL, verified: true },
      ]);
      expect(
        await store.users.findByIdentifier({ kind: 'phone', value: PHONE }),
      ).toBeNull();
      expect(store.identifierChanges.all()).toEqual([
        {
          id: view.changeId,
          userId,
          kind: 'phone',
          oldValue: PHONE,
          newValue: NEW_PHONE,
          cancelTokenHash: tokenCodec.hash(cancelTokenOf()),
          status: 'made',
          madeAt: START,
          settlesAt: view.settlesAt,
          cancelledAt: null,
        },
      ]);
      // The new one signs in; the old one no longer does.
      await expect(signIn(NEW_PHONE)).resolves.toMatchObject({
        outcome: 'signed_in',
      });
      expect(await codeOf(() => signIn(PHONE))).toBe(
        IDENTITY_ERRORS.CREDENTIALS_INVALID,
      );
    });

    it('tells the old phone number and the email, never the new one, with a link to cancel', async () => {
      const view = await change(NEW_PHONE);
      expect(notices.sent).toEqual([
        {
          kind: 'made',
          changeId: view.changeId,
          userId,
          oldIdentifier: { kind: 'phone', value: PHONE },
          newIdentifier: { kind: 'phone', value: NEW_PHONE },
          to: [
            { kind: 'phone', value: PHONE },
            { kind: 'email', value: EMAIL },
          ],
          locale: 'en',
          settlesAt: view.settlesAt,
          cancelToken: expect.stringMatching(
            /^test-identifier_change_cancel-token-/,
          ),
        },
      ]);
    });

    it('raises an alert and records it in the trail, with ids and kinds only', async () => {
      const view = await change(NEW_PHONE);
      expect(alerts.raised).toEqual([
        {
          event: 'identifier_changed',
          userId,
          changeId: view.changeId,
          kind: 'phone',
          added: false,
        },
      ]);
      expect(audit.events.at(-1)).toMatchObject({
        userId,
        actorUserId: userId,
        action: 'update',
        entityType: 'core.user',
        details: {
          change: 'identifier_changed',
          kind: 'phone',
          changeId: view.changeId,
        },
      });
      const written = JSON.stringify([alerts.raised, audit.events]);
      expect(written).not.toContain(PHONE);
      expect(written).not.toContain(NEW_PHONE);
    });

    it('adds an email to a person who signed up by phone, telling the phone', async () => {
      const phoneOnly = await person({
        name: 'Adjoa Example',
        phone: OTHER_PHONE,
      });
      const view = await change(NEW_EMAIL, phoneOnly);
      expect(view).toMatchObject({ kind: 'email', added: true });
      expect(await identifiersOf(phoneOnly)).toEqual([
        { kind: 'phone', value: OTHER_PHONE, verified: true },
        { kind: 'email', value: NEW_EMAIL, verified: true },
      ]);
      expect(notices.sent[0]).toMatchObject({
        kind: 'made',
        oldIdentifier: null,
        to: [{ kind: 'phone', value: OTHER_PHONE }],
      });
      expect(alerts.raised[0]).toMatchObject({ added: true });
    });

    it('treats an email never verified as nothing to replace, and does not tell it', async () => {
      const { userId: unverified } = await accounts.signUp({
        name: 'Yaw Example',
        phone: OTHER_PHONE,
        email: 'never-verified@example.test',
        password: PASSWORD,
        locale: 'en',
      });
      await accounts.verifyCode({ identifier: OTHER_PHONE, code: lastCode() });
      const view = await change(NEW_EMAIL, unverified);
      expect(view.added).toBe(true);
      expect(notices.sent[0]?.to).toEqual([
        { kind: 'phone', value: OTHER_PHONE },
      ]);
    });

    it('changes nothing with a wrong code', async () => {
      await changes.requestIdentifierCode({ userId, identifier: NEW_PHONE });
      expect(
        await codeOf(() =>
          changes.changeIdentifier({
            userId,
            identifier: NEW_PHONE,
            code: '000000',
          }),
        ),
      ).toBe(IDENTITY_ERRORS.OTP_INVALID);
      expect(store.identifierChanges.all()).toEqual([]);
      expect(notices.sent).toEqual([]);
      expect(alerts.raised).toEqual([]);
    });

    it('does not take a code sent for another purpose', async () => {
      // A sign-in code to the person's own phone cannot change anything.
      await sessions.requestSignInCode({ identifier: PHONE });
      expect(
        await codeOf(() =>
          changes.changeIdentifier({
            userId,
            identifier: PHONE,
            code: lastCode(),
          }),
        ),
      ).toBe(IDENTITY_ERRORS.OTP_EXPIRED);
    });

    it('releases a sign-up nobody finished that holds the new one', async () => {
      const { userId: abandoned } = await accounts.signUp({
        name: 'Abena Example',
        phone: NEW_PHONE,
        password: PASSWORD,
        locale: 'en',
      });
      await change(NEW_PHONE);
      expect(await store.users.findById(abandoned)).toBeNull();
      expect(
        (
          await store.users.findByIdentifier({
            kind: 'phone',
            value: NEW_PHONE,
          })
        )?.id,
      ).toBe(userId);
    });

    it('is refused when someone verified the new one between the code and the change, and changes nothing', async () => {
      await changes.requestIdentifierCode({ userId, identifier: NEW_PHONE });
      const code = lastCode();
      // Its code to the same number is not the person's code: told apart.
      await person({ name: 'Kwame Example', phone: NEW_PHONE });
      expect(
        await codeOf(() =>
          changes.changeIdentifier({ userId, identifier: NEW_PHONE, code }),
        ),
      ).toBe(IDENTITY_ERRORS.IDENTIFIER_TAKEN);
      expect(await identifiersOf()).toEqual([
        { kind: 'phone', value: PHONE, verified: true },
        { kind: 'email', value: EMAIL, verified: true },
      ]);
    });
  });

  describe('for seven days after a change', () => {
    it('allows no other change of the same kind, but one of the other kind', async () => {
      const first = await change(NEW_PHONE);
      const refused = await failure(() =>
        changes.requestIdentifierCode({ userId, identifier: OTHER_PHONE }),
      );
      expect(refused.code).toBe(IDENTITY_ERRORS.IDENTIFIER_CHANGE_TOO_SOON);
      expect(refused.details).toEqual({
        kind: 'phone',
        settlesAt: first.settlesAt,
      });
      await expect(change(NEW_EMAIL)).resolves.toMatchObject({
        kind: 'email',
      });

      wait(7 * DAY);
      await expect(change(OTHER_PHONE)).resolves.toMatchObject({
        kind: 'phone',
      });
    });

    it('holds the old phone number: nobody else can sign up with it, or change to it', async () => {
      await change(NEW_PHONE);
      expect(
        await codeOf(() =>
          accounts.signUp({
            name: 'Ekow Example',
            phone: PHONE,
            password: PASSWORD,
            locale: 'en',
          }),
        ),
      ).toBe(IDENTITY_ERRORS.IDENTIFIER_TAKEN);
      const someone = await person({ name: 'Efua Example', email: NEW_EMAIL });
      expect(
        await codeOf(() =>
          changes.requestIdentifierCode({ userId: someone, identifier: PHONE }),
        ),
      ).toBe(IDENTITY_ERRORS.IDENTIFIER_TAKEN);

      wait(7 * DAY);
      await expect(change(PHONE, someone)).resolves.toMatchObject({
        kind: 'phone',
        added: true,
      });
    });

    it('does not let the new phone number start a recovery, which the email still can', async () => {
      const prepared = await authenticators.prepare({ userId });
      await authenticators.check({
        userId,
        code: totp.codeAt(prepared.secret, clock.now()),
      });
      await authenticators.turnOn({ userId });
      const view = await change(NEW_PHONE);

      await recovery.requestRecoveryCode({ identifier: NEW_PHONE });
      const refused = await failure(() =>
        recovery.startRecovery({ identifier: NEW_PHONE, code: lastCode() }),
      );
      expect(refused.code).toBe(IDENTITY_ERRORS.RECOVERY_IDENTIFIER_NEW);
      expect(refused.details).toEqual({ usableFrom: view.settlesAt });
      expect(store.recoveries.all()).toEqual([]);

      await recovery.requestRecoveryCode({ identifier: EMAIL });
      await expect(
        recovery.startRecovery({ identifier: EMAIL, code: lastCode() }),
      ).resolves.toMatchObject({ recoveryId: expect.any(String) });
    });

    it('lets the new phone number start a recovery once the seven days are over', async () => {
      const prepared = await authenticators.prepare({ userId });
      await authenticators.check({
        userId,
        code: totp.codeAt(prepared.secret, clock.now()),
      });
      await authenticators.turnOn({ userId });
      await change(NEW_PHONE);
      wait(7 * DAY);
      await recovery.requestRecoveryCode({ identifier: NEW_PHONE });
      await expect(
        recovery.startRecovery({ identifier: NEW_PHONE, code: lastCode() }),
      ).resolves.toMatchObject({ recoveryId: expect.any(String) });
    });
  });

  describe('cancelling from the old one', () => {
    it('gives the old phone number back, removes the new one, and ends every session', async () => {
      const first = await signIn(PHONE);
      const view = await change(NEW_PHONE);
      const second = await signIn(NEW_PHONE);
      wait(DAY);

      await changes.cancelIdentifierChangeByLink({ token: cancelTokenOf() });

      expect(await identifiersOf()).toEqual([
        { kind: 'phone', value: PHONE, verified: true },
        { kind: 'email', value: EMAIL, verified: true },
      ]);
      expect(
        await store.users.findByIdentifier({ kind: 'phone', value: NEW_PHONE }),
      ).toBeNull();
      for (const signedIn of [first, second]) {
        if (signedIn.outcome !== 'signed_in') throw new Error('not signed in');
        expect(await store.sessions.findById(signedIn.sessionId)).toMatchObject(
          { revokeReason: 'identifier_change_cancelled' },
        );
      }
      expect(store.identifierChanges.all()[0]).toMatchObject({
        id: view.changeId,
        status: 'cancelled',
        cancelledAt: '2026-12-13T10:00:00.000Z',
      });
      await expect(signIn(PHONE)).resolves.toMatchObject({
        outcome: 'signed_in',
      });
    });

    it('tells the old phone number and the email, raises an alert, and records it as nobody known', async () => {
      await signIn(PHONE);
      const view = await change(NEW_PHONE);
      await changes.cancelIdentifierChangeByLink({ token: cancelTokenOf() });
      expect(notices.sent[1]).toEqual({
        kind: 'cancelled',
        changeId: view.changeId,
        userId,
        oldIdentifier: { kind: 'phone', value: PHONE },
        newIdentifier: { kind: 'phone', value: NEW_PHONE },
        to: [
          { kind: 'phone', value: PHONE },
          { kind: 'email', value: EMAIL },
        ],
        locale: 'en',
        settlesAt: view.settlesAt,
      });
      expect(alerts.raised.at(-1)).toEqual({
        event: 'identifier_change_cancelled',
        userId,
        changeId: view.changeId,
        kind: 'phone',
        sessionsEnded: 1,
      });
      expect(audit.events.at(-1)).toMatchObject({
        userId,
        actorUserId: null,
        details: {
          change: 'identifier_change_cancelled',
          kind: 'phone',
          changeId: view.changeId,
          sessionsEnded: 1,
        },
      });
    });

    it('removes an addition, leaving what the person had', async () => {
      const phoneOnly = await person({
        name: 'Ato Example',
        phone: OTHER_PHONE,
      });
      await change(NEW_EMAIL, phoneOnly);
      await changes.cancelIdentifierChangeByLink({ token: cancelTokenOf() });
      expect(await identifiersOf(phoneOnly)).toEqual([
        { kind: 'phone', value: OTHER_PHONE, verified: true },
      ]);
      expect(notices.sent[1]).toMatchObject({
        kind: 'cancelled',
        oldIdentifier: null,
        to: [{ kind: 'phone', value: OTHER_PHONE }],
      });
    });

    it('is harmless the second time, and lets another change be made', async () => {
      await change(NEW_PHONE);
      await changes.cancelIdentifierChangeByLink({ token: cancelTokenOf() });
      await changes.cancelIdentifierChangeByLink({ token: cancelTokenOf() });
      expect(alerts.raised.map((alert) => alert.event)).toEqual([
        'identifier_changed',
        'identifier_change_cancelled',
      ]);
      expect(notices.sent).toHaveLength(2);
      await expect(change(OTHER_PHONE)).resolves.toMatchObject({
        kind: 'phone',
      });
    });

    it('refuses an unknown link, and one past the seven days, changing nothing', async () => {
      expect(
        await codeOf(() =>
          changes.cancelIdentifierChangeByLink({ token: 'made-up-token' }),
        ),
      ).toBe(IDENTITY_ERRORS.IDENTIFIER_CHANGE_NOT_FOUND);
      await change(NEW_PHONE);
      wait(7 * DAY);
      expect(
        await codeOf(() =>
          changes.cancelIdentifierChangeByLink({ token: cancelTokenOf() }),
        ),
      ).toBe(IDENTITY_ERRORS.IDENTIFIER_CHANGE_SETTLED);
      expect((await identifiersOf())?.[0]).toEqual({
        kind: 'phone',
        value: NEW_PHONE,
        verified: true,
      });
    });
  });
});

describe('the in-memory store of phone number and email changes (ADR 0092)', () => {
  for (const testCase of identifierChangeConformance) {
    it(testCase.name, async () => {
      const store = createInMemoryIdentityStore();
      await testCase.run({
        changes: store.identifierChanges,
        within: store.unitOfWork.run,
        ensureUser: async () => undefined,
      });
    });
  }
});
