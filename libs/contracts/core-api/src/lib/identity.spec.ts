import { CORE_PUBLIC_ROUTES } from './gateway';
import {
  AUTH_PREFIX,
  CORE_AUTH_ROUTES,
  WAIT_REFUSALS,
  cancelIdentifierChangeRequest,
  cancelRecoveryRequest,
  changeIdentifierRequest,
  codeRequest,
  codeSent,
  codeVerified,
  finishSignInRequest,
  identifierChangeView,
  identifierCodeRequest,
  recoveryCodeRequest,
  recoveryCompleted,
  recoveryView,
  refreshRequest,
  resetPasswordRequest,
  sessionTokens,
  signInResult,
  signInWithCodeRequest,
  signInWithPasswordRequest,
  signUpRequest,
  signedUp,
  verifyCodeRequest,
} from './identity';

const USER = '018f2c3a-7b1e-7000-8000-000000000001';
const SESSION = '018f2c3a-7b1e-7000-8000-000000000002';
const PHONE = '+237600000001';
const PASSWORD = 'Harbour73-green'; // gitleaks:allow (made up for the tests)

describe('the routes of signing up and signing in (ADR 0080)', () => {
  it('are all under /auth, which needs no session', () => {
    for (const route of Object.values(CORE_AUTH_ROUTES)) {
      expect(route.startsWith(`${AUTH_PREFIX}/`)).toBe(true);
      expect(route).toMatch(/^\/[a-z-]+(\/[a-z-]+)*$/);
    }
    expect(CORE_PUBLIC_ROUTES).toContainEqual({
      prefix: AUTH_PREFIX,
      kind: 'public',
    });
  });

  it('are each one address', () => {
    const routes = Object.values(CORE_AUTH_ROUTES);
    expect(new Set(routes).size).toBe(routes.length);
  });

  it('tell a client to wait on six refusals', () => {
    expect([...WAIT_REFUSALS].sort()).toEqual([
      'IDENTITY_ACCOUNT_LOCKED',
      // ADR 0084.
      'IDENTITY_INVITE_RESEND_TOO_SOON',
      'IDENTITY_OTP_RESEND_LIMIT',
      'IDENTITY_OTP_RESEND_TOO_SOON',
      // ADR 0090.
      'IDENTITY_RECOVERY_BLOCKED',
      // ADR 0086.
      'IDENTITY_STEP_UP_LOCKED',
    ]);
  });
});

describe('recovery (ADR 0090)', () => {
  it('starts or completes with the phone number or email and its code, and nothing else', () => {
    const body = { identifier: PHONE, code: '123456' };
    expect(recoveryCodeRequest.parse(body)).toEqual(body);
    expect(recoveryCodeRequest.safeParse({ identifier: PHONE }).success).toBe(
      false,
    );
    expect(
      recoveryCodeRequest.safeParse({ ...body, userId: USER }).success,
    ).toBe(false);
  });

  it('cancels with a token of a sensible length only', () => {
    expect(cancelRecoveryRequest.parse({ token: 'hkc_made-up' })).toEqual({
      token: 'hkc_made-up',
    });
    expect(cancelRecoveryRequest.safeParse({ token: '' }).success).toBe(false);
    expect(
      cancelRecoveryRequest.safeParse({ token: 'x'.repeat(513) }).success,
    ).toBe(false);
  });

  it('answers with when it is ready, and with how many passkeys were removed', () => {
    const view = {
      recoveryId: USER,
      readyAt: '2026-12-14T10:00:00.000Z',
      expiresAt: '2026-12-21T10:00:00.000Z',
    };
    expect(recoveryView.parse(view)).toEqual(view);
    expect(recoveryCompleted.parse({ removedPasskeys: 2 })).toEqual({
      removedPasskeys: 2,
    });
    expect(recoveryCompleted.safeParse({ removedPasskeys: -1 }).success).toBe(
      false,
    );
  });
});

describe('adding or changing a phone number or email (ADR 0092)', () => {
  it('asks for a code with the new one, and changes with it and its code, and nothing else', () => {
    expect(identifierCodeRequest.parse({ identifier: PHONE })).toEqual({
      identifier: PHONE,
    });
    const body = { identifier: PHONE, code: '123456' };
    expect(changeIdentifierRequest.parse(body)).toEqual(body);
    expect(
      changeIdentifierRequest.safeParse({ identifier: PHONE }).success,
    ).toBe(false);
    expect(
      changeIdentifierRequest.safeParse({ ...body, userId: USER }).success,
    ).toBe(false);
  });

  it('cancels with a token of a sensible length only', () => {
    expect(
      cancelIdentifierChangeRequest.parse({ token: 'hkx_made-up' }),
    ).toEqual({ token: 'hkx_made-up' });
    expect(
      cancelIdentifierChangeRequest.safeParse({ token: 'x'.repeat(513) })
        .success,
    ).toBe(false);
  });

  it('answers with the kind, whether it was added, and until when it can be cancelled', () => {
    const view = {
      changeId: USER,
      kind: 'email',
      added: true,
      settlesAt: '2026-12-19T10:00:00.000Z',
    };
    expect(identifierChangeView.parse(view)).toEqual(view);
    expect(
      identifierChangeView.safeParse({ ...view, kind: 'fax' }).success,
    ).toBe(false);
  });
});

describe('a request to sign up', () => {
  it('takes a name, a phone or email, and optionally a password, a language and a channel', () => {
    const full = {
      name: 'Ada Example',
      phone: PHONE,
      email: 'ada@example.com',
      password: PASSWORD,
      locale: 'fr',
      preferredChannel: 'whatsapp',
    };
    expect(signUpRequest.parse(full)).toEqual(full);
    expect(signUpRequest.parse({ name: 'Ada Example', phone: PHONE })).toEqual({
      name: 'Ada Example',
      phone: PHONE,
    });
  });

  it.each([
    ['no name', { phone: PHONE }],
    ['an empty name', { name: '', phone: PHONE }],
    ['a channel that does not exist', { name: 'Ada', preferredChannel: 'fax' }],
    ['a password of a megabyte', { name: 'Ada', password: 'x'.repeat(2048) }],
    ['a field the contract does not have', { name: 'Ada', role: 'owner' }],
  ])('refuses %s', (_case, body) => {
    expect(signUpRequest.safeParse(body).success).toBe(false);
  });
});

describe('the other requests', () => {
  it.each([
    ['verify a code', verifyCodeRequest, { identifier: PHONE, code: '123456' }],
    ['ask for a code', codeRequest, { identifier: PHONE, channel: 'sms' }],
    ['ask for a code, any channel', codeRequest, { identifier: PHONE }],
    [
      'sign in with a password',
      signInWithPasswordRequest,
      { identifier: PHONE, password: PASSWORD, deviceName: 'Ada’s phone' },
    ],
    [
      'sign in with a code',
      signInWithCodeRequest,
      { identifier: PHONE, code: '123456' },
    ],
    ['refresh', refreshRequest, { refreshToken: 'hkr_abc' }],
    [
      'reset a password',
      resetPasswordRequest,
      { identifier: PHONE, code: '123456', newPassword: PASSWORD },
    ],
    [
      'reset a password past an authenticator',
      resetPasswordRequest,
      {
        identifier: PHONE,
        code: '123456',
        newPassword: PASSWORD,
        secondStepCode: 'ABCDE-FGHJK',
      },
    ],
    [
      "take a sign-in's second step",
      finishSignInRequest,
      { token: 'hks_abc', code: '654321' },
    ],
  ])('to %s takes what it needs', (_case, schema, body) => {
    expect(schema.parse(body)).toEqual(body);
  });

  it.each([
    ['no identifier', verifyCodeRequest, { code: '123456' }],
    ['no code', signInWithCodeRequest, { identifier: PHONE }],
    ['no password', signInWithPasswordRequest, { identifier: PHONE }],
    ['an empty refresh token', refreshRequest, { refreshToken: '' }],
    ['a second step with no token', finishSignInRequest, { code: '654321' }],
    [
      'a second-step code longer than any backup code',
      finishSignInRequest,
      { token: 'hks_abc', code: 'x'.repeat(41) },
    ],
    [
      'a device name on the second step: the first step gave it',
      finishSignInRequest,
      { token: 'hks_abc', code: '654321', deviceName: 'Phone' },
    ],
    [
      'a token where a code goes',
      verifyCodeRequest,
      { identifier: PHONE, code: 'x'.repeat(40) },
    ],
    ['an extra field', codeRequest, { identifier: PHONE, userId: USER }],
  ])('refuse %s', (_case, schema, body) => {
    expect(schema.safeParse(body).success).toBe(false);
  });
});

describe('the answers', () => {
  const sent = {
    kind: 'phone',
    destination: '+237•••••001',
    channel: 'sms',
    expiresAt: '2026-12-10T09:10:00.000Z',
  };

  it('say where a code went, masked, and until when it works', () => {
    expect(codeSent.parse(sent)).toEqual(sent);
    expect(signedUp.parse({ userId: USER, codeSent: sent })).toEqual({
      userId: USER,
      codeSent: sent,
    });
    expect(
      codeVerified.parse({
        outcome: 'verified',
        userId: USER,
        complete: true,
        codeSent: null,
      }),
    ).toEqual({
      outcome: 'verified',
      userId: USER,
      complete: true,
      codeSent: null,
    });
  });

  it('give a session its two tokens and when each ends', () => {
    const tokens = {
      userId: USER,
      sessionId: SESSION,
      accessToken: 'hka_x',
      accessExpiresAt: '2026-12-10T09:15:00.000Z',
      refreshToken: 'hkr_x',
      refreshExpiresAt: '2027-01-09T09:00:00.000Z',
    };
    expect(sessionTokens.parse(tokens)).toEqual(tokens);
    expect(
      sessionTokens.safeParse({ ...tokens, refreshToken: undefined }).success,
    ).toBe(false);
  });

  it('answer a sign-in with a session, or with the second step to take (ADR 0088)', () => {
    const signedIn = {
      outcome: 'signed_in',
      userId: USER,
      sessionId: SESSION,
      accessToken: 'hka_x',
      accessExpiresAt: '2026-12-10T09:15:00.000Z',
      refreshToken: 'hkr_x',
      refreshExpiresAt: '2027-01-09T09:00:00.000Z',
    };
    const secondStep = {
      outcome: 'second_step',
      secondStep: {
        token: 'hks_x',
        expiresAt: '2026-12-10T09:05:00.000Z',
        methods: ['authenticator', 'backup_code'],
      },
    };
    expect(signInResult.parse(signedIn)).toEqual(signedIn);
    expect(signInResult.parse(secondStep)).toEqual(secondStep);
    expect(
      signInResult.safeParse({ ...signedIn, outcome: 'maybe' }).success,
    ).toBe(false);
    expect(
      signInResult.safeParse({
        outcome: 'second_step',
        secondStep: { ...secondStep.secondStep, methods: ['sms'] },
      }).success,
    ).toBe(false);
  });
});
