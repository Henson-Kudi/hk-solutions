import {
  CORE_AUTH_ROUTES,
  CORE_GATEWAY_ROUTES,
  CORE_ME_ROUTES,
  GATEWAY_FORWARD_SCOPE,
  GATEWAY_SCOPES,
  STEP_UP_REFUSALS,
  STEP_UP_TOKEN_HEADER,
  authenticatedSession,
  passkeyCeremony,
  preparedAuthenticator,
  signInResult,
  type AuthenticatedSession,
} from '@hk/contracts/core-api';
import {
  FakePasskeyDevice,
  giveFakePasskey,
} from '@hk/core/identity/application';
import { IDENTITY_ERRORS } from '@hk/core/identity/domain';
import { ALLOW_SETUP_ONLY_METADATA } from '@hk/platform/internal-auth';
import { postgresTestUrl } from '@hk/platform/testing';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Secret, TOTP } from 'otpauth';
import request from 'supertest';
import { lastCodeOf, stepUpToken } from '../testing/step-up';
import { startTestServer, type TestServer } from '../testing/test-server';
import { MeController } from './me.controller';

/**
 * A passkey or the authenticator, required (ADR 0094, ADR 0095), over HTTP:
 * what a setup-only session may do, and how it stops being one. The person
 * token says what core's own answer to the gateway said, so these tests go
 * the way a request does. Needs HK_TEST_DATABASE_URL.
 *
 * Every name, phone number and password here is invented.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const PASSWORD = 'Copper27-meadow'; // gitleaks:allow (made up for the tests)
const SETUP_FIRST = {
  status: 403,
  code: IDENTITY_ERRORS.STRONG_FACTOR_REQUIRED,
};

/** Every route of /me, as its controller declares it. */
const ROUTES = Object.getOwnPropertyNames(MeController.prototype)
  .filter((name) => name !== 'constructor')
  .map((name) => {
    const handler = (
      MeController.prototype as unknown as Record<string, object>
    )[name] as object;
    const method = Reflect.getMetadata(METHOD_METADATA, handler) as number;
    const path = Reflect.getMetadata(PATH_METADATA, handler) as string;
    return {
      method: RequestMethod[method] as string,
      path,
      open: Reflect.getMetadata(ALLOW_SETUP_ONLY_METADATA, handler) === true,
    };
  });

describe('the routes of /me a setup-only session reaches', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });

  it('are those that set up a passkey or the authenticator, and signing out', () => {
    expect(
      ROUTES.filter(({ open }) => open)
        .map(({ method, path }) => `${method} ${path}`)
        .sort(),
    ).toEqual([
      'GET /me/authenticator',
      'GET /me/passkeys',
      'POST /me/authenticator',
      'POST /me/authenticator/check',
      'POST /me/authenticator/setup',
      'POST /me/passkeys',
      'POST /me/passkeys/registration-options',
      'POST /me/sign-out',
      'POST /me/step-up',
      'POST /me/step-up/:stepUpId/verify',
    ]);
  });
});

describeWithPostgres('someone who must have a strong factor, with none', () => {
  let server: TestServer;
  let people = 0;
  let keys = 0;
  const newKey = (): string => `strong-factor-spec-${(keys += 1)}`;
  let shop: { tenantId: string; businessId: string };
  let ownerId: string;
  let markedRoleId: string;

  const http = () => request(server.app.getHttpServer());

  const asService = async (scope: string): Promise<string> =>
    `Bearer ${await server.gateway.serviceToken({
      audience: 'core',
      scopes: [scope],
    })}`;
  const publicly = async (route: string, body: object) =>
    http()
      .post(route)
      .set('Authorization', await asService(GATEWAY_FORWARD_SCOPE))
      .send(body);

  /** An account with a verified phone number and a password. */
  const person = async (): Promise<{ userId: string; phone: string }> => {
    people += 1;
    const phone = `+2376000040${String(people).padStart(2, '0')}`;
    const made = await publicly(CORE_AUTH_ROUTES.signUp, {
      name: 'Ori Example',
      phone,
      password: PASSWORD,
    });
    await publicly(CORE_AUTH_ROUTES.verifyCode, {
      identifier: phone,
      code: lastCodeOf(server),
    });
    return { userId: made.body.userId, phone };
  };

  /** Signs in, and answers the outcome with the access token. */
  const signIn = async (phone: string) => {
    const answer = await publicly(CORE_AUTH_ROUTES.signInWithPassword, {
      identifier: phone,
      password: PASSWORD,
    });
    expect(answer.status).toBe(200);
    const result = signInResult.parse(answer.body);
    if (result.outcome === 'second_step') throw new Error('one step expected');
    return result;
  };

  /** What core tells the gateway of a session. */
  const sessionOf = async (
    accessToken: string,
  ): Promise<AuthenticatedSession> => {
    const answer = await http()
      .post(CORE_GATEWAY_ROUTES.authenticateSession)
      .set('Authorization', await asService(GATEWAY_SCOPES.authenticateSession))
      .send({ accessToken });
    return authenticatedSession.parse(answer.body);
  };

  /** The header the gateway sends for a request with this access token. */
  const authFor = async (
    accessToken: string,
    signedInAt?: string,
  ): Promise<string> => {
    const session = await sessionOf(accessToken);
    return `Bearer ${await server.gateway.personToken({
      audience: 'core',
      userId: session.userId,
      sessionId: session.sessionId,
      signedInAt: signedInAt ?? new Date(session.signedInAt).toISOString(),
      setupOnly: session.setupOnly,
    })}`;
  };

  /** A member whose role requires one, signed in with neither. */
  const held = async () => {
    const who = await person();
    await server.parts.core.access.addMember({
      scope: shop,
      actorUserId: ownerId,
      userId: who.userId,
      roleId: markedRoleId,
    });
    const tokens = await signIn(who.phone);
    expect(tokens.outcome).toBe('setup_required');
    return { ...who, accessToken: tokens.accessToken };
  };

  const elevenMinutesAgo = (): string =>
    new Date(Date.now() - 11 * 60_000).toISOString();

  /** The request that adds a passkey, up to its step-up. */
  const passkeyRequest = async (auth: string) => {
    const started = await http()
      .post(CORE_ME_ROUTES.passkeyRegistrationOptions)
      .set('Authorization', auth);
    expect(started.status).toBe(200);
    const ceremony = passkeyCeremony.parse(started.body);
    return {
      challengeId: ceremony.challengeId,
      response: new FakePasskeyDevice(`credential-${newKey()}`).register(
        ceremony.options,
      ),
      name: 'Ori phone',
    };
  };
  const addPasskey = async (auth: string) =>
    http()
      .post(CORE_ME_ROUTES.passkeys)
      .set('Authorization', auth)
      .set('Idempotency-Key', newKey())
      .send(await passkeyRequest(auth));

  beforeAll(async () => {
    server = await startTestServer(adminUrl as string);
    const { core } = server.parts;
    ownerId = (await person()).userId;
    await giveFakePasskey(core.passkeys, ownerId);
    const made = await core.onboarding.startBusiness({
      userId: ownerId,
      country: 'CM',
      name: 'Ori Boutique',
      legalForm: 'sarl',
      registration: { niu: 'M012345678901A', tax_regime: 'real' },
    });
    shop = {
      tenantId: made.business.tenantId,
      businessId: made.business.id,
    };
    markedRoleId = (
      await core.access.createRole({
        scope: shop,
        actorUserId: ownerId,
        name: 'Back office',
        permissions: ['invoices:view'],
        requiresStrongFactor: true,
      })
    ).id;
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
  });

  it('is refused on every other route of /me, before anything is done', async () => {
    const auth = await authFor((await held()).accessToken);
    const closed = ROUTES.filter(({ open }) => !open);
    expect(closed.length).toBeGreaterThan(10);
    for (const { method, path } of closed) {
      const answer = await http()
        [method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete'](
          path.replace(/:\w+/, ownerId),
        )
        .set('Authorization', auth)
        .set('Idempotency-Key', newKey())
        .send({});
      expect([`${method} ${path}`, answer.body]).toEqual([
        `${method} ${path}`,
        expect.objectContaining(SETUP_FIRST),
      ]);
    }
  });

  it('turns the authenticator on with no step-up, and the same session is then whole', async () => {
    const { accessToken } = await held();
    const auth = await authFor(accessToken);
    const setup = await http()
      .post(CORE_ME_ROUTES.authenticatorSetup)
      .set('Authorization', auth);
    const { secret } = preparedAuthenticator.parse(setup.body);
    const check = await http()
      .post(CORE_ME_ROUTES.authenticatorCheck)
      .set('Authorization', auth)
      .send({
        code: TOTP.generate({
          secret: Secret.fromBase32(secret),
          timestamp: Date.now(),
        }),
      });
    expect(check.status).toBe(204);
    const on = await http()
      .post(CORE_ME_ROUTES.authenticator)
      .set('Authorization', auth)
      .set('Idempotency-Key', newKey());
    expect(on.status).toBe(200);

    expect((await sessionOf(accessToken)).setupOnly).toBe(false);
    const mine = await http()
      .get(CORE_ME_ROUTES.sessions)
      .set('Authorization', await authFor(accessToken));
    expect(mine.status).toBe(200);
  });

  it('adds a first passkey with no step-up, and needs one for the second', async () => {
    const { accessToken } = await held();
    expect((await addPasskey(await authFor(accessToken))).status).toBe(201);

    const second = await addPasskey(await authFor(accessToken));
    expect(second.status).toBe(403);
    expect(second.body.code).toBe(STEP_UP_REFUSALS.REQUIRED);
  });

  it('needs a step-up once ten minutes have passed since signing in, and may take one', async () => {
    const { accessToken } = await held();
    const auth = await authFor(accessToken, elevenMinutesAgo());
    const body = await passkeyRequest(auth);
    const key = newKey();
    const send = () =>
      http()
        .post(CORE_ME_ROUTES.passkeys)
        .set('Authorization', auth)
        .set('Idempotency-Key', key);

    const refused = await send().send(body);
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe(STEP_UP_REFUSALS.REQUIRED);

    const token = await stepUpToken(server, auth, {
      action: 'core.passkeys.add',
      body,
      idempotencyKey: key,
      password: PASSWORD,
    });
    const added = await send().set(STEP_UP_TOKEN_HEADER, token).send(body);
    expect(added.status).toBe(201);
  });

  it('does not spare a person who need not have one, however recently they signed in', async () => {
    const { phone } = await person();
    const tokens = await signIn(phone);
    expect(tokens.outcome).toBe('signed_in');
    const answer = await addPasskey(await authFor(tokens.accessToken));
    expect(answer.status).toBe(403);
    expect(answer.body.code).toBe(STEP_UP_REFUSALS.REQUIRED);
  });

  it('may sign out', async () => {
    const { accessToken } = await held();
    const out = await http()
      .post(CORE_ME_ROUTES.signOut)
      .set('Authorization', await authFor(accessToken));
    expect(out.status).toBe(204);
  });
});
