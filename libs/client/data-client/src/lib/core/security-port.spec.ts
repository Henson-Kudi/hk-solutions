import {
  IDEMPOTENCY_KEY_HEADER,
  STEP_UP_REFUSALS,
  STEP_UP_TOKEN_HEADER,
} from '@hk/contracts/core-api';
import { createApiClient } from '../api-client';
import { ApiProblem } from '../errors';
import { json, recordingFetch } from '../recording-fetch';
import { createTransport } from '../transport';
import {
  FAKE_AUTHENTICATOR_CODE,
  FAKE_PASSWORD,
  FAKE_STEP_UP_CODE,
  FakeSecurity,
} from './fake-security';
import { httpSecurity } from './security-port';

// Every value is made up.
const CHALLENGE = '01940000-0000-7000-8000-0000000000c1';
const STEP_UP = '01940000-0000-7000-8000-0000000000e1';
const KEY = 'key-0001';

const passkey = {
  id: '01940000-0000-7000-8000-0000000000d1',
  name: 'Ada’s phone',
  createdAt: '2027-01-01T09:00:00.000Z',
  lastUsedAt: null,
  multiDevice: true,
  backedUp: true,
};
const status = {
  on: true,
  since: '2027-01-01T09:00:00.000Z',
  backupCodesLeft: 10,
  fewBackupCodesLeft: false,
};
const response = {
  id: 'BAUG',
  rawId: 'BAUG',
  type: 'public-key',
  response: {},
};

const codeOf = async (action: () => Promise<unknown>) => {
  try {
    await action();
  } catch (error) {
    if (error instanceof ApiProblem) return error.problem.code;
    throw error;
  }
  throw new Error('nothing was refused');
};

describe('the person’s security over HTTP', () => {
  it('asks each /me route, with the key and the step-up token on the actions', async () => {
    const { fetch, asked } = recordingFetch(
      json(200, { passkeys: [] }),
      json(200, {
        challengeId: CHALLENGE,
        options: { challenge: 'AQID' },
        expiresAt: '2027-01-01T09:05:00.000Z',
      }),
      json(201, passkey),
      json(200, { ...status, on: false, since: null, backupCodesLeft: 0 }),
      json(200, {
        secret: 'JBSWY3DPEHPK3PXP',
        uri: 'otpauth://totp/HK?secret=JBSWY3DPEHPK3PXP',
        backupCodes: ['a-1'],
        expiresAt: '2027-01-01T09:15:00.000Z',
      }),
      new Response(null, { status: 204 }),
      json(200, status),
      json(201, {
        stepUpId: STEP_UP,
        action: 'core.authenticator.turn_on',
        summary: 'Turn on the authenticator app',
        factor: 'password_and_code',
        passkey: null,
        codeSent: null,
        expiresAt: '2027-01-01T09:10:00.000Z',
      }),
      json(200, { token: 'granted', expiresAt: '2027-01-01T09:12:00.000Z' }),
    );
    const security = httpSecurity(
      createApiClient({
        transport: createTransport({ baseUrl: '', fetch }),
        session: { accessToken: async () => 'token', renew: async () => null },
      }),
    );

    await security.passkeys();
    await security.passkeyRegistrationOptions();
    await security.addPasskey(
      { challengeId: CHALLENGE, response },
      { idempotencyKey: KEY },
    );
    await security.authenticatorStatus();
    await security.setUpAuthenticator();
    await security.checkAuthenticator({ code: '123456' });
    expect(
      await security.turnOnAuthenticator({
        idempotencyKey: KEY,
        stepUpToken: 'granted',
      }),
    ).toEqual(status);
    await security.startStepUp({
      action: 'core.authenticator.turn_on',
      idempotencyKey: KEY,
      request: { params: {}, query: {} },
    });
    expect(
      await security.verifyStepUp(STEP_UP, {
        factor: 'code',
        code: '123456',
      }),
    ).toEqual({ token: 'granted', expiresAt: '2027-01-01T09:12:00.000Z' });

    expect(asked.map((each) => `${each.init.method} ${each.url}`)).toEqual([
      'GET /v1/me/passkeys',
      'POST /v1/me/passkeys/registration-options',
      'POST /v1/me/passkeys',
      'GET /v1/me/authenticator',
      'POST /v1/me/authenticator/setup',
      'POST /v1/me/authenticator/check',
      'POST /v1/me/authenticator',
      'POST /v1/me/step-up',
      `POST /v1/me/step-up/${STEP_UP}/verify`,
    ]);
    // The action goes with the key it was first sent with, and its token.
    expect(asked[2]?.init.headers).toMatchObject({
      [IDEMPOTENCY_KEY_HEADER]: KEY,
    });
    expect(asked[2]?.init.headers).not.toHaveProperty(STEP_UP_TOKEN_HEADER);
    expect(asked[6]?.init.headers).toMatchObject({
      [IDEMPOTENCY_KEY_HEADER]: KEY,
      [STEP_UP_TOKEN_HEADER]: 'granted',
    });
    // None of these is in a business.
    for (const each of asked)
      expect(each.init.headers).not.toHaveProperty('x-business-id');
  });
});

describe('the fake of the person’s security', () => {
  it('adds a passkey at once when no step-up is needed, as for a setup-only session', async () => {
    const security = new FakeSecurity();
    const ceremony = await security.passkeyRegistrationOptions();
    await security.addPasskey(
      { challengeId: ceremony.challengeId, response, name: 'Laptop' },
      { idempotencyKey: KEY },
    );
    expect((await security.passkeys()).passkeys.map((p) => p.name)).toEqual([
      'Laptop',
    ]);
  });

  it('asks for a step-up, and takes its token for that key only', async () => {
    const security = new FakeSecurity({ stepUpRequired: true });
    const add = (auth: { idempotencyKey: string; stepUpToken?: string }) =>
      security.addPasskey({ challengeId: CHALLENGE, response }, auth);
    expect(await codeOf(() => add({ idempotencyKey: KEY }))).toBe(
      STEP_UP_REFUSALS.REQUIRED,
    );
    const started = await security.startStepUp({
      action: 'core.passkeys.add',
      idempotencyKey: KEY,
      request: { params: {}, query: {} },
    });
    expect(started.factor).toBe('password_and_code');
    expect(
      await codeOf(() =>
        security.verifyStepUp(started.stepUpId, {
          factor: 'password_and_code',
          password: 'wrong',
          code: FAKE_STEP_UP_CODE,
        }),
      ),
    ).toBe('IDENTITY_STEP_UP_PROOF_INVALID');
    const { token } = await security.verifyStepUp(started.stepUpId, {
      factor: 'password_and_code',
      password: FAKE_PASSWORD,
      code: FAKE_STEP_UP_CODE,
    });
    expect(
      await codeOf(() =>
        add({ idempotencyKey: 'another-key', stepUpToken: token }),
      ),
    ).toBe(STEP_UP_REFUSALS.INVALID);
    await add({ idempotencyKey: KEY, stepUpToken: token });
    expect((await security.passkeys()).passkeys).toHaveLength(1);
  });

  it('turns the authenticator on only once a code from it was checked', async () => {
    const security = new FakeSecurity();
    expect(await codeOf(() => security.checkAuthenticator({ code: '1' }))).toBe(
      'IDENTITY_AUTHENTICATOR_NOT_PREPARED',
    );
    const prepared = await security.setUpAuthenticator();
    expect(prepared.backupCodes).toHaveLength(10);
    expect(
      await codeOf(() => security.turnOnAuthenticator({ idempotencyKey: KEY })),
    ).toBe('IDENTITY_AUTHENTICATOR_NOT_CHECKED');
    expect(
      await codeOf(() => security.checkAuthenticator({ code: '000000' })),
    ).toBe('IDENTITY_AUTHENTICATOR_CODE_INVALID');
    await security.checkAuthenticator({ code: FAKE_AUTHENTICATOR_CODE });
    expect(
      (await security.turnOnAuthenticator({ idempotencyKey: KEY })).on,
    ).toBe(true);
    expect(await codeOf(() => security.setUpAuthenticator())).toBe(
      'IDENTITY_AUTHENTICATOR_EXISTS',
    );
  });

  it('answers as core does where passkeys are off', async () => {
    const security = new FakeSecurity({ passkeysOn: false });
    expect(await codeOf(() => security.passkeyRegistrationOptions())).toBe(
      'IDENTITY_PASSKEYS_OFF',
    );
  });
});
