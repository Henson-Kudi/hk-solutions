import {
  createFakeEmailSender,
  createFakeSmsSender,
  createFakeWhatsAppSender,
  createMessenger,
} from '@hk/core/comms/application';
import { IDENTITY_ERRORS, type Identifier } from '@hk/core/identity/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { FixedClock, isDomainError } from '@hk/platform/universal';
import { actionStepUpStorageConformance } from './action-step-up-conformance';
import {
  ACTION_STEP_UP_USE_CASES,
  createActionStepUp,
  type ActionStepUp,
  type ActionStepUpOptions,
  type StepUpProof,
  type StepUpActionRule,
} from './action-step-up';
import {
  FakePasskeyDevice,
  createFakePasskeyVerifier,
  createInMemoryIdentityStore,
  createRecordingAccountAudit,
  createTestBackupCodeMaker,
  createTestOtpCodec,
  createTestTokenCodec,
  createTestTotpEngine,
  testSecretBox,
  insecureTestPasswordHasher,
  type InMemoryIdentityStore,
  createFixedStrongFactors,
} from './in-memory';
import { createAuthenticators } from './authenticators';
import { createPasskeys, type Passkeys } from './passkeys';
import type { StepUpAuditEvent, StepUpTokenGrant } from './ports';

// Every phone number, password and code in this file is invented.

const START = '2026-12-11T10:00:00.000Z';
const SESSION = '018f0000-0000-7000-8000-00000000e001';
const PASSWORD = 'Lantern58-quiet'; // gitleaks:allow (made up for the tests)
const phoneOf = (n: number): Identifier => ({
  kind: 'phone',
  value: `+2376000001${String(n).padStart(2, '0')}`,
});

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

const REMOVE: StepUpActionRule = {
  action: 'core.passkeys.remove',
  service: 'core',
  method: 'DELETE',
  route: '/me/passkeys/:passkeyId',
  scope: 'account',
  permission: null,
  accepts: (request) =>
    typeof request.params['passkeyId'] === 'string' && request.body === null,
  summarize: async ({ locale }) =>
    locale === 'fr'
      ? "Retirer une clé d'accès de votre compte"
      : 'Remove a passkey from your account',
};

const CHANGE_ROLE: StepUpActionRule = {
  action: 'test.members.change_role',
  service: 'core',
  method: 'PATCH',
  route: '/members/:memberId/role',
  scope: 'business',
  permission: 'members:manage',
  accepts: () => true,
  summarize: async () => 'Change a role',
};

const BUSINESS = '018f0000-0000-7000-8000-00000000b001';

describe('step-up for sensitive actions (ADR 0086)', () => {
  let store: InMemoryIdentityStore;
  let clock: FixedClock;
  let sms: ReturnType<typeof createFakeSmsSender>;
  let otpCodec: ReturnType<typeof createTestOtpCodec>;
  let passkeys: Passkeys;
  let audit: ReturnType<typeof createRecordingAccountAudit>;
  let grants: StepUpTokenGrant[];
  let held: Record<string, readonly string[] | null>;
  let trail: { userId: string; businessId: string; event: StepUpAuditEvent }[];
  let stepUp: ActionStepUp;
  let newId: () => string;
  let people = 0;

  const build = (overrides: Partial<ActionStepUpOptions> = {}): ActionStepUp =>
    createActionStepUp({
      users: store.users,
      starts: store.stepUpStarts,
      lockouts: store.stepUpLockouts,
      unitOfWork: store.unitOfWork,
      passkeys,
      passwordHasher: insecureTestPasswordHasher,
      otpCodec,
      messenger: createMessenger({
        sms,
        whatsapp: createFakeWhatsAppSender(clock),
        email: createFakeEmailSender(clock),
      }),
      clock,
      newId,
      appName: 'HK',
      fingerprint: (operation, request) => JSON.stringify([operation, request]),
      tokens: {
        issue: async (grant) => {
          grants.push(grant);
          return {
            token: `token-${grants.length}`,
            expiresAt: '2026-12-11T10:02:00.000Z',
          };
        },
      },
      rules: [REMOVE, CHANGE_ROLE],
      permissionsIn: async ({ userId }) => held[userId] ?? null,
      audit,
      businessTrail: {
        record: async (line) => {
          trail.push(line);
        },
      },
      authenticators: null,
      ...overrides,
    });

  /** An active person with a verified phone, and a password unless told not. */
  const person = async (withPassword = true): Promise<string> => {
    people += 1;
    const created = await store.users.create({
      id: newId(),
      name: 'Cleo Example',
      locale: 'en',
      identifiers: [phoneOf(people)],
      passwordHash: withPassword ? `test-hash:${PASSWORD}` : null,
      createdAt: START,
    });
    await store.users.markIdentifierVerified(
      created.id,
      phoneOf(people),
      START,
    );
    return created.id;
  };

  const withPasskey = async (userId: string): Promise<FakePasskeyDevice> => {
    const device = new FakePasskeyDevice(`credential-${userId}`);
    const begun = await passkeys.beginRegistration({ userId });
    await passkeys.finishRegistration({
      userId,
      challengeId: begun.challengeId,
      response: device.register(begun.options),
    });
    return device;
  };

  const startRemove = (userId: string, key = 'remove-1') =>
    stepUp.start({
      userId,
      sessionId: SESSION,
      action: REMOVE.action,
      businessId: null,
      idempotencyKey: key,
      request: {
        params: { passkeyId: '018f0000-0000-7000-8000-00000000f001' },
        query: {},
        body: null,
      },
    });

  const lastCode = (): string => otpCodec.issued.at(-1) ?? '';

  beforeEach(() => {
    store = createInMemoryIdentityStore();
    clock = new FixedClock(START);
    sms = createFakeSmsSender(clock);
    otpCodec = createTestOtpCodec();
    audit = createRecordingAccountAudit();
    grants = [];
    held = {};
    trail = [];
    people = 0;
    newId = sequentialIds(7);
    passkeys = createPasskeys({
      strongFactors: createFixedStrongFactors(),
      users: store.users,
      sessions: store.sessions,
      passkeys: store.passkeys,
      passkeyChallenges: store.passkeyChallenges,
      unitOfWork: store.unitOfWork,
      verifier: createFakePasskeyVerifier(),
      tokenCodec: createTestTokenCodec(),
      clock,
      newId,
    });
    stepUp = build();
  });

  it('declares that neither use case runs offline: step-up needs the server', () => {
    for (const useCase of Object.values(ACTION_STEP_UP_USE_CASES)) {
      expect(useCase.offline).toBe(false);
    }
  });

  describe('starting', () => {
    it('asks a person with a password for it and a code, sent with what it is for', async () => {
      const userId = await person();
      const begun = await startRemove(userId);
      expect(begun).toMatchObject({
        action: 'core.passkeys.remove',
        summary: 'Remove a passkey from your account',
        factor: 'password_and_code',
        passkey: null,
        codeSent: { kind: 'phone', channel: 'sms' },
      });
      expect(begun.codeSent?.destination).not.toContain('600000011');
      expect(sms.last()?.text).toContain(lastCode());
      // The fingerprint is of the request as the route will see it.
      expect(store.stepUpStarts.all()[0]).toMatchObject({
        requestHash: JSON.stringify([
          'DELETE /me/passkeys/:passkeyId',
          {
            params: { passkeyId: '018f0000-0000-7000-8000-00000000f001' },
            query: {},
            body: null,
          },
        ]),
        idempotencyKey: 'remove-1',
        sessionId: SESSION,
      });
    });

    it('asks a person with no password for a code alone', async () => {
      const userId = await person(false);
      expect((await startRemove(userId)).factor).toBe('code');
    });

    it('asks a person with a passkey for a passkey, and offers only theirs', async () => {
      const userId = await person();
      const device = await withPasskey(userId);
      const someoneElse = await person();
      await withPasskey(someoneElse);
      const sent = sms.sent.length;
      const begun = await startRemove(userId);
      expect(begun.factor).toBe('passkey');
      expect(begun.codeSent).toBeNull();
      expect(begun.passkey?.['allowCredentials']).toEqual([
        { id: device.credentialId },
      ]);
      expect(sms.sent.length).toBe(sent);
    });

    it.each<[string, Parameters<ActionStepUp['start']>[0], string]>([
      [
        'an action nobody registered',
        {
          userId: 'u',
          sessionId: SESSION,
          action: 'core.everything.delete',
          businessId: null,
          idempotencyKey: 'k',
          request: { params: {}, query: {}, body: null },
        },
        IDENTITY_ERRORS.STEP_UP_ACTION_UNKNOWN,
      ],
      [
        'a business named for an action on the account',
        {
          userId: 'u',
          sessionId: SESSION,
          action: REMOVE.action,
          businessId: BUSINESS,
          idempotencyKey: 'k',
          request: { params: { passkeyId: 'p' }, query: {}, body: null },
        },
        IDENTITY_ERRORS.STEP_UP_REQUEST_INVALID,
      ],
      [
        'no business named for an action in one',
        {
          userId: 'u',
          sessionId: SESSION,
          action: CHANGE_ROLE.action,
          businessId: null,
          idempotencyKey: 'k',
          request: { params: {}, query: {}, body: null },
        },
        IDENTITY_ERRORS.STEP_UP_REQUEST_INVALID,
      ],
      [
        'a request that does not fit the action',
        {
          userId: 'u',
          sessionId: SESSION,
          action: REMOVE.action,
          businessId: null,
          idempotencyKey: 'k',
          request: { params: {}, query: {}, body: { all: true } },
        },
        IDENTITY_ERRORS.STEP_UP_REQUEST_INVALID,
      ],
    ])('refuses %s', async (_label, input, code) => {
      expect(await codeOf(() => stepUp.start(input))).toBe(code);
      expect(store.stepUpStarts.all()).toEqual([]);
    });

    it('starts a business action only for a member who may take it there', async () => {
      const userId = await person();
      const start = () =>
        stepUp.start({
          userId,
          sessionId: SESSION,
          action: CHANGE_ROLE.action,
          businessId: BUSINESS,
          idempotencyKey: 'k',
          request: { params: { memberId: 'm' }, query: {}, body: {} },
        });
      expect(await codeOf(start)).toBe(IDENTITY_ERRORS.STEP_UP_FORBIDDEN);
      held[userId] = ['members:view'];
      expect(await codeOf(start)).toBe(IDENTITY_ERRORS.STEP_UP_FORBIDDEN);
      held[userId] = ['members:view', 'members:manage'];
      expect((await start()).action).toBe(CHANGE_ROLE.action);
      expect(store.stepUpStarts.all()[0]?.businessId).toBe(BUSINESS);
    });

    it('sends at most three codes in ten minutes', async () => {
      const userId = await person();
      for (const key of ['a', 'b', 'c']) await startRemove(userId, key);
      const refused = await failure(() => startRemove(userId, 'd'));
      expect(refused.code).toBe(IDENTITY_ERRORS.OTP_RESEND_LIMIT);
      expect(refused.details).toMatchObject({ retryAfterSeconds: 600 });
      clock.advance(10 * 60_000 + 1000);
      await startRemove(userId, 'e');
    });

    it('keeps five starts waiting at most: one more ends the oldest', async () => {
      const userId = await person();
      await withPasskey(userId);
      for (const key of ['a', 'b', 'c', 'd', 'e', 'f']) {
        await startRemove(userId, key);
      }
      expect(
        store.stepUpStarts.all().map((start) => start.idempotencyKey),
      ).toEqual(['b', 'c', 'd', 'e', 'f']);
    });

    it('keeps nothing when the code cannot be sent', async () => {
      const userId = await person();
      sms.failNext('rejected');
      expect(await codeOf(() => startRemove(userId))).toBe(
        IDENTITY_ERRORS.OTP_DELIVERY_FAILED,
      );
      expect(store.stepUpStarts.all()).toEqual([]);
    });
  });

  describe('proving it', () => {
    it('gives a token for exactly the request started, once', async () => {
      const userId = await person();
      const begun = await startRemove(userId);
      const granted = await stepUp.verify({
        userId,
        sessionId: SESSION,
        stepUpId: begun.stepUpId,
        proof: {
          factor: 'password_and_code',
          password: PASSWORD,
          code: lastCode(),
        },
      });
      expect(granted.token).toBe('token-1');
      expect(grants).toEqual([
        {
          stepUpId: begun.stepUpId,
          userId,
          sessionId: SESSION,
          businessId: null,
          action: 'core.passkeys.remove',
          service: 'core',
          requestHash: expect.any(String),
          idempotencyKey: 'remove-1',
        },
      ]);
      // Used up: the same proof again finds nothing.
      expect(
        await codeOf(() =>
          stepUp.verify({
            userId,
            sessionId: SESSION,
            stepUpId: begun.stepUpId,
            proof: {
              factor: 'password_and_code',
              password: PASSWORD,
              code: lastCode(),
            },
          }),
        ),
      ).toBe(IDENTITY_ERRORS.STEP_UP_EXPIRED);
    });

    it('needs both the password and the code right', async () => {
      const userId = await person();
      const begun = await startRemove(userId);
      const prove = (password: string, code: string) =>
        stepUp.verify({
          userId,
          sessionId: SESSION,
          stepUpId: begun.stepUpId,
          proof: { factor: 'password_and_code', password, code },
        });
      const wrongPassword = await failure(() =>
        prove('Wrong-pass-1', lastCode()),
      );
      expect(wrongPassword.code).toBe(IDENTITY_ERRORS.STEP_UP_PROOF_INVALID);
      expect(wrongPassword.details).toEqual({ answersLeft: 4 });
      const wrongCode = await failure(() => prove(PASSWORD, '000000'));
      expect(wrongCode.details).toEqual({ answersLeft: 3 });
      await prove(PASSWORD, lastCode());
      expect(grants).toHaveLength(1);
    });

    it('takes a code alone from a person with no password', async () => {
      const userId = await person(false);
      const begun = await startRemove(userId);
      await stepUp.verify({
        userId,
        sessionId: SESSION,
        stepUpId: begun.stepUpId,
        proof: { factor: 'code', code: lastCode() },
      });
      expect(grants).toHaveLength(1);
    });

    it('takes the passkey of the person, and ends the start after a failed one', async () => {
      const userId = await person();
      const device = await withPasskey(userId);
      const first = await startRemove(userId);
      await stepUp.verify({
        userId,
        sessionId: SESSION,
        stepUpId: first.stepUpId,
        proof: {
          factor: 'passkey',
          response: device.authenticate(first.passkey ?? {}),
        },
      });
      expect(grants).toHaveLength(1);

      const second = await startRemove(userId, 'remove-2');
      device.userVerified = false;
      const refused = await failure(() =>
        stepUp.verify({
          userId,
          sessionId: SESSION,
          stepUpId: second.stepUpId,
          proof: {
            factor: 'passkey',
            response: device.authenticate(second.passkey ?? {}),
          },
        }),
      );
      expect(refused.code).toBe(IDENTITY_ERRORS.STEP_UP_PROOF_INVALID);
      expect(refused.details).toEqual({ answersLeft: 0 });
      expect(store.stepUpStarts.all()).toEqual([]);
    });

    it("refuses another person's passkey", async () => {
      const userId = await person();
      await withPasskey(userId);
      const other = await person();
      const othersDevice = await withPasskey(other);
      const begun = await startRemove(userId);
      expect(
        await codeOf(() =>
          stepUp.verify({
            userId,
            sessionId: SESSION,
            stepUpId: begun.stepUpId,
            proof: {
              factor: 'passkey',
              response: othersDevice.authenticate(begun.passkey ?? {}),
            },
          }),
        ),
      ).toBe(IDENTITY_ERRORS.STEP_UP_PROOF_INVALID);
    });

    it('does not let a person with a passkey answer with a code instead, nor counts it', async () => {
      const userId = await person();
      await withPasskey(userId);
      const begun = await startRemove(userId);
      expect(
        await codeOf(() =>
          stepUp.verify({
            userId,
            sessionId: SESSION,
            stepUpId: begun.stepUpId,
            proof: { factor: 'code', code: '123456' },
          }),
        ),
      ).toBe(IDENTITY_ERRORS.STEP_UP_FACTOR_MISMATCH);
      expect(store.stepUpStarts.all()[0]?.answers).toBe(0);
      expect((await store.stepUpLockouts.read(userId)).count).toBe(0);
    });

    it.each([
      [
        'in another session',
        { sessionId: '018f0000-0000-7000-8000-00000000e002' },
      ],
      ['by another person', { userId: 'someone-else' }],
    ])('cannot be proved %s', async (_label, change) => {
      const userId = await person();
      const begun = await startRemove(userId);
      expect(
        await codeOf(() =>
          stepUp.verify({
            userId,
            sessionId: SESSION,
            stepUpId: begun.stepUpId,
            proof: {
              factor: 'password_and_code',
              password: PASSWORD,
              code: lastCode(),
            },
            ...change,
          }),
        ),
      ).toBe(IDENTITY_ERRORS.STEP_UP_EXPIRED);
    });

    it('cannot be proved after five minutes', async () => {
      const userId = await person();
      const begun = await startRemove(userId);
      clock.advance(5 * 60_000);
      expect(
        await codeOf(() =>
          stepUp.verify({
            userId,
            sessionId: SESSION,
            stepUpId: begun.stepUpId,
            proof: {
              factor: 'password_and_code',
              password: PASSWORD,
              code: lastCode(),
            },
          }),
        ),
      ).toBe(IDENTITY_ERRORS.STEP_UP_EXPIRED);
    });

    it('ends a start after five wrong answers, and locks the person for fifteen minutes', async () => {
      const userId = await person(false);
      const begun = await startRemove(userId);
      const wrong = () =>
        stepUp.verify({
          userId,
          sessionId: SESSION,
          stepUpId: begun.stepUpId,
          proof: { factor: 'code', code: '000000' },
        });
      for (const left of [4, 3, 2, 1, 0]) {
        expect((await failure(wrong)).details).toEqual({ answersLeft: left });
      }
      expect(store.stepUpStarts.all()).toEqual([]);

      const again = await startRemove(userId, 'remove-2');
      const refused = await failure(() =>
        stepUp.verify({
          userId,
          sessionId: SESSION,
          stepUpId: again.stepUpId,
          proof: { factor: 'code', code: lastCode() },
        }),
      );
      expect(refused.code).toBe(IDENTITY_ERRORS.STEP_UP_LOCKED);
      expect(refused.details).toEqual({ retryAfterSeconds: 900 });

      clock.advance(15 * 60_000);
      const later = await startRemove(userId, 'remove-3');
      await stepUp.verify({
        userId,
        sessionId: SESSION,
        stepUpId: later.stepUpId,
        proof: { factor: 'code', code: lastCode() },
      });
      expect(grants).toHaveLength(1);
    });

    it('writes each step to the account trail, and no secret', async () => {
      const userId = await person();
      const begun = await startRemove(userId);
      await failure(() =>
        stepUp.verify({
          userId,
          sessionId: SESSION,
          stepUpId: begun.stepUpId,
          proof: {
            factor: 'password_and_code',
            password: 'Wrong-pass-1',
            code: lastCode(),
          },
        }),
      );
      await stepUp.verify({
        userId,
        sessionId: SESSION,
        stepUpId: begun.stepUpId,
        proof: {
          factor: 'password_and_code',
          password: PASSWORD,
          code: lastCode(),
        },
      });
      const steps = audit.events.filter(
        (event) => event.entityType === 'core.step_up',
      );
      expect(steps.map((event) => event.action)).toEqual([
        'create',
        'reject',
        'approve',
      ]);
      const written = JSON.stringify(steps);
      expect(written).not.toContain(lastCode());
      expect(written).not.toContain(PASSWORD);
      expect(written).not.toContain('token-');
      // Not in any business, so in no business's trail.
      expect(trail).toEqual([]);
    });

    describe('for an action in a business', () => {
      const startChange = (userId: string) =>
        stepUp.start({
          userId,
          sessionId: SESSION,
          action: CHANGE_ROLE.action,
          businessId: BUSINESS,
          idempotencyKey: 'k',
          request: { params: { memberId: 'm' }, query: {}, body: {} },
        });
      const prove = (userId: string, stepUpId: string, password = PASSWORD) =>
        stepUp.verify({
          userId,
          sessionId: SESSION,
          stepUpId,
          proof: { factor: 'password_and_code', password, code: lastCode() },
        });

      it('writes each step to the trail of the business as well, and no secret', async () => {
        const userId = await person();
        held[userId] = ['members:manage'];
        const begun = await startChange(userId);
        await failure(() => prove(userId, begun.stepUpId, 'Wrong-pass-1'));
        await prove(userId, begun.stepUpId);

        expect(trail.map(({ event }) => event.action)).toEqual([
          'create',
          'reject',
          'approve',
        ]);
        for (const line of trail) {
          expect(line).toMatchObject({
            userId,
            businessId: BUSINESS,
            event: {
              actorUserId: userId,
              entityType: 'core.step_up',
              entityId: begun.stepUpId,
              details: { action: CHANGE_ROLE.action },
            },
          });
        }
        const written = JSON.stringify(trail);
        expect(written).not.toContain(lastCode());
        expect(written).not.toContain(PASSWORD);
        expect(
          audit.events.filter((event) => event.entityType === 'core.step_up'),
        ).toHaveLength(3);
      });

      it('names the step-up in the token, for the record of the action', async () => {
        const userId = await person();
        held[userId] = ['members:manage'];
        const begun = await startChange(userId);
        await prove(userId, begun.stepUpId);
        expect(grants).toEqual([
          expect.objectContaining({
            stepUpId: begun.stepUpId,
            businessId: BUSINESS,
          }),
        ]);
      });

      it('gives no token when the business trail cannot be written', async () => {
        const userId = await person();
        held[userId] = ['members:manage'];
        const begun = await startChange(userId);
        stepUp = build({
          businessTrail: {
            record: async () => {
              throw new Error('the trail is down');
            },
          },
        });
        await expect(prove(userId, begun.stepUpId)).rejects.toThrow(
          'the trail is down',
        );
        expect(grants).toEqual([]);
      });

      it('tells the summary which business it is in', async () => {
        const userId = await person();
        held[userId] = ['members:manage'];
        const seen: (string | null)[] = [];
        const rule = (from: StepUpActionRule): StepUpActionRule => ({
          ...from,
          summarize: async ({ businessId }) => {
            seen.push(businessId);
            return 'Something';
          },
        });
        stepUp = build({ rules: [rule(REMOVE), rule(CHANGE_ROLE)] });
        await startChange(userId);
        await startRemove(userId);
        expect(seen).toEqual([BUSINESS, null]);
      });

      it.each(['permissionsIn', 'businessTrail'] as const)(
        'is not registered without %s: it is found at start',
        (missing) => {
          expect(() => build({ [missing]: undefined })).toThrow(
            'needs permissionsIn and businessTrail',
          );
          // An account action needs neither.
          expect(() =>
            build({ [missing]: undefined, rules: [REMOVE] }),
          ).not.toThrow();
        },
      );
    });
  });
});

describe('step-up with the authenticator app (ADR 0087)', () => {
  const PHONE: Identifier = { kind: 'phone', value: '+237600000299' };
  const SESSION_A = '018f0000-0000-7000-8000-00000000e0a1';

  const setUp = async () => {
    const store = createInMemoryIdentityStore();
    const clock = new FixedClock(START);
    const totp = createTestTotpEngine();
    const otpCodec = createTestOtpCodec();
    const sms = createFakeSmsSender(clock);
    const authenticators = createAuthenticators({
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
    });
    const grants: StepUpTokenGrant[] = [];
    const stepUp = createActionStepUp({
      users: store.users,
      starts: store.stepUpStarts,
      lockouts: store.stepUpLockouts,
      unitOfWork: store.unitOfWork,
      passkeys: null,
      authenticators,
      passwordHasher: insecureTestPasswordHasher,
      otpCodec,
      messenger: createMessenger({
        sms,
        whatsapp: createFakeWhatsAppSender(clock),
        email: createFakeEmailSender(clock),
      }),
      clock,
      newId: sequentialIds(8),
      appName: 'HK',
      fingerprint: (operation, request) => JSON.stringify([operation, request]),
      tokens: {
        issue: async (grant) => {
          grants.push(grant);
          return { token: 'token', expiresAt: START };
        },
      },
      rules: [REMOVE],
    });
    const user = await store.users.create({
      id: '018f0000-0000-7000-8000-00000000c0a1',
      name: 'Femi Example',
      locale: 'en',
      identifiers: [PHONE],
      passwordHash: `test-hash:${PASSWORD}`,
      createdAt: START,
    });
    await store.users.markIdentifierVerified(user.id, PHONE, START);
    const prepared = await authenticators.prepare({ userId: user.id });
    await authenticators.check({
      userId: user.id,
      code: totp.codeAt(prepared.secret, clock.now()),
    });
    await authenticators.turnOn({ userId: user.id });
    clock.advance(30_000);
    const start = (key: string) =>
      stepUp.start({
        userId: user.id,
        sessionId: SESSION_A,
        action: REMOVE.action,
        businessId: null,
        idempotencyKey: key,
        request: {
          params: { passkeyId: '018f0000-0000-7000-8000-00000000f0a1' },
          query: {},
          body: null,
        },
      });
    const verify = (stepUpId: string, proof: StepUpProof) =>
      stepUp.verify({ userId: user.id, sessionId: SESSION_A, stepUpId, proof });
    return { store, clock, totp, sms, grants, prepared, start, verify };
  };

  it('asks a person with the app for a code from it, and sends no code', async () => {
    const { sms, start } = await setUp();
    const begun = await start('k-1');
    expect(begun.factor).toBe('authenticator');
    expect(begun.codeSent).toBeNull();
    expect(sms.sent).toEqual([]);
  });

  it('takes a code from the app, or a backup code, once each', async () => {
    const { clock, totp, grants, prepared, start, verify } = await setUp();
    const first = await start('k-1');
    const code = totp.codeAt(prepared.secret, clock.now());
    await verify(first.stepUpId, { factor: 'authenticator', code });
    const second = await start('k-2');
    expect(
      await codeOf(() =>
        verify(second.stepUpId, { factor: 'authenticator', code }),
      ),
    ).toBe(IDENTITY_ERRORS.STEP_UP_PROOF_INVALID);
    await verify(second.stepUpId, {
      factor: 'authenticator',
      code: prepared.backupCodes[0] as string,
    });
    expect(grants).toHaveLength(2);
  });

  it('does not let a person with the app answer with their password and a code', async () => {
    const { start, verify } = await setUp();
    const begun = await start('k-1');
    expect(
      await codeOf(() =>
        verify(begun.stepUpId, {
          factor: 'password_and_code',
          password: PASSWORD,
          code: '123456',
        }),
      ),
    ).toBe(IDENTITY_ERRORS.STEP_UP_FACTOR_MISMATCH);
  });
});

describe('in-memory step-up storage conformance', () => {
  for (const testCase of actionStepUpStorageConformance) {
    it(testCase.name, async () => {
      const store = createInMemoryIdentityStore();
      await testCase.run({
        starts: store.stepUpStarts,
        lockouts: store.stepUpLockouts,
        within: store.unitOfWork.run,
        ensureUser: async () => undefined,
      });
    });
  }
});
