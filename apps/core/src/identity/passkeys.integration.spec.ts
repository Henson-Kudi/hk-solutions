import {
  CORE_AUTH_ROUTES,
  CORE_ME_ROUTES,
  GATEWAY_FORWARD_SCOPE,
  PASSKEYS_OFF,
  myPasskeys,
  passkeyCeremony,
  passkeySummary,
  sessionTokens,
  type PasskeyCeremony,
  type SessionTokens,
} from '@hk/contracts/core-api';
import { FakePasskeyDevice } from '@hk/core/identity/application';
import { postgresTestUrl } from '@hk/platform/testing';
import request from 'supertest';
import { startTestServer, type TestServer } from '../testing/test-server';

/**
 * Passkeys over HTTP (ADR 0085), as the gateway forwards each request: a
 * person token for adding and managing them under /me, a service token for
 * signing in under /auth. Core's real services and a real PostgreSQL; a
 * fake verifier and a fake device stand in for WebAuthn, whose real
 * checks are tested in core/identity/infra-webauthn. Needs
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

const PASSWORD = 'Lantern58-quiet'; // gitleaks:allow (made up for the tests)

describeWithPostgres('passkeys', () => {
  let server: TestServer;
  let people = 0;

  const http = () => request(server.app.getHttpServer());
  const lastCode = (): string =>
    /\b(\d{6})\b/.exec(server.sms.last()?.text ?? '')?.[1] ?? '';

  /** As the gateway forwards a request with no session. */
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

  /** Signs a person up with a phone number, verified, and signs them in. */
  const signedIn = async (): Promise<SessionTokens> => {
    people += 1;
    const phone = `+2376000007${String(people).padStart(2, '0')}`;
    await publicly(CORE_AUTH_ROUTES.signUp, {
      name: 'Cleo Example',
      phone,
      password: PASSWORD,
    });
    await publicly(CORE_AUTH_ROUTES.verifyCode, {
      identifier: phone,
      code: lastCode(),
    });
    const answer = await publicly(CORE_AUTH_ROUTES.signInWithPassword, {
      identifier: phone,
      password: PASSWORD,
    });
    expect(answer.status).toBe(200);
    return sessionTokens.parse(answer.body);
  };

  /** The Authorization header the gateway sends for this session. */
  const personAuth = async (tokens: SessionTokens): Promise<string> =>
    `Bearer ${await server.gateway.personToken({
      audience: 'core',
      userId: tokens.userId,
      sessionId: tokens.sessionId,
      signedInAt: new Date().toISOString(),
    })}`;

  const passkeyRoute = (id: string): string =>
    CORE_ME_ROUTES.passkey.replace(':passkeyId', id);

  /** Asks for registration options, as a person. */
  const registrationOptions = async (
    tokens: SessionTokens,
  ): Promise<PasskeyCeremony> => {
    const answer = await http()
      .post(CORE_ME_ROUTES.passkeyRegistrationOptions)
      .set('Authorization', await personAuth(tokens));
    expect(answer.status).toBe(200);
    return passkeyCeremony.parse(answer.body);
  };

  /** Adds a passkey on a new device, and returns the device. */
  const addPasskey = async (
    tokens: SessionTokens,
    name: string,
  ): Promise<{ device: FakePasskeyDevice; id: string }> => {
    const ceremony = await registrationOptions(tokens);
    const device = new FakePasskeyDevice(`credential-${people}-${name}`);
    const answer = await http()
      .post(CORE_ME_ROUTES.passkeys)
      .set('Authorization', await personAuth(tokens))
      .send({
        challengeId: ceremony.challengeId,
        response: device.register(ceremony.options),
        name,
      });
    expect(answer.status).toBe(201);
    return { device, id: passkeySummary.parse(answer.body).id };
  };

  /** Signs in with the device, through the two /auth routes. */
  const signInWith = async (device: FakePasskeyDevice) => {
    const started = await publicly(CORE_AUTH_ROUTES.passkeySignInOptions);
    expect(started.status).toBe(200);
    const ceremony = passkeyCeremony.parse(started.body);
    return publicly(CORE_AUTH_ROUTES.signInWithPasskey, {
      challengeId: ceremony.challengeId,
      response: device.authenticate(ceremony.options),
      deviceName: 'Cleo laptop',
    });
  };

  beforeAll(async () => {
    server = await startTestServer(adminUrl as string);
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
  });

  it('adds a passkey, signs in with it, lists, renames and removes it', async () => {
    const tokens = await signedIn();
    const { device, id } = await addPasskey(tokens, 'Cleo phone');

    const signIn = await signInWith(device);
    expect(signIn.status).toBe(200);
    const session = sessionTokens.parse(signIn.body);
    expect(session.userId).toBe(tokens.userId);
    expect(session.sessionId).not.toBe(tokens.sessionId);

    const renamed = await http()
      .patch(passkeyRoute(id))
      .set('Authorization', await personAuth(tokens))
      .send({ name: 'Cleo old phone' });
    expect(renamed.status).toBe(204);

    const listed = await http()
      .get(CORE_ME_ROUTES.passkeys)
      .set('Authorization', await personAuth(tokens));
    expect(listed.status).toBe(200);
    const { passkeys } = myPasskeys.parse(listed.body);
    expect(passkeys).toHaveLength(1);
    expect(passkeys[0]).toMatchObject({ id, name: 'Cleo old phone' });
    expect(passkeys[0]?.lastUsedAt).not.toBeNull();
    // No key material leaves core.
    expect(JSON.stringify(listed.body)).not.toContain(device.publicKey);

    const removed = await http()
      .delete(passkeyRoute(id))
      .set('Authorization', await personAuth(tokens));
    expect(removed.status).toBe(204);
    const afterwards = await signInWith(device);
    expect(afterwards.status).not.toBe(200);
    expect(afterwards.body.code).toBe('IDENTITY_PASSKEY_INVALID');
  });

  it('accepts an answer to a challenge once', async () => {
    const tokens = await signedIn();
    const ceremony = await registrationOptions(tokens);
    const device = new FakePasskeyDevice(`credential-once-${people}`);
    const body = {
      challengeId: ceremony.challengeId,
      response: device.register(ceremony.options),
    };
    const first = await http()
      .post(CORE_ME_ROUTES.passkeys)
      .set('Authorization', await personAuth(tokens))
      .send(body);
    expect(first.status).toBe(201);
    const again = await http()
      .post(CORE_ME_ROUTES.passkeys)
      .set('Authorization', await personAuth(tokens))
      .send(body);
    expect(again.body.code).toBe('IDENTITY_PASSKEY_INVALID');
  });

  it('refuses a sign-in the device did not verify the person for', async () => {
    const tokens = await signedIn();
    const { device } = await addPasskey(tokens, 'Cleo key');
    device.userVerified = false;
    const answer = await signInWith(device);
    expect(answer.status).not.toBe(200);
    expect(answer.body.code).toBe('IDENTITY_PASSKEY_INVALID');
  });

  it("lets nobody rename or remove another person's passkey", async () => {
    const owner = await signedIn();
    const other = await signedIn();
    const { device, id } = await addPasskey(owner, 'Cleo tablet');

    await http()
      .patch(passkeyRoute(id))
      .set('Authorization', await personAuth(other))
      .send({ name: 'Mine now' });
    await http()
      .delete(passkeyRoute(id))
      .set('Authorization', await personAuth(other));

    const listed = await http()
      .get(CORE_ME_ROUTES.passkeys)
      .set('Authorization', await personAuth(owner));
    expect(myPasskeys.parse(listed.body).passkeys).toMatchObject([
      { id, name: 'Cleo tablet' },
    ]);
    expect((await signInWith(device)).status).toBe(200);
  });

  it('keeps /me for a person token, and /auth for the gateway', async () => {
    expect(
      (await http().post(CORE_ME_ROUTES.passkeyRegistrationOptions)).status,
    ).toBe(401);
    expect(
      (await http().post(CORE_AUTH_ROUTES.passkeySignInOptions)).status,
    ).toBe(401);
  });

  it('refuses a response that is not an object, or too large', async () => {
    const started = await publicly(CORE_AUTH_ROUTES.passkeySignInOptions);
    const { challengeId } = passkeyCeremony.parse(started.body);
    for (const response of ['a string', { padding: 'x'.repeat(20_000) }]) {
      const answer = await publicly(CORE_AUTH_ROUTES.signInWithPasskey, {
        challengeId,
        response,
      });
      expect(answer.status).toBe(400);
    }
  });
});

describeWithPostgres('passkeys, off', () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startTestServer(adminUrl as string, {
      // As a deployment with no PASSKEY_RP_ID.
      settings: (settings) => ({ ...settings, passkeyVerifier: null }),
    });
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
  });

  it('answers every passkey route with 404 and a code a client knows', async () => {
    const http = () => request(server.app.getHttpServer());
    const gateway = `Bearer ${await server.gateway.serviceToken({
      audience: 'core',
      scopes: [GATEWAY_FORWARD_SCOPE],
    })}`;
    const person = `Bearer ${await server.gateway.personToken({
      audience: 'core',
      userId: '0190a000-0000-7000-8000-000000000001',
      sessionId: '0190a000-0000-7000-8000-000000000002',
      signedInAt: new Date().toISOString(),
    })}`;
    const answers = [
      await http()
        .post(CORE_AUTH_ROUTES.passkeySignInOptions)
        .set('Authorization', gateway),
      await http()
        .post(CORE_ME_ROUTES.passkeyRegistrationOptions)
        .set('Authorization', person),
      await http().get(CORE_ME_ROUTES.passkeys).set('Authorization', person),
    ];
    for (const answer of answers) {
      expect(answer.status).toBe(404);
      expect(answer.body.code).toBe(PASSKEYS_OFF);
    }
  });
});
