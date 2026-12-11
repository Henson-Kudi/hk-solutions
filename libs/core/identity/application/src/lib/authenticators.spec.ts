import { IDENTITY_ERRORS, type Identifier } from '@hk/core/identity/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { FixedClock, isDomainError } from '@hk/platform/universal';
import { authenticatorStorageConformance } from './authenticator-conformance';
import {
  AUTHENTICATOR_USE_CASES,
  createAuthenticators,
  type Authenticators,
} from './authenticators';
import {
  createInMemoryIdentityStore,
  createRecordingAccountAudit,
  createTestBackupCodeMaker,
  createTestOtpCodec,
  createTestTotpEngine,
  testSecretBox,
  type InMemoryIdentityStore,
  createFixedStrongFactors,
} from './in-memory';

// Every name and phone number in this file is invented.

const START = '2026-12-11T10:00:00.000Z';
const phone: Identifier = { kind: 'phone', value: '+237600000201' };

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

describe('the authenticator app and backup codes (ADR 0087)', () => {
  let store: InMemoryIdentityStore;
  let clock: FixedClock;
  let totp: ReturnType<typeof createTestTotpEngine>;
  let audit: ReturnType<typeof createRecordingAccountAudit>;
  let otpCodec: ReturnType<typeof createTestOtpCodec>;
  let authenticators: Authenticators;
  let userId: string;
  /** Who must keep a passkey or the authenticator (ADR 0094). */
  let required: Set<string>;

  /** What the app shows now, for the secret it was given. */
  const appCode = (secret: string): string => totp.codeAt(secret, clock.now());
  const wait = (seconds: number): void => clock.advance(seconds * 1000);

  /** Prepares, checks and turns one on; the secret and the codes shown. */
  const turnedOn = async () => {
    const prepared = await authenticators.prepare({ userId });
    await authenticators.check({ userId, code: appCode(prepared.secret) });
    await authenticators.turnOn({ userId });
    // The code used to check is spent: the next one is a new step.
    wait(30);
    return prepared;
  };

  beforeEach(async () => {
    store = createInMemoryIdentityStore();
    clock = new FixedClock(START);
    totp = createTestTotpEngine();
    audit = createRecordingAccountAudit();
    otpCodec = createTestOtpCodec();
    const newId = sequentialIds(3);
    required = new Set();
    authenticators = createAuthenticators({
      strongFactors: createFixedStrongFactors(
        { required },
        { passkeys: store.passkeys, authenticators: store.authenticators },
      ),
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
    const user = await store.users.create({
      id: newId(),
      name: 'Esi Example',
      locale: 'en',
      identifiers: [phone],
      passwordHash: null,
      createdAt: START,
    });
    await store.users.markIdentifierVerified(user.id, phone, START);
    userId = user.id;
  });

  it('declares that none of its use cases runs offline', () => {
    for (const useCase of Object.values(AUTHENTICATOR_USE_CASES)) {
      expect(useCase.offline).toBe(false);
    }
  });

  describe('setting it up', () => {
    it('shows a secret, a QR address and ten backup codes once, and turns nothing on', async () => {
      const prepared = await authenticators.prepare({ userId });
      expect(prepared.backupCodes).toHaveLength(10);
      expect(new Set(prepared.backupCodes).size).toBe(10);
      for (const code of prepared.backupCodes) {
        expect(code).toMatch(/^[2-9A-HJKMNP-Z]{5}-[2-9A-HJKMNP-Z]{5}$/);
      }
      expect(prepared.uri).toContain('otpauth://totp/HK:Esi%20Example');
      // The phone number is not in what the app keeps.
      expect(prepared.uri).not.toContain('600000201');
      expect(prepared.expiresAt).toBe('2026-12-11T10:10:00.000Z');
      expect(await authenticators.status({ userId })).toMatchObject({
        on: false,
        backupCodesLeft: 0,
      });
      expect(await authenticators.hasAuthenticator({ userId })).toBe(false);
    });

    it('keeps the secret sealed and the backup codes as keyed hashes only', async () => {
      const prepared = await authenticators.prepare({ userId });
      const stored = await store.authenticators.find(userId);
      expect(stored?.secret).toEqual({
        ciphertext: `sealed:${prepared.secret}`,
        keyId: 'test',
      });
      // Through the keyed hash, bound to the person; never a bare code.
      const hashes = store.backupCodes.all().map((row) => row.hash);
      expect(hashes.sort()).toEqual(
        prepared.backupCodes
          .map((code) =>
            otpCodec.hash(code.replace('-', ''), `backup-code|${userId}`),
          )
          .sort(),
      );
      for (const code of prepared.backupCodes) {
        expect(hashes).not.toContain(code.replace('-', ''));
        expect(hashes).not.toContain(code);
      }
    });

    it('turns on only after a right code from the app', async () => {
      const prepared = await authenticators.prepare({ userId });
      expect(await codeOf(() => authenticators.turnOn({ userId }))).toBe(
        IDENTITY_ERRORS.AUTHENTICATOR_NOT_CHECKED,
      );
      await authenticators.check({ userId, code: appCode(prepared.secret) });
      const on = await authenticators.turnOn({ userId });
      expect(on).toEqual({
        on: true,
        since: START,
        backupCodesLeft: 10,
        fewBackupCodesLeft: false,
      });
      expect(await authenticators.hasAuthenticator({ userId })).toBe(true);
      expect(audit.events.map((event) => event.entityType)).toEqual([
        'core.authenticator',
      ]);
    });

    it('drops a prepared one after five wrong codes, saying how many are left', async () => {
      await authenticators.prepare({ userId });
      for (const left of [4, 3, 2, 1, 0]) {
        const refused = await failure(() =>
          authenticators.check({ userId, code: '000000' }),
        );
        expect(refused.code).toBe(IDENTITY_ERRORS.AUTHENTICATOR_CODE_INVALID);
        expect(refused.details).toEqual({ checksLeft: left });
      }
      expect(
        await codeOf(() => authenticators.check({ userId, code: '000000' })),
      ).toBe(IDENTITY_ERRORS.AUTHENTICATOR_NOT_PREPARED);
    });

    it('lets a prepared one wait ten minutes, no more', async () => {
      const prepared = await authenticators.prepare({ userId });
      wait(10 * 60);
      expect(
        await codeOf(() =>
          authenticators.check({ userId, code: appCode(prepared.secret) }),
        ),
      ).toBe(IDENTITY_ERRORS.AUTHENTICATOR_NOT_PREPARED);
    });

    it('is refused to an account that cannot sign in, or none', async () => {
      const unverified = await store.users.create({
        id: '018f0000-0000-7000-8000-00000000d0a9',
        name: 'Kofi Example',
        locale: 'en',
        identifiers: [{ kind: 'phone', value: '+237600000209' }],
        passwordHash: null,
        createdAt: START,
      });
      for (const id of [
        unverified.id,
        '018f0000-0000-7000-8000-0000000000ff',
      ]) {
        expect(await codeOf(() => authenticators.prepare({ userId: id }))).toBe(
          IDENTITY_ERRORS.USER_NOT_FOUND,
        );
      }
    });

    it('refuses a second one while one is on', async () => {
      await turnedOn();
      expect(await codeOf(() => authenticators.prepare({ userId }))).toBe(
        IDENTITY_ERRORS.AUTHENTICATOR_EXISTS,
      );
    });
  });

  describe('proving it is the person', () => {
    it('takes a code from the app once', async () => {
      const { secret } = await turnedOn();
      const code = appCode(secret);
      expect(await authenticators.prove({ userId, code })).toBe(true);
      expect(await authenticators.prove({ userId, code })).toBe(false);
      wait(30);
      expect(
        await authenticators.prove({ userId, code: appCode(secret) }),
      ).toBe(true);
    });

    it('does not take the code that was used to set it up', async () => {
      const prepared = await authenticators.prepare({ userId });
      const code = appCode(prepared.secret);
      await authenticators.check({ userId, code });
      await authenticators.turnOn({ userId });
      expect(await authenticators.prove({ userId, code })).toBe(false);
    });

    it('takes a step either side of now, for a phone whose clock is off, and no more', async () => {
      const { secret } = await turnedOn();
      const early = appCode(secret);
      wait(30);
      expect(await authenticators.prove({ userId, code: early })).toBe(true);
      const old = appCode(secret);
      wait(60);
      expect(await authenticators.prove({ userId, code: old })).toBe(false);
    });

    it('takes each backup code once, however it is typed', async () => {
      const { backupCodes } = await turnedOn();
      const [first] = backupCodes as [string];
      expect(
        await authenticators.prove({ userId, code: first.toLowerCase() }),
      ).toBe(true);
      expect(await authenticators.prove({ userId, code: first })).toBe(false);
      expect((await authenticators.status({ userId })).backupCodesLeft).toBe(9);
    });

    it('takes nothing from a person with no authenticator, or a code that is not one', async () => {
      expect(await authenticators.prove({ userId, code: '123456' })).toBe(
        false,
      );
      await turnedOn();
      for (const code of ['', '12345', 'ABCDE-FGHJ', 'x'.repeat(100)]) {
        expect(await authenticators.prove({ userId, code })).toBe(false);
      }
    });

    it('says when three or fewer backup codes are left', async () => {
      const { backupCodes } = await turnedOn();
      for (const code of backupCodes.slice(0, 7)) {
        await authenticators.prove({ userId, code });
      }
      expect(await authenticators.status({ userId })).toMatchObject({
        backupCodesLeft: 3,
        fewBackupCodesLeft: true,
      });
    });
  });

  describe('new backup codes', () => {
    it('replace the old ones only once turned on, after a step-up', async () => {
      const { backupCodes: old } = await turnedOn();
      const fresh = await authenticators.prepareBackupCodes({ userId });
      // Prepared, not yet working: the old ones still are.
      expect(
        await authenticators.prove({
          userId,
          code: fresh.backupCodes[0] as string,
        }),
      ).toBe(false);
      expect(
        await authenticators.prove({ userId, code: old[0] as string }),
      ).toBe(true);

      const status = await authenticators.replaceBackupCodes({ userId });
      expect(status.backupCodesLeft).toBe(10);
      expect(
        await authenticators.prove({ userId, code: old[1] as string }),
      ).toBe(false);
      expect(
        await authenticators.prove({
          userId,
          code: fresh.backupCodes[1] as string,
        }),
      ).toBe(true);
    });

    it('must be turned on within ten minutes', async () => {
      await turnedOn();
      await authenticators.prepareBackupCodes({ userId });
      wait(10 * 60);
      expect(
        await codeOf(() => authenticators.replaceBackupCodes({ userId })),
      ).toBe(IDENTITY_ERRORS.BACKUP_CODES_NOT_PREPARED);
    });

    it('are refused to a person with no authenticator', async () => {
      expect(
        await codeOf(() => authenticators.prepareBackupCodes({ userId })),
      ).toBe(IDENTITY_ERRORS.AUTHENTICATOR_NOT_SET_UP);
    });
  });

  it('is removed with every backup code, and then proves nothing', async () => {
    const { secret, backupCodes } = await turnedOn();
    await authenticators.remove({ userId });
    expect(await authenticators.hasAuthenticator({ userId })).toBe(false);
    expect(store.backupCodes.all()).toEqual([]);
    expect(await authenticators.prove({ userId, code: appCode(secret) })).toBe(
      false,
    );
    expect(
      await authenticators.prove({ userId, code: backupCodes[0] as string }),
    ).toBe(false);
    expect(await codeOf(() => authenticators.remove({ userId }))).toBe(
      IDENTITY_ERRORS.AUTHENTICATOR_NOT_SET_UP,
    );
    expect(audit.events.map((event) => event.action)).toContain('delete');
  });

  it('stays while it is the only strong factor of someone who must have one (ADR 0094)', async () => {
    await turnedOn();
    required.add(userId);
    expect(await codeOf(() => authenticators.remove({ userId }))).toBe(
      IDENTITY_ERRORS.STRONG_FACTOR_LAST,
    );
    expect(await authenticators.hasAuthenticator({ userId })).toBe(true);

    // With a passkey beside it, it can go.
    await store.unitOfWork.run(() =>
      store.passkeys.create({
        id: 'passkey-kept',
        userId,
        credentialId: 'credential-kept',
        publicKey: 'public-key',
        signCount: 0,
        transports: ['internal'],
        multiDevice: true,
        backedUp: true,
        name: 'Phone',
        createdAt: '2026-12-12T10:00:00.000Z',
        lastUsedAt: null,
      }),
    );
    await authenticators.remove({ userId });
    expect(await authenticators.hasAuthenticator({ userId })).toBe(false);
  });
});

describe('in-memory authenticator storage conformance', () => {
  for (const testCase of authenticatorStorageConformance) {
    it(testCase.name, async () => {
      const store = createInMemoryIdentityStore();
      await testCase.run({
        authenticators: store.authenticators,
        backupCodes: store.backupCodes,
        within: store.unitOfWork.run,
        ensureUser: async () => undefined,
      });
    });
  }
});
