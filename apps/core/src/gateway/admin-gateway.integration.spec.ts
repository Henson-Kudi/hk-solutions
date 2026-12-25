import {
  ADMIN_GATEWAY_SCOPES,
  CORE_ADMIN_GATEWAY_ROUTES,
  GATEWAY_SCOPES,
  STAFF_SESSION_REFUSALS,
  authenticatedStaff,
} from '@hk/contracts/core-api';
import { STAFF_ERRORS } from '@hk/core/staff/domain';
import { postgresTestUrl } from '@hk/platform/testing';
import { Secret, TOTP } from 'otpauth';
import request from 'supertest';
import { startTestServer, type TestServer } from '../testing/test-server';

/**
 * The question the admin gateway asks core (ADR 0121): whose staff session
 * is this? Over HTTP, with core's real staff service on a real PostgreSQL.
 * Needs HK_TEST_DATABASE_URL. Every name, email and password is invented.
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

const PASSWORD = 'Harbour-lights-73'; // gitleaks:allow (made up for the tests)
const EMAIL = 'ada@example.test';

describeWithPostgres('what the admin gateway asks core', () => {
  let server: TestServer;
  /** The first administrator, signed in: their session's access token. */
  let accessToken: string;
  let staffId: string;

  const http = () => request(server.app.getHttpServer());
  const route = CORE_ADMIN_GATEWAY_ROUTES.authenticateStaff;

  const ask = async (body: object, token: string) =>
    http().post(route).set('Authorization', `Bearer ${token}`).send(body);

  const asAdminGateway = (
    scopes: string[] = Object.values(ADMIN_GATEWAY_SCOPES),
  ) => server.adminGateway.serviceToken({ audience: 'core', scopes });

  beforeAll(async () => {
    server = await startTestServer(adminUrl as string);
    const { staff } = server.parts.core;
    // The first administrator joins and signs in, as start-platform.js and
    // the admin website will have them do.
    const { token } = await staff.startPlatform({
      email: EMAIL,
      name: 'Ada Example',
    });
    const opened = await staff.openInvite({ token });
    const joined = await staff.acceptInvite({
      token,
      password: PASSWORD,
      code: new TOTP({ secret: Secret.fromBase32(opened.secret) }).generate(),
    });
    staffId = joined.staffId;
    const { signInToken } = await staff.signIn({
      email: EMAIL,
      password: PASSWORD,
    });
    // A backup code: a second code from the app in the same thirty seconds
    // would be refused as a code used twice.
    const tokens = await staff.completeSignIn({
      signInToken,
      code: joined.backupCodes[0],
    });
    accessToken = tokens.accessToken;
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
  });

  it('says whose session it is and what they may do, in the contract’s form', async () => {
    const answer = await ask({ accessToken }, await asAdminGateway());
    expect(answer.status).toBe(200);
    const read = authenticatedStaff.parse(answer.body);
    expect(read).toEqual({
      staffId,
      sessionId: expect.any(String),
      permissions: expect.arrayContaining(['platform:staff.manage']),
    });
    // Nothing more than the contract says: no email, no name, no token.
    expect(Object.keys(answer.body).sort()).toEqual([
      'permissions',
      'sessionId',
      'staffId',
    ]);
  });

  it('answers 401 STAFF_TOKEN_INVALID, as the contract lists it, to a token that is no live session', async () => {
    for (const token of ['not-a-session', `${accessToken}x`]) {
      const answer = await ask({ accessToken: token }, await asAdminGateway());
      expect(answer.status).toBe(STAFF_SESSION_REFUSALS.STAFF_TOKEN_INVALID);
      expect(answer.body).toMatchObject({ code: STAFF_ERRORS.TOKEN_INVALID });
    }
  });

  it('answers 400 to a request that is not of the contract’s form', async () => {
    for (const body of [{}, { accessToken: '' }, { accessToken, extra: 1 }]) {
      expect((await ask(body, await asAdminGateway())).status).toBe(400);
    }
  });

  it('is asked by the admin gateway only, with this scope', async () => {
    // The merchant gateway, even with every scope it has.
    expect(
      (
        await ask(
          { accessToken },
          await server.gateway.serviceToken({
            audience: 'core',
            scopes: Object.values(GATEWAY_SCOPES),
          }),
        )
      ).status,
    ).toBe(403);
    // The admin gateway without the scope.
    expect((await ask({ accessToken }, await asAdminGateway([]))).status).toBe(
      403,
    );
    // Another service.
    expect(
      (
        await ask(
          { accessToken },
          await server.sales.serviceToken({ audience: 'core', scopes: [] }),
        )
      ).status,
    ).toBe(403);
    // A member of staff themselves, with a staff token.
    expect(
      (
        await ask(
          { accessToken },
          await server.adminGateway.staffToken({
            audience: 'core',
            staffId,
            sessionId: staffId,
            permissions: ['platform:staff.manage'],
          }),
        )
      ).status,
    ).toBe(403);
    // Nobody.
    expect((await http().post(route).send({ accessToken })).status).toBe(401);
  });

  it('lets the admin gateway reach nothing of the merchant gateway’s', async () => {
    const asked = await ask(
      { accessToken },
      await server.adminGateway.serviceToken({
        audience: 'core',
        scopes: [GATEWAY_SCOPES.authenticateSession],
      }),
    );
    // A scope core does not list for it: the token itself is refused.
    expect(asked.status).toBe(401);
  });

  it('never writes the access token to the log', () => {
    expect(JSON.stringify(server.memory.entries)).not.toContain(accessToken);
  });
});
