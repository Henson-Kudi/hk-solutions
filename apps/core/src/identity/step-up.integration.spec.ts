import {
  CORE_AUTH_ROUTES,
  CORE_ME_ROUTES,
  GATEWAY_FORWARD_SCOPE,
  STEP_UP_REFUSALS,
  STEP_UP_TOKEN_HEADER,
  passkeyCeremony,
  passkeySummary,
  sessionTokens,
  type SessionTokens,
} from '@hk/contracts/core-api';
import { FakePasskeyDevice } from '@hk/core/identity/application';
import { postgresTestUrl } from '@hk/platform/testing';
import { createHash } from 'node:crypto';
import request from 'supertest';
import { lastCodeOf, startStepUp, stepUpToken } from '../testing/step-up';
import { startTestServer, type TestServer } from '../testing/test-server';

/**
 * Step-up for sensitive actions over HTTP (ADR 0086), on removing a
 * passkey: a token works for exactly the request it was given for, in the
 * session that proved it, with the key it named. Core's real services and a
 * real PostgreSQL. Needs HK_TEST_DATABASE_URL.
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

const PASSWORD = 'Harbour72-amber'; // gitleaks:allow (made up for the tests)
const REMOVE = 'core.passkeys.remove';

describeWithPostgres('step-up for sensitive actions', () => {
  let server: TestServer;
  let people = 0;
  let keys = 0;
  const newKey = (): string => `step-up-spec-${(keys += 1)}`;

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
  const signedIn = async (): Promise<SessionTokens> => {
    people += 1;
    const phone = `+2376000008${String(people).padStart(2, '0')}`;
    await publicly(CORE_AUTH_ROUTES.signUp, {
      name: 'Dara Example',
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
    return sessionTokens.parse(answer.body);
  };

  const personAuth = async (
    tokens: SessionTokens,
    sessionId = tokens.sessionId,
  ): Promise<string> =>
    `Bearer ${await server.gateway.personToken({
      audience: 'core',
      userId: tokens.userId,
      sessionId,
      signedInAt: new Date().toISOString(),
      setupOnly: false,
    })}`;

  const passkeyRoute = (id: string): string =>
    CORE_ME_ROUTES.passkey.replace(':passkeyId', id);

  /** Adds two passkeys after a step-up each; the device that holds the first. */
  const withTwoPasskeys = async (tokens: SessionTokens) => {
    const auth = await personAuth(tokens);
    const add = async (name: string, proveWith?: FakePasskeyDevice) => {
      const ceremony = passkeyCeremony.parse(
        (
          await http()
            .post(CORE_ME_ROUTES.passkeyRegistrationOptions)
            .set('Authorization', auth)
        ).body,
      );
      const device = new FakePasskeyDevice(`credential-${people}-${name}`);
      const body = {
        challengeId: ceremony.challengeId,
        response: device.register(ceremony.options),
        name,
      };
      const key = newKey();
      const token = await stepUpToken(server, auth, {
        action: 'core.passkeys.add',
        body,
        idempotencyKey: key,
        password: PASSWORD,
        device: proveWith,
      });
      const answer = await http()
        .post(CORE_ME_ROUTES.passkeys)
        .set('Authorization', auth)
        .set('Idempotency-Key', key)
        .set(STEP_UP_TOKEN_HEADER, token)
        .send(body);
      expect(answer.status).toBe(201);
      return { device, id: passkeySummary.parse(answer.body).id };
    };
    const first = await add('one');
    const second = await add('two', first.device);
    return { device: first.device, first: first.id, second: second.id };
  };

  const remove = (
    auth: string,
    id: string,
    key: string,
    token: string | null,
  ) => {
    const call = http()
      .delete(passkeyRoute(id))
      .set('Authorization', auth)
      .set('Idempotency-Key', key);
    return token === null ? call : call.set(STEP_UP_TOKEN_HEADER, token);
  };

  beforeAll(async () => {
    server = await startTestServer(adminUrl as string);
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
  });

  it('answers 403 STEP_UP_REQUIRED, naming the action, when the token is missing', async () => {
    const tokens = await signedIn();
    const { first } = await withTwoPasskeys(tokens);
    const answer = await remove(
      await personAuth(tokens),
      first,
      newKey(),
      null,
    );
    expect(answer.status).toBe(403);
    expect(answer.body).toMatchObject({
      code: STEP_UP_REFUSALS.REQUIRED,
      details: { action: REMOVE },
    });
  });

  it('takes the token for exactly its request, key and session, and nothing else', async () => {
    const tokens = await signedIn();
    const { device, first, second } = await withTwoPasskeys(tokens);
    const auth = await personAuth(tokens);
    const key = newKey();
    const token = await stepUpToken(server, auth, {
      action: REMOVE,
      params: { passkeyId: first },
      idempotencyKey: key,
      device,
    });

    const refusals = [
      // Another passkey than the one confirmed.
      await remove(auth, second, key, token),
      // Another key: it would run the action a second time.
      await remove(auth, first, newKey(), token),
      // Another session of the same person.
      await remove(
        await personAuth(tokens, '0190a000-0000-7000-8000-0000000000aa'),
        first,
        key,
        token,
      ),
      // Not a token core signed.
      await remove(auth, first, key, `${token.slice(0, -4)}AAAA`),
    ];
    for (const answer of refusals) {
      expect(answer.status).toBe(403);
      expect(answer.body.code).toBe(STEP_UP_REFUSALS.INVALID);
    }

    // The request it was given for: once, and the same answer if sent again.
    expect((await remove(auth, first, key, token)).status).toBe(204);
    expect((await remove(auth, first, key, token)).status).toBe(204);
    const listed = await http()
      .get(CORE_ME_ROUTES.passkeys)
      .set('Authorization', auth);
    expect(listed.body.passkeys.map((p: { id: string }) => p.id)).toEqual([
      second,
    ]);

    // A refused token is logged with why, and never itself.
    const logged = server.memory.text();
    expect(logged).toContain('step-up token refused');
    expect(logged).not.toContain(token);
  });

  it('keeps only the keyed fingerprint of the request, in its step-up and its idempotency key (ADR 0089)', async () => {
    const tokens = await signedIn();
    const { device, first } = await withTwoPasskeys(tokens);
    const auth = await personAuth(tokens);
    const key = newKey();
    const operation = `DELETE ${CORE_ME_ROUTES.passkey}`;
    const keyed = server.parts.stepUp.fingerprint(operation, {
      params: { passkeyId: first },
      query: {},
      body: null,
    });
    // What was kept before ADR 0089: a plain SHA-256 of the same text.
    const plain = createHash('sha256')
      .update(
        `{"operation":"${operation}","request":{"body":null,"params":{"passkeyId":"${first}"},"query":{}}}`,
      )
      .digest('hex');
    const kept = async (sql: string): Promise<string[]> =>
      (
        await server.schema.admin.query<{ request_hash: string }>(sql, [key])
      ).rows.map((row) => row.request_hash);

    // A step-up waiting for its proof: the row goes once it is proved.
    await startStepUp(server, auth, {
      action: REMOVE,
      params: { passkeyId: first },
      idempotencyKey: key,
    });
    expect(
      await kept(
        `select request_hash from ${server.schema.name}.step_up_starts where idempotency_key = $1`,
      ),
    ).toEqual([keyed]);

    const token = await stepUpToken(server, auth, {
      action: REMOVE,
      params: { passkeyId: first },
      idempotencyKey: key,
      device,
    });
    expect((await remove(auth, first, key, token)).status).toBe(204);
    expect(
      await kept(
        `select request_hash from ${server.schema.name}.idempotency_keys where key = $1`,
      ),
    ).toEqual([keyed]);
    expect(keyed).not.toBe(plain);
  });

  it('does not let a person with a passkey answer with a code instead', async () => {
    const tokens = await signedIn();
    const { first } = await withTwoPasskeys(tokens);
    const auth = await personAuth(tokens);
    const started = await startStepUp(server, auth, {
      action: REMOVE,
      params: { passkeyId: first },
      idempotencyKey: newKey(),
    });
    expect(started.factor).toBe('passkey');
    const answer = await http()
      .post(CORE_ME_ROUTES.verifyStepUp.replace(':stepUpId', started.stepUpId))
      .set('Authorization', auth)
      .send({
        factor: 'password_and_code',
        password: PASSWORD,
        code: '123456',
      });
    expect(answer.body.code).toBe('IDENTITY_STEP_UP_FACTOR_MISMATCH');
  });

  it('locks a person out for fifteen minutes after five wrong answers, with Retry-After', async () => {
    const tokens = await signedIn();
    const auth = await personAuth(tokens);
    const start = () =>
      startStepUp(server, auth, {
        action: REMOVE,
        params: { passkeyId: '0190a000-0000-7000-8000-0000000000bb' },
        idempotencyKey: newKey(),
      });
    const wrong = (stepUpId: string) =>
      http()
        .post(CORE_ME_ROUTES.verifyStepUp.replace(':stepUpId', stepUpId))
        .set('Authorization', auth)
        .send({
          factor: 'password_and_code',
          password: 'Wrong-pass-1',
          code: '000000',
        });

    const started = await start();
    expect(started.factor).toBe('password_and_code');
    for (let n = 0; n < 5; n += 1) {
      const answer = await wrong(started.stepUpId);
      expect(answer.body.code).toBe('IDENTITY_STEP_UP_PROOF_INVALID');
    }
    const later = await start();
    const locked = await wrong(later.stepUpId);
    expect(locked.status).toBe(429);
    expect(locked.body.code).toBe('IDENTITY_STEP_UP_LOCKED');
    expect(locked.headers['retry-after']).toBe('900');
  });

  it('refuses to start for an action nobody registered, or a request that does not fit it', async () => {
    const tokens = await signedIn();
    const auth = await personAuth(tokens);
    const start = (body: object) =>
      http().post(CORE_ME_ROUTES.stepUp).set('Authorization', auth).send(body);

    const unknown = await start({
      action: 'core.everything.delete',
      idempotencyKey: newKey(),
      request: {},
    });
    expect(unknown.body.code).toBe('IDENTITY_STEP_UP_ACTION_UNKNOWN');

    const misfit = await start({
      action: REMOVE,
      idempotencyKey: newKey(),
      request: { params: { passkeyId: 'not-a-uuid' } },
    });
    expect(misfit.body.code).toBe('IDENTITY_STEP_UP_REQUEST_INVALID');
  });

  it('keeps /me/step-up for a person token', async () => {
    expect((await http().post(CORE_ME_ROUTES.stepUp).send({})).status).toBe(
      401,
    );
  });
});
