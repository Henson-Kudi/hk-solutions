import {
  CORE_AUTH_ROUTES,
  CORE_ME_ROUTES,
  GATEWAY_FORWARD_SCOPE,
  STEP_UP_REFUSALS,
  STEP_UP_TOKEN_HEADER,
  authenticatorStatus,
  preparedAuthenticator,
  preparedBackupCodes,
  sessionTokens,
  signInResult,
  type PreparedAuthenticator,
  type SessionTokens,
} from '@hk/contracts/core-api';
import { IDENTITY_ERRORS } from '@hk/core/identity/domain';
import { postgresTestUrl } from '@hk/platform/testing';
import { Secret, TOTP } from 'otpauth';
import request from 'supertest';
import { lastCodeOf, startStepUp, stepUpToken } from '../testing/step-up';
import { startTestServer, type TestServer } from '../testing/test-server';

/**
 * The authenticator app and backup codes over HTTP (ADR 0087), with core's
 * real services, the real TOTP engine and a real PostgreSQL. The test plays
 * the person's app with otpauth. Needs HK_TEST_DATABASE_URL.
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

const PASSWORD = 'Lantern58-cobalt'; // gitleaks:allow (made up for the tests)

/** What the person's app shows `stepsAhead` steps from now. */
const appCode = (secret: string, stepsAhead = 0): string =>
  TOTP.generate({
    secret: Secret.fromBase32(secret),
    timestamp: Date.now() + stepsAhead * 30_000,
  });

describeWithPostgres('the authenticator app (ADR 0087)', () => {
  let server: TestServer;
  let people = 0;
  let keys = 0;
  const newKey = (): string => `authenticator-spec-${(keys += 1)}`;

  const http = () => request(server.app.getHttpServer());

  const publicly = async (route: string, body: object = {}) =>
    http()
      .post(route)
      .set(
        'Authorization',
        `Bearer ${await server.gateway.serviceToken({
          audience: 'core',
          scopes: [GATEWAY_FORWARD_SCOPE],
        })}`,
      )
      .send(body);

  /** A person with a verified phone and a password, signed in. */
  const signedIn = async (): Promise<string> => (await person()).auth;

  /** The same, with the phone number they sign in with. */
  const person = async (): Promise<{ phone: string; auth: string }> => {
    people += 1;
    const phone = `+2376000009${String(people).padStart(2, '0')}`;
    await publicly(CORE_AUTH_ROUTES.signUp, {
      name: 'Nia Example',
      phone,
      password: PASSWORD,
    });
    await publicly(CORE_AUTH_ROUTES.verifyCode, {
      identifier: phone,
      code: lastCodeOf(server),
    });
    const answer = await publicly(CORE_AUTH_ROUTES.signInWithPassword, {
      identifier: phone,
      password: PASSWORD,
    });
    expect(answer.status).toBe(200);
    const tokens: SessionTokens = sessionTokens.parse(answer.body);
    return {
      phone,
      auth: `Bearer ${await server.gateway.personToken({
        audience: 'core',
        userId: tokens.userId,
        sessionId: tokens.sessionId,
        signedInAt: new Date().toISOString(),
        setupOnly: false,
      })}`,
    };
  };

  /** Runs a step-up action route: a step-up first, proved as given. */
  const stepUpThen = async (
    auth: string,
    action: string,
    method: 'post' | 'delete',
    route: string,
    proof: { password?: string; authenticatorCode?: string },
  ) => {
    const key = newKey();
    const token = await stepUpToken(server, auth, {
      action,
      idempotencyKey: key,
      ...proof,
    });
    return http()
      [method](route)
      .set('Authorization', auth)
      .set('Idempotency-Key', key)
      .set(STEP_UP_TOKEN_HEADER, token);
  };

  /** Sets one up and turns it on, after a step-up with the password. */
  const turnedOn = async (auth: string): Promise<PreparedAuthenticator> => {
    const setup = await http()
      .post(CORE_ME_ROUTES.authenticatorSetup)
      .set('Authorization', auth);
    expect(setup.status).toBe(200);
    const prepared = preparedAuthenticator.parse(setup.body);
    const check = await http()
      .post(CORE_ME_ROUTES.authenticatorCheck)
      .set('Authorization', auth)
      .send({ code: appCode(prepared.secret) });
    expect(check.status).toBe(204);
    const on = await stepUpThen(
      auth,
      'core.authenticator.turn_on',
      'post',
      CORE_ME_ROUTES.authenticator,
      { password: PASSWORD },
    );
    expect(on.status).toBe(200);
    return prepared;
  };

  beforeAll(async () => {
    server = await startTestServer(adminUrl as string);
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
  });

  it('is set up, checked with a code from the app, and turned on after a step-up', async () => {
    const auth = await signedIn();
    const prepared = await turnedOn(auth);
    expect(prepared.backupCodes).toHaveLength(10);
    expect(prepared.uri).toMatch(/^otpauth:\/\/totp\/HK:Nia%20Example\?/);

    const status = await http()
      .get(CORE_ME_ROUTES.authenticator)
      .set('Authorization', auth);
    expect(authenticatorStatus.parse(status.body)).toMatchObject({
      on: true,
      backupCodesLeft: 10,
      fewBackupCodesLeft: false,
    });
  });

  it('keeps no secret where the idempotency layer stores answers, nor in the clear in its own table', async () => {
    const auth = await signedIn();
    const prepared = await turnedOn(auth);
    const kept = await server.schema.admin.query<{ text: string }>(
      `select coalesce(string_agg(response_body::text, ' '), '') as text
         from ${server.schema.name}.idempotency_keys`,
    );
    // The turn-on's answer is kept there, so the store was looked at.
    expect(kept.rows[0]?.text).toMatch(/"backupCodesLeft": ?10/);
    const sealed = await server.schema.admin.query<{ text: string }>(
      `select string_agg(secret_ciphertext, ' ') as text
         from ${server.schema.name}.authenticators`,
    );
    for (const text of [kept.rows[0]?.text, sealed.rows[0]?.text]) {
      expect(text).not.toContain(prepared.secret);
      for (const code of prepared.backupCodes) {
        expect(text).not.toContain(code);
      }
    }
  });

  it('cannot be turned on without a step-up, nor before the app proved it holds the secret', async () => {
    const auth = await signedIn();
    await http()
      .post(CORE_ME_ROUTES.authenticatorSetup)
      .set('Authorization', auth);

    const bare = await http()
      .post(CORE_ME_ROUTES.authenticator)
      .set('Authorization', auth)
      .set('Idempotency-Key', newKey());
    expect(bare.status).toBe(403);
    expect(bare.body).toMatchObject({
      code: STEP_UP_REFUSALS.REQUIRED,
      details: { action: 'core.authenticator.turn_on' },
    });

    const unchecked = await stepUpThen(
      auth,
      'core.authenticator.turn_on',
      'post',
      CORE_ME_ROUTES.authenticator,
      { password: PASSWORD },
    );
    expect(unchecked.status).toBe(409);
    expect(unchecked.body.code).toBe(IDENTITY_ERRORS.AUTHENTICATOR_NOT_CHECKED);
  });

  it('becomes what a step-up asks for: a code from the app, and no longer the password', async () => {
    const auth = await signedIn();
    const prepared = await turnedOn(auth);
    const started = await startStepUp(server, auth, {
      action: 'core.authenticator.remove',
      idempotencyKey: newKey(),
    });
    expect(started.factor).toBe('authenticator');
    expect(started.codeSent).toBeNull();

    const verify = (proof: object) =>
      http()
        .post(
          CORE_ME_ROUTES.verifyStepUp.replace(':stepUpId', started.stepUpId),
        )
        .set('Authorization', auth)
        .send(proof);
    const withPassword = await verify({
      factor: 'password_and_code',
      password: PASSWORD,
      code: '123456',
    });
    expect(withPassword.body.code).toBe(
      IDENTITY_ERRORS.STEP_UP_FACTOR_MISMATCH,
    );
    // The code used to check it was the current step's: the next one works.
    const right = await verify({
      factor: 'authenticator',
      code: appCode(prepared.secret, 1),
    });
    expect(right.status).toBe(200);
  });

  it('replaces the backup codes after a step-up with an old one, which then stops working', async () => {
    const auth = await signedIn();
    const { backupCodes: old } = await turnedOn(auth);
    const fresh = preparedBackupCodes.parse(
      (
        await http()
          .post(CORE_ME_ROUTES.newBackupCodes)
          .set('Authorization', auth)
      ).body,
    );
    const replaced = await stepUpThen(
      auth,
      'core.backup_codes.replace',
      'post',
      CORE_ME_ROUTES.backupCodes,
      { authenticatorCode: old[0] },
    );
    expect(replaced.status).toBe(200);
    expect(authenticatorStatus.parse(replaced.body).backupCodesLeft).toBe(10);

    await expect(
      stepUpToken(server, auth, {
        action: 'core.authenticator.remove',
        idempotencyKey: newKey(),
        authenticatorCode: old[1],
      }),
    ).rejects.toThrow(IDENTITY_ERRORS.STEP_UP_PROOF_INVALID);
    const removed = await stepUpThen(
      auth,
      'core.authenticator.remove',
      'delete',
      CORE_ME_ROUTES.authenticator,
      { authenticatorCode: fresh.backupCodes[0] },
    );
    expect(removed.status).toBe(204);
  });

  it('is removed after a step-up, and the password and a code are asked for again', async () => {
    const auth = await signedIn();
    const { backupCodes } = await turnedOn(auth);
    const removed = await stepUpThen(
      auth,
      'core.authenticator.remove',
      'delete',
      CORE_ME_ROUTES.authenticator,
      { authenticatorCode: backupCodes[0] },
    );
    expect(removed.status).toBe(204);

    const status = await http()
      .get(CORE_ME_ROUTES.authenticator)
      .set('Authorization', auth);
    expect(authenticatorStatus.parse(status.body)).toMatchObject({
      on: false,
      backupCodesLeft: 0,
    });
    const started = await startStepUp(server, auth, {
      action: 'core.authenticator.turn_on',
      idempotencyKey: newKey(),
    });
    expect(started.factor).toBe('password_and_code');
  });

  it('refuses a code that is not six digits before core sees it', async () => {
    const auth = await signedIn();
    await http()
      .post(CORE_ME_ROUTES.authenticatorSetup)
      .set('Authorization', auth);
    const answer = await http()
      .post(CORE_ME_ROUTES.authenticatorCheck)
      .set('Authorization', auth)
      .send({ code: '12345' });
    expect(answer.status).toBe(400);
  });

  describe('signing in in two steps (ADR 0088)', () => {
    it('answers a right password with the second step, and starts the session with a code from the app', async () => {
      const { phone, auth } = await person();
      const prepared = await turnedOn(auth);

      const first = await publicly(CORE_AUTH_ROUTES.signInWithPassword, {
        identifier: phone,
        password: PASSWORD,
        deviceName: 'Field phone',
      });
      expect(first.status).toBe(200);
      const answer = signInResult.parse(first.body);
      if (answer.outcome !== 'second_step') {
        throw new Error('no second step was asked for');
      }
      expect(answer.secondStep.token).toMatch(/^hks_/);
      expect(answer.secondStep.methods).toEqual([
        'authenticator',
        'backup_code',
      ]);

      // The code used to turn it on is spent: the app's next one.
      const second = await publicly(CORE_AUTH_ROUTES.finishSignIn, {
        token: answer.secondStep.token,
        code: appCode(prepared.secret, 1),
      });
      expect(second.status).toBe(200);
      const tokens = sessionTokens.parse(second.body);
      const sessions = await server.schema.admin.query<{
        method: string;
        second_step: string;
        device_name: string;
      }>(
        `select method, second_step, device_name
           from ${server.schema.name}.sessions where id = $1`,
        [tokens.sessionId],
      );
      expect(sessions.rows).toEqual([
        {
          method: 'password',
          second_step: 'authenticator',
          device_name: 'Field phone',
        },
      ]);
    });

    it('cancels an open recovery when the second step is a code from the app (ADR 0090)', async () => {
      const { phone, auth } = await person();
      const prepared = await turnedOn(auth);
      // The codes sent so far would hold the next back for a minute.
      await server.schema.admin.query(
        `delete from ${server.schema.name}.otp_challenges where identifier_value = $1`,
        [phone],
      );
      await publicly(CORE_AUTH_ROUTES.requestRecoveryCode, {
        identifier: phone,
      });
      const started = await publicly(CORE_AUTH_ROUTES.startRecovery, {
        identifier: phone,
        code: lastCodeOf(server),
      });
      expect(started.status).toBe(201);

      const first = signInResult.parse(
        (
          await publicly(CORE_AUTH_ROUTES.signInWithPassword, {
            identifier: phone,
            password: PASSWORD,
          })
        ).body,
      );
      if (first.outcome !== 'second_step') {
        throw new Error('no second step was asked for');
      }
      const second = await publicly(CORE_AUTH_ROUTES.finishSignIn, {
        token: first.secondStep.token,
        code: appCode(prepared.secret, 1),
      });
      expect(second.status).toBe(200);

      // The person evidently still has their app: the recovery is over.
      const open = await http()
        .get(CORE_ME_ROUTES.recovery)
        .set('Authorization', auth);
      expect(open.body).toEqual({ recovery: null });
      const rows = await server.schema.admin.query(
        `select status, cancelled_by from ${server.schema.name}.recovery_requests
          where id = $1`,
        [(started.body as { recoveryId: string }).recoveryId],
      );
      expect(rows.rows).toEqual([
        { status: 'cancelled', cancelled_by: 'sign_in' },
      ]);
    });

    it('refuses a wrong code and an unknown token, and keeps no token in the clear', async () => {
      const { phone, auth } = await person();
      await turnedOn(auth);
      const first = await publicly(CORE_AUTH_ROUTES.signInWithPassword, {
        identifier: phone,
        password: PASSWORD,
      });
      const answer = signInResult.parse(first.body);
      if (answer.outcome !== 'second_step') {
        throw new Error('no second step was asked for');
      }
      const wrong = await publicly(CORE_AUTH_ROUTES.finishSignIn, {
        token: answer.secondStep.token,
        code: 'ZZZZZ-ZZZZZ',
      });
      expect(wrong.status).toBe(422);
      expect(wrong.body).toMatchObject({
        code: IDENTITY_ERRORS.SECOND_STEP_INVALID,
        details: { attemptsLeft: 4 },
      });
      const unknown = await publicly(CORE_AUTH_ROUTES.finishSignIn, {
        token: `hks_${'x'.repeat(43)}`,
        code: '123456',
      });
      expect(unknown.status).toBe(422);
      expect(unknown.body).toMatchObject({
        code: IDENTITY_ERRORS.SECOND_STEP_EXPIRED,
      });
      const kept = await server.schema.admin.query<{ text: string }>(
        `select coalesce(string_agg(token_hash, ' '), '') as text
           from ${server.schema.name}.pending_sign_ins`,
      );
      expect(kept.rows[0]?.text).not.toContain(answer.secondStep.token);
    });

    it('answers someone without an authenticator with a session, as before, marked signed in', async () => {
      const { phone } = await person();
      const answer = await publicly(CORE_AUTH_ROUTES.signInWithPassword, {
        identifier: phone,
        password: PASSWORD,
      });
      expect(signInResult.parse(answer.body).outcome).toBe('signed_in');
    });

    it('resets the password only with a code from the app or a backup code too', async () => {
      const { phone, auth } = await person();
      const { backupCodes } = await turnedOn(auth);
      await publicly(CORE_AUTH_ROUTES.requestPasswordReset, {
        identifier: phone,
      });
      const resetCode = lastCodeOf(server);
      const NEW_PASSWORD = 'Meadow64-copper'; // gitleaks:allow (made up for the tests)

      const without = await publicly(CORE_AUTH_ROUTES.resetPassword, {
        identifier: phone,
        code: resetCode,
        newPassword: NEW_PASSWORD,
      });
      expect(without.status).toBe(422);
      expect(without.body).toMatchObject({
        code: IDENTITY_ERRORS.SECOND_STEP_REQUIRED,
      });

      const reset = await publicly(CORE_AUTH_ROUTES.resetPassword, {
        identifier: phone,
        code: resetCode,
        newPassword: NEW_PASSWORD,
        secondStepCode: backupCodes[0],
      });
      expect(reset.status).toBe(204);
      const after = await publicly(CORE_AUTH_ROUTES.signInWithPassword, {
        identifier: phone,
        password: NEW_PASSWORD,
      });
      expect(signInResult.parse(after.body).outcome).toBe('second_step');
    });
  });
});
