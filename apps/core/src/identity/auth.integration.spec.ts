import {
  CORE_AUTH_ROUTES,
  CORE_GATEWAY_ROUTES,
  GATEWAY_FORWARD_SCOPE,
  GATEWAY_SCOPES,
  codeSent,
  codeVerified,
  sessionTokens,
  signedUp,
} from '@hk/contracts/core-api';
import { LOCKOUT_RULES } from '@hk/core/identity/domain';
import { postgresTestUrl } from '@hk/platform/testing';
import { createUuidV7Generator } from '@hk/platform/universal';
import request from 'supertest';
import { startTestServer, type TestServer } from '../testing/test-server';

/**
 * Signing up and signing in over HTTP (ADR 0080), as the gateway forwards
 * them: with its own service token, carrying the forwarding scope. Core's
 * real services, a real PostgreSQL, and a fake SMS sender. Needs
 * HK_TEST_DATABASE_URL.
 *
 * Every name, phone number and password here is invented.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

const PASSWORD = 'Harbour73-green'; // gitleaks:allow (made up for the tests)
const NEW_PASSWORD = 'Lantern58-amber'; // gitleaks:allow (made up for the tests)
const newId = createUuidV7Generator();

describeWithPostgres('signing up and signing in', () => {
  let server: TestServer;
  let people = 0;

  const http = () => request(server.app.getHttpServer());

  /** As the gateway forwards a request with no session. */
  const forwarded = (scopes: string[] = [GATEWAY_FORWARD_SCOPE]) =>
    server.gateway.serviceToken({ audience: 'core', scopes });

  const post = async (
    route: string,
    body: object,
    token?: string,
  ): Promise<request.Response> =>
    http()
      .post(route)
      .set('Authorization', `Bearer ${token ?? (await forwarded())}`)
      .send(body);

  /** Whose session is this? As the gateway asks it. */
  const whose = async (accessToken: string): Promise<request.Response> =>
    post(
      CORE_GATEWAY_ROUTES.authenticateSession,
      { accessToken },
      await forwarded([GATEWAY_SCOPES.authenticateSession]),
    );

  /** The code in the last text message sent. */
  const lastCode = (): string =>
    /\b(\d{6})\b/.exec(server.sms.last()?.text ?? '')?.[1] ?? '';

  const newPhone = (): string => {
    people += 1;
    return `+2376000004${String(people).padStart(2, '0')}`;
  };

  /** A person who signed up and verified their phone, over HTTP. */
  const verifiedPerson = async () => {
    const phone = newPhone();
    const up = await post(CORE_AUTH_ROUTES.signUp, {
      name: 'Ada Example',
      phone,
      password: PASSWORD,
    });
    expect(up.status).toBe(201);
    const verified = await post(CORE_AUTH_ROUTES.verifyCode, {
      identifier: phone,
      code: lastCode(),
    });
    expect(verified.status).toBe(200);
    return { phone, userId: String(up.body.userId) };
  };

  // Starting core's real services takes more than Jest's 5 seconds on a
  // loaded machine; the other integration tests allow it 120 too.
  beforeAll(async () => {
    server = await startTestServer(adminUrl as string);
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
  });

  beforeEach(() => {
    server.sms.reset();
  });

  describe('a new person', () => {
    it('signs up, proves the number is theirs, and signs in with their password', async () => {
      const phone = newPhone();

      const up = await post(CORE_AUTH_ROUTES.signUp, {
        name: 'Ada Example',
        phone,
        password: PASSWORD,
        locale: 'fr',
      });

      expect(up.status).toBe(201);
      const answer = signedUp.parse(up.body);
      expect(answer.codeSent).toMatchObject({ kind: 'phone', channel: 'sms' });
      // Masked: the answer does not repeat the number in full.
      expect(answer.codeSent.destination).not.toBe(phone);
      expect(server.sms.sent).toHaveLength(1);
      expect(server.sms.last()?.to).toBe(phone);

      // Not before the number is verified.
      const early = await post(CORE_AUTH_ROUTES.signInWithPassword, {
        identifier: phone,
        password: PASSWORD,
      });
      expect(early.status).toBe(401);
      expect(early.body.code).toBe('IDENTITY_CREDENTIALS_INVALID');

      const verified = await post(CORE_AUTH_ROUTES.verifyCode, {
        identifier: phone,
        code: lastCode(),
      });
      expect(verified.status).toBe(200);
      // The last code verified signs the person in (ADR 0133).
      const started = codeVerified.parse(verified.body);
      expect(started).toMatchObject({
        outcome: 'signed_in',
        userId: answer.userId,
        complete: true,
        codeSent: null,
      });
      if (started.outcome !== 'signed_in') throw new Error('not signed in');
      expect((await whose(started.accessToken)).body).toMatchObject({
        userId: answer.userId,
        sessionId: started.sessionId,
        method: 'otp',
      });

      const signedIn = await post(CORE_AUTH_ROUTES.signInWithPassword, {
        identifier: phone,
        password: PASSWORD,
        deviceName: 'Ada’s phone',
      });
      expect(signedIn.status).toBe(200);
      const tokens = sessionTokens.parse(signedIn.body);
      expect(tokens.userId).toBe(answer.userId);

      // The gateway can now ask whose session it is.
      const known = await whose(tokens.accessToken);
      expect(known.status).toBe(200);
      expect(known.body).toMatchObject({
        userId: answer.userId,
        sessionId: tokens.sessionId,
        method: 'password',
      });
    });

    it('cannot use a code twice', async () => {
      const phone = newPhone();
      await post(CORE_AUTH_ROUTES.signUp, { name: 'Ada Example', phone });
      const code = lastCode();

      const first = await post(CORE_AUTH_ROUTES.verifyCode, {
        identifier: phone,
        code,
      });
      const again = await post(CORE_AUTH_ROUTES.verifyCode, {
        identifier: phone,
        code,
      });

      expect(first.status).toBe(200);
      expect(again.status).toBe(422);
      expect(again.body.code).toBe('IDENTITY_OTP_EXPIRED');
    });

    it('is refused a number a verified account already has', async () => {
      const { phone } = await verifiedPerson();

      const again = await post(CORE_AUTH_ROUTES.signUp, {
        name: 'Someone Else',
        phone,
      });

      expect(again.status).toBe(409);
      expect(again.body.code).toBe('IDENTITY_IDENTIFIER_TAKEN');
    });

    it('is told to wait, with 429 and Retry-After, when asking for a code again too soon', async () => {
      const phone = newPhone();
      await post(CORE_AUTH_ROUTES.signUp, { name: 'Ada Example', phone });

      const again = await post(CORE_AUTH_ROUTES.resendCode, {
        identifier: phone,
      });

      expect(again.status).toBe(429);
      expect(again.body.code).toBe('IDENTITY_OTP_RESEND_TOO_SOON');
      const seconds = Number(again.headers['retry-after']);
      expect(seconds).toBeGreaterThan(0);
      expect(again.body.details).toMatchObject({
        retryAfterSeconds: expect.any(Number),
      });
      // One message: the one sent at sign-up.
      expect(server.sms.sent).toHaveLength(1);
    });
  });

  describe('signing in', () => {
    it('with a code sent to the phone', async () => {
      const { phone, userId } = await verifiedPerson();
      server.sms.reset();

      const asked = await post(CORE_AUTH_ROUTES.requestSignInCode, {
        identifier: phone,
      });
      expect(asked.status).toBe(200);
      expect(codeSent.parse(asked.body).kind).toBe('phone');

      const signedIn = await post(CORE_AUTH_ROUTES.signInWithCode, {
        identifier: phone,
        code: lastCode(),
      });

      expect(signedIn.status).toBe(200);
      expect(sessionTokens.parse(signedIn.body).userId).toBe(userId);
      const known = await whose(String(signedIn.body.accessToken));
      expect(known.body.method).toBe('otp');
    });

    it('says nothing of whether a number has an account', async () => {
      const { phone } = await verifiedPerson();
      const nobody = newPhone();
      server.sms.reset();

      const known = await post(CORE_AUTH_ROUTES.requestSignInCode, {
        identifier: phone,
      });
      const unknown = await post(CORE_AUTH_ROUTES.requestSignInCode, {
        identifier: nobody,
      });

      expect(unknown.status).toBe(known.status);
      expect(Object.keys(unknown.body).sort()).toEqual(
        Object.keys(known.body).sort(),
      );
      // Only the real account was sent a code.
      expect(server.sms.sent.map((message) => message.to)).toEqual([phone]);

      const wrong = await post(CORE_AUTH_ROUTES.signInWithPassword, {
        identifier: phone,
        password: NEW_PASSWORD,
      });
      const noAccount = await post(CORE_AUTH_ROUTES.signInWithPassword, {
        identifier: nobody,
        password: PASSWORD,
      });
      expect(wrong.status).toBe(401);
      expect(noAccount.status).toBe(401);
      expect(noAccount.body.code).toBe(wrong.body.code);
      expect(noAccount.body.detail).toBe(wrong.body.detail);
    });

    it(`locks password sign-in after ${LOCKOUT_RULES.maxAttempts} wrong passwords, with 429 and Retry-After`, async () => {
      const { phone } = await verifiedPerson();
      const wrongOnce = () =>
        post(CORE_AUTH_ROUTES.signInWithPassword, {
          identifier: phone,
          password: NEW_PASSWORD,
        });

      for (let attempt = 0; attempt < LOCKOUT_RULES.maxAttempts; attempt += 1) {
        expect((await wrongOnce()).status).toBe(401);
      }
      const locked = await post(CORE_AUTH_ROUTES.signInWithPassword, {
        identifier: phone,
        // Even the right one, while locked.
        password: PASSWORD,
      });

      expect(locked.status).toBe(429);
      expect(locked.body.code).toBe('IDENTITY_ACCOUNT_LOCKED');
      expect(Number(locked.headers['retry-after'])).toBeGreaterThan(0);
    });
  });

  describe('staying signed in', () => {
    const signIn = async () => {
      const { phone } = await verifiedPerson();
      return sessionTokens.parse(
        (
          await post(CORE_AUTH_ROUTES.signInWithPassword, {
            identifier: phone,
            password: PASSWORD,
          })
        ).body,
      );
    };
    const refresh = (refreshToken: string) =>
      post(CORE_AUTH_ROUTES.refresh, { refreshToken });

    it('exchanges a refresh token for a new pair, and the old pair stops working', async () => {
      const first = await signIn();

      const refreshed = await refresh(first.refreshToken);

      expect(refreshed.status).toBe(200);
      const second = sessionTokens.parse(refreshed.body);
      expect(second.sessionId).toBe(first.sessionId);
      expect(second.accessToken).not.toBe(first.accessToken);
      expect(second.refreshToken).not.toBe(first.refreshToken);
      expect((await whose(first.accessToken)).status).toBe(401);
      expect((await whose(second.accessToken)).status).toBe(200);
    });

    it('answers a retry after a lost reply with another pair, and the unused one dies', async () => {
      const first = await signIn();
      const lost = sessionTokens.parse(
        (await refresh(first.refreshToken)).body,
      );

      // The reply never arrived, so the client tries again at once.
      const retried = await refresh(first.refreshToken);

      expect(retried.status).toBe(200);
      const kept = sessionTokens.parse(retried.body);
      expect(kept.refreshToken).not.toBe(lost.refreshToken);
      expect((await whose(lost.accessToken)).status).toBe(401);
      expect((await whose(kept.accessToken)).status).toBe(200);
    });

    it('ends the session when a refresh token is used again after its replacement was', async () => {
      const first = await signIn();
      const second = sessionTokens.parse(
        (await refresh(first.refreshToken)).body,
      );
      const third = sessionTokens.parse(
        (await refresh(second.refreshToken)).body,
      );

      // The first refresh token again: as if it had been stolen.
      const replayed = await refresh(first.refreshToken);

      expect(replayed.status).toBe(401);
      expect(replayed.body.code).toBe('IDENTITY_SESSION_INVALID');
      expect((await whose(third.accessToken)).status).toBe(401);
      expect((await refresh(third.refreshToken)).status).toBe(401);
    });
  });

  describe('a forgotten password', () => {
    it('is reset with a code, and every session ends', async () => {
      const { phone } = await verifiedPerson();
      const before = sessionTokens.parse(
        (
          await post(CORE_AUTH_ROUTES.signInWithPassword, {
            identifier: phone,
            password: PASSWORD,
          })
        ).body,
      );
      server.sms.reset();

      const asked = await post(CORE_AUTH_ROUTES.requestPasswordReset, {
        identifier: phone,
      });
      expect(asked.status).toBe(200);
      expect(codeSent.parse(asked.body).kind).toBe('phone');

      const reset = await post(CORE_AUTH_ROUTES.resetPassword, {
        identifier: phone,
        code: lastCode(),
        newPassword: NEW_PASSWORD,
      });

      expect(reset.status).toBe(204);
      expect(reset.text).toBe('');
      expect((await whose(before.accessToken)).status).toBe(401);
      const oldOne = await post(CORE_AUTH_ROUTES.signInWithPassword, {
        identifier: phone,
        password: PASSWORD,
      });
      const newOne = await post(CORE_AUTH_ROUTES.signInWithPassword, {
        identifier: phone,
        password: NEW_PASSWORD,
      });
      expect(oldOne.status).toBe(401);
      expect(newOne.status).toBe(200);
    });

    it('keeps a weak new password out, and the code still works after', async () => {
      const { phone } = await verifiedPerson();
      server.sms.reset();
      await post(CORE_AUTH_ROUTES.requestPasswordReset, { identifier: phone });
      const code = lastCode();

      const weak = await post(CORE_AUTH_ROUTES.resetPassword, {
        identifier: phone,
        code,
        newPassword: 'short',
      });
      const strong = await post(CORE_AUTH_ROUTES.resetPassword, {
        identifier: phone,
        code,
        newPassword: NEW_PASSWORD,
      });

      expect(weak.status).toBe(422);
      expect(weak.body.code).toBe('IDENTITY_PASSWORD_WEAK');
      expect(strong.status).toBe(204);
    });
  });

  describe('a request', () => {
    it.each([
      ['no body', CORE_AUTH_ROUTES.signUp, {}],
      [
        'a field the contract does not have',
        CORE_AUTH_ROUTES.signInWithPassword,
        { identifier: '+237600000499', password: PASSWORD, isAdmin: true },
      ],
      [
        'a channel that does not exist',
        CORE_AUTH_ROUTES.requestSignInCode,
        { identifier: '+237600000499', channel: 'pigeon' },
      ],
      [
        'an empty refresh token',
        CORE_AUTH_ROUTES.refresh,
        { refreshToken: '' },
      ],
    ])('with %s is a 400', async (_case, route, body) => {
      const answer = await post(route, body);

      expect(answer.status).toBe(400);
      expect(answer.body.code).toBe('REQUEST_INVALID');
    });

    it('needs no Idempotency-Key', async () => {
      const answer = await post(CORE_AUTH_ROUTES.requestSignInCode, {
        identifier: newPhone(),
      });

      expect(answer.status).toBe(200);
    });
  });

  describe('only the gateway, forwarding, may call these', () => {
    const route = CORE_AUTH_ROUTES.requestSignInCode;
    const body = { identifier: '+237600000498' };

    it('not without a token', async () => {
      const answer = await http().post(route).send(body);

      expect(answer.status).toBe(401);
    });

    it('not the gateway without the forwarding scope', async () => {
      const asking = await forwarded(Object.values(GATEWAY_SCOPES));

      expect((await post(route, body, asking)).status).toBe(403);
    });

    it('not another service', async () => {
      const token = await server.sales.serviceToken({
        audience: 'core',
        scopes: [GATEWAY_FORWARD_SCOPE],
      });

      expect((await post(route, body, token)).status).toBe(401);
    });

    it('not a key core was never given', async () => {
      const token = await server.impostor.serviceToken({
        audience: 'core',
        scopes: [GATEWAY_FORWARD_SCOPE],
      });

      expect((await post(route, body, token)).status).toBe(401);
    });

    it('not a person, whatever they may do', async () => {
      const user = await server.gateway.userToken({
        audience: 'core',
        userId: newId(),
        tenantId: newId(),
        businessId: newId(),
        sessionId: newId(),
        permissions: [GATEWAY_FORWARD_SCOPE],
      });
      const person = await server.gateway.personToken({
        audience: 'core',
        userId: newId(),
        sessionId: newId(),
        signedInAt: new Date().toISOString(),
        setupOnly: false,
      });

      expect((await post(route, body, user)).status).toBe(403);
      expect((await post(route, body, person)).status).toBe(403);
    });
  });

  it('never writes a code, a password, a token or a phone number to the log', async () => {
    server.memory.clear();
    const { phone } = await verifiedPerson();
    const code = lastCode();
    const signedIn = await post(CORE_AUTH_ROUTES.signInWithPassword, {
      identifier: phone,
      password: PASSWORD,
    });
    await post(CORE_AUTH_ROUTES.refresh, {
      refreshToken: String(signedIn.body.refreshToken),
    });

    const log = server.memory.text();
    for (const secret of [
      phone,
      code,
      PASSWORD,
      String(signedIn.body.accessToken),
      String(signedIn.body.refreshToken),
    ]) {
      expect(secret.length).toBeGreaterThan(0);
      expect(log).not.toContain(secret);
    }
  });
});
