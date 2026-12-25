import {
  ADMIN_GATEWAY_FORWARD_SCOPE,
  ADMIN_GATEWAY_SCOPES,
  CORE_STAFF_ROUTES,
  GATEWAY_FORWARD_SCOPE,
  staffInviteSent,
  staffSessionTokens,
} from '@hk/contracts/core-api';
import { STAFF_ERRORS } from '@hk/core/staff/domain';
import { postgresTestUrl } from '@hk/platform/testing';
import { Secret, TOTP } from 'otpauth';
import request from 'supertest';
import { startTestServer, type TestServer } from '../testing/test-server';

/**
 * The routes of HK's staff (ADR 0122), over HTTP, as the admin gateway
 * calls them, with core's real staff service on a real PostgreSQL. Needs
 * HK_TEST_DATABASE_URL. Every name, email and password is invented.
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
const OTHER_PASSWORD = 'Meadow-copper-58'; // gitleaks:allow (made up for the tests)
const ADA = 'ada@example.test';
const LINK = 'https://admin.example.com/join#';

/** The authenticator's code now. */
const codeOf = (secret: string) =>
  new TOTP({ secret: Secret.fromBase32(secret) }).generate();

const at = (route: string, params: Record<string, string>) =>
  Object.entries(params).reduce(
    (path, [name, value]) => path.replace(`:${name}`, value),
    route,
  );

describeWithPostgres('the routes of HK staff', () => {
  let server: TestServer;
  let adminId: string;
  let adminAccess: string;
  let adminBackupCodes: string[];

  const http = () => request(server.app.getHttpServer());

  /** As the admin gateway sends a staff-public request. */
  const publicToken = () =>
    server.adminGateway.serviceToken({
      audience: 'core',
      scopes: [ADMIN_GATEWAY_FORWARD_SCOPE],
    });
  const post = async (route: string, body: object, token?: string) =>
    http()
      .post(route)
      .set('Authorization', `Bearer ${token ?? (await publicToken())}`)
      .send(body);

  /**
   * As the admin gateway sends a staff request: it asks core whose session
   * the access token is, then signs a staff token with what core said.
   */
  const staffTokenFor = async (accessToken: string) => {
    const staff = await server.parts.core.staff.authenticate({ accessToken });
    return server.adminGateway.staffToken({
      audience: 'core',
      staffId: staff.staffId,
      sessionId: staff.sessionId,
      permissions: [...staff.permissions],
    });
  };
  const asStaff = async (
    accessToken: string,
    method: 'get' | 'post' | 'patch' | 'delete',
    route: string,
    body?: object,
  ) => {
    const sent = http()
      [method](route)
      .set('Authorization', `Bearer ${await staffTokenFor(accessToken)}`);
    return body ? sent.send(body) : sent;
  };

  /** The token of the last invitation emailed to `to`. */
  const emailedToken = (to: string): string => {
    const message = [...server.email.sent]
      .reverse()
      .find((sent) => sent.to === to);
    const line = message?.text
      .split('\n')
      .find((text) => text.startsWith(LINK));
    if (!line) throw new Error('No invitation emailed.');
    return line.slice(LINK.length);
  };

  /** Joins through the routes, then signs in with a backup code. */
  const joinAndSignIn = async (token: string, email: string) => {
    const opened = await post(CORE_STAFF_ROUTES.openInvite, { token });
    expect(opened.status).toBe(200);
    const joined = await post(CORE_STAFF_ROUTES.acceptInvite, {
      token,
      password: PASSWORD,
      code: codeOf(opened.body.secret),
    });
    expect(joined.status).toBe(201);
    const started = await post(CORE_STAFF_ROUTES.signIn, {
      email,
      password: PASSWORD,
    });
    expect(started.status).toBe(200);
    // A backup code: a second code from the app in the same thirty seconds
    // would be refused as a code used twice.
    const finished = await post(CORE_STAFF_ROUTES.finishSignIn, {
      signInToken: started.body.signInToken,
      code: joined.body.backupCodes[0],
    });
    expect(finished.status).toBe(200);
    return {
      staffId: joined.body.staffId as string,
      backupCodes: joined.body.backupCodes as string[],
      tokens: staffSessionTokens.parse(finished.body),
    };
  };

  const roleNamed = async (name: string) => {
    const listed = await asStaff(adminAccess, 'get', CORE_STAFF_ROUTES.roles);
    const role = (listed.body.roles as { id: string; name: string }[]).find(
      (found) => found.name === name,
    );
    if (!role) throw new Error(`No role ${name}.`);
    return role.id;
  };

  /** Someone invited with `roleId`, joined and signed in. */
  const invited = async (email: string, roleId: string) => {
    const sent = await asStaff(adminAccess, 'post', CORE_STAFF_ROUTES.invites, {
      email,
      name: 'Staff Example',
      roleId,
    });
    expect(sent.status).toBe(201);
    return joinAndSignIn(emailedToken(email), email);
  };

  beforeAll(async () => {
    server = await startTestServer(adminUrl as string);
    // The first administrator's link, as start-platform.js prints it.
    const { token } = await server.parts.core.staff.startPlatform({
      email: ADA,
      name: 'Ada Example',
    });
    const admin = await joinAndSignIn(token, ADA);
    adminId = admin.staffId;
    adminAccess = admin.tokens.accessToken;
    adminBackupCodes = admin.backupCodes;
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
  });

  describe('signing in and joining', () => {
    it('shows an invitation, makes the account and signs in (beforeAll), then refreshes and signs out', async () => {
      const started = await post(CORE_STAFF_ROUTES.signIn, {
        email: ADA,
        password: PASSWORD,
      });
      const finished = await post(CORE_STAFF_ROUTES.finishSignIn, {
        signInToken: started.body.signInToken,
        code: adminBackupCodes[1],
      });
      const first = staffSessionTokens.parse(finished.body);
      expect(Object.keys(finished.body).sort()).toEqual(
        Object.keys(first).sort(),
      );

      const refreshed = await post(CORE_STAFF_ROUTES.refresh, {
        refreshToken: first.refreshToken,
      });
      expect(refreshed.status).toBe(200);
      expect(refreshed.body.sessionId).toBe(first.sessionId);
      // A lost reply, sent again at once, is answered again (ADR 0017); a
      // later reuse ends the session, which the use case's tests cover.
      const retried = await post(CORE_STAFF_ROUTES.refresh, {
        refreshToken: first.refreshToken,
      });
      expect(retried.status).toBe(200);
      const next = staffSessionTokens.parse(retried.body);
      expect(next.sessionId).toBe(first.sessionId);

      const out = await post(CORE_STAFF_ROUTES.signOut, {
        accessToken: next.accessToken,
      });
      expect(out.status).toBe(204);
      const after = await post(CORE_STAFF_ROUTES.refresh, {
        refreshToken: next.refreshToken,
      });
      expect(after.status).toBe(401);
      expect(after.body).toMatchObject({ code: STAFF_ERRORS.TOKEN_INVALID });
      // Signing out again is refused, and changes nothing.
      expect(
        (
          await post(CORE_STAFF_ROUTES.signOut, {
            accessToken: next.accessToken,
          })
        ).status,
      ).toBe(401);
    });

    it('says the same 401 for a wrong password and an email that is not staff', async () => {
      for (const body of [
        { email: ADA, password: OTHER_PASSWORD },
        { email: 'nobody@example.test', password: PASSWORD },
      ]) {
        const answer = await post(CORE_STAFF_ROUTES.signIn, body);
        expect(answer.status).toBe(401);
        expect(answer.body).toMatchObject({
          code: STAFF_ERRORS.CREDENTIALS_INVALID,
        });
      }
    });

    it('refuses a wrong code with a code of its own', async () => {
      const started = await post(CORE_STAFF_ROUTES.signIn, {
        email: ADA,
        password: PASSWORD,
      });
      const wrong = await post(CORE_STAFF_ROUTES.finishSignIn, {
        signInToken: started.body.signInToken,
        code: '000000',
      });
      expect(wrong.status).toBe(422);
      expect(wrong.body).toMatchObject({ code: STAFF_ERRORS.CODE_INVALID });
    });

    it('lets only the admin gateway, with its forward scope, reach these routes', async () => {
      const body = { email: ADA, password: OTHER_PASSWORD };
      // The merchant gateway, even with its own forward scope.
      expect(
        (
          await post(
            CORE_STAFF_ROUTES.signIn,
            body,
            await server.gateway.serviceToken({
              audience: 'core',
              scopes: [GATEWAY_FORWARD_SCOPE],
            }),
          )
        ).status,
      ).toBe(403);
      // The admin gateway with only its question about sessions.
      expect(
        (
          await post(
            CORE_STAFF_ROUTES.signIn,
            body,
            await server.adminGateway.serviceToken({
              audience: 'core',
              scopes: [ADMIN_GATEWAY_SCOPES.authenticateStaff],
            }),
          )
        ).status,
      ).toBe(403);
      // A staff token.
      expect(
        (
          await post(
            CORE_STAFF_ROUTES.signIn,
            body,
            await staffTokenFor(adminAccess),
          )
        ).status,
      ).toBe(403);
      // Nobody.
      expect(
        (await http().post(CORE_STAFF_ROUTES.signIn).send(body)).status,
      ).toBe(401);
    });
  });

  describe('staff, invitations and roles', () => {
    it('lists the roles and the staff to a staff member who may see them', async () => {
      const roles = await asStaff(adminAccess, 'get', CORE_STAFF_ROUTES.roles);
      expect(roles.status).toBe(200);
      expect(roles.body.roles).toContainEqual(
        expect.objectContaining({
          key: 'hk_admin',
          permissions: expect.arrayContaining([
            'platform:staff.manage',
            'platform:tax.manage',
          ]),
        }),
      );
      const members = await asStaff(
        adminAccess,
        'get',
        CORE_STAFF_ROUTES.members,
      );
      expect(members.status).toBe(200);
      expect(members.body.staff).toContainEqual(
        expect.objectContaining({ id: adminId, email: ADA, status: 'active' }),
      );
    });

    it('opens these routes only to a staff token', async () => {
      const route = CORE_STAFF_ROUTES.roles;
      for (const token of [
        await publicToken(),
        await server.gateway.serviceToken({
          audience: 'core',
          scopes: [GATEWAY_FORWARD_SCOPE],
        }),
        await server.gateway.personToken({
          audience: 'core',
          userId: adminId,
          sessionId: adminId,
          signedInAt: new Date().toISOString(),
          setupOnly: false,
        }),
      ]) {
        expect(
          (await http().get(route).set('Authorization', `Bearer ${token}`))
            .status,
        ).toBe(403);
      }
      expect((await http().get(route)).status).toBe(401);
    });

    it('emails an invitation to the person invited, and never answers with its link', async () => {
      const roleId = await roleNamed('HK administrator');
      const sent = await asStaff(
        adminAccess,
        'post',
        CORE_STAFF_ROUTES.invites,
        {
          email: 'Bea@Example.test',
          name: 'Bea Example',
          roleId,
          locale: 'fr',
        },
      );
      expect(sent.status).toBe(201);
      expect(staffInviteSent.parse(sent.body)).toMatchObject({
        delivery: 'sent',
      });
      expect(Object.keys(sent.body).sort()).toEqual([
        'delivery',
        'expiresAt',
        'inviteId',
      ]);
      const token = emailedToken('bea@example.test');
      expect(JSON.stringify(sent.body)).not.toContain(token);
      expect(server.email.last()).toMatchObject({
        subject: "Vous êtes invité à rejoindre l'équipe HK",
      });

      const listed = await asStaff(
        adminAccess,
        'get',
        CORE_STAFF_ROUTES.invites,
      );
      expect(listed.body.invites).toContainEqual(
        expect.objectContaining({ id: sent.body.inviteId }),
      );
      // A repeat is refused before any email goes.
      const before = server.email.sent.length;
      const again = await asStaff(
        adminAccess,
        'post',
        CORE_STAFF_ROUTES.invites,
        { email: 'bea@example.test', name: 'Bea Example', roleId },
      );
      expect(again.status).toBe(409);
      expect(again.body).toMatchObject({ code: STAFF_ERRORS.EMAIL_TAKEN });
      expect(server.email.sent.length).toBe(before);

      const revoked = await asStaff(
        adminAccess,
        'delete',
        at(CORE_STAFF_ROUTES.invite, { inviteId: sent.body.inviteId }),
      );
      expect(revoked.status).toBe(204);
      const opened = await post(CORE_STAFF_ROUTES.openInvite, { token });
      expect(opened.status).toBe(401);
    });

    it('answers 503 and withdraws an invitation whose email could not go', async () => {
      const roleId = await roleNamed('HK administrator');
      server.email.failNext('rejected');
      const sent = await asStaff(
        adminAccess,
        'post',
        CORE_STAFF_ROUTES.invites,
        {
          email: 'cy@example.test',
          name: 'Cy Example',
          roleId,
        },
      );
      expect(sent.status).toBe(503);
      expect(sent.body).toMatchObject({ code: STAFF_ERRORS.INVITE_NOT_SENT });
      const listed = await asStaff(
        adminAccess,
        'get',
        CORE_STAFF_ROUTES.invites,
      );
      expect(
        (listed.body.invites as { email: string }[]).map((open) => open.email),
      ).not.toContain('cy@example.test');
    });

    it('makes a role, and nobody gives more than they hold', async () => {
      const made = await asStaff(adminAccess, 'post', CORE_STAFF_ROUTES.roles, {
        name: 'Staff desk',
        permissions: ['platform:staff.view', 'platform:staff.manage'],
      });
      expect(made.status).toBe(201);
      const desk = await invited('dee@example.test', made.body.id);

      // Dee may see and manage staff, but holds nothing else.
      const beyond = await asStaff(
        desk.tokens.accessToken,
        'post',
        CORE_STAFF_ROUTES.roles,
        { name: 'Tax desk', permissions: ['platform:tax.manage'] },
      );
      expect(beyond.status).toBe(403);
      expect(beyond.body).toMatchObject({
        code: STAFF_ERRORS.BEYOND_OWN_ACCESS,
      });

      const renamed = await asStaff(
        adminAccess,
        'patch',
        at(CORE_STAFF_ROUTES.role, { roleId: made.body.id }),
        { name: 'People desk' },
      );
      expect(renamed.status).toBe(200);
      expect(renamed.body).toMatchObject({ name: 'People desk' });
      // Held by Dee: not deleted.
      const held = await asStaff(
        adminAccess,
        'delete',
        at(CORE_STAFF_ROUTES.role, { roleId: made.body.id }),
      );
      expect(held.status).toBe(409);
      expect(held.body).toMatchObject({ code: STAFF_ERRORS.ROLE_IN_USE });
    });

    it('refuses staff without the permission a route needs', async () => {
      const made = await asStaff(adminAccess, 'post', CORE_STAFF_ROUTES.roles, {
        name: 'Viewers',
        permissions: ['platform:tenants.view'],
      });
      const viewer = await invited('eli@example.test', made.body.id);
      const answer = await asStaff(
        viewer.tokens.accessToken,
        'get',
        CORE_STAFF_ROUTES.members,
      );
      expect(answer.status).toBe(403);
    });

    it('suspends a staff member, whose session stops at once, and lets them in again', async () => {
      const roleId = await roleNamed('HK administrator');
      const fay = await invited('fay@example.test', roleId);
      const changes = at(CORE_STAFF_ROUTES.memberChanges, {
        staffId: fay.staffId,
      });
      const suspended = await asStaff(adminAccess, 'post', changes, {
        change: 'suspend',
      });
      expect(suspended.status).toBe(200);
      expect(suspended.body).toMatchObject({ status: 'suspended' });
      await expect(
        server.parts.core.staff.authenticate({
          accessToken: fay.tokens.accessToken,
        }),
      ).rejects.toMatchObject({ code: STAFF_ERRORS.TOKEN_INVALID });

      // A repeat is refused, and changes nothing.
      const again = await asStaff(adminAccess, 'post', changes, {
        change: 'suspend',
      });
      expect(again.status).toBe(409);
      expect(again.body).toMatchObject({ code: STAFF_ERRORS.CHANGE_REFUSED });

      const back = await asStaff(adminAccess, 'post', changes, {
        change: 'reinstate',
      });
      expect(back.body).toMatchObject({ status: 'active' });
      // Nobody suspends themselves.
      const self = await asStaff(
        adminAccess,
        'post',
        at(CORE_STAFF_ROUTES.memberChanges, { staffId: adminId }),
        { change: 'suspend' },
      );
      expect(self.status).toBe(409);
    });
  });

  describe('locking', () => {
    it('locks a staff member out after five wrong passwords, with Retry-After', async () => {
      const roleId = await roleNamed('HK administrator');
      await invited('gus@example.test', roleId);
      for (let tries = 0; tries < 5; tries += 1) {
        await post(CORE_STAFF_ROUTES.signIn, {
          email: 'gus@example.test',
          password: OTHER_PASSWORD,
        });
      }
      const locked = await post(CORE_STAFF_ROUTES.signIn, {
        email: 'gus@example.test',
        password: PASSWORD,
      });
      expect(locked.status).toBe(429);
      expect(locked.body).toMatchObject({ code: STAFF_ERRORS.LOCKED });
      expect(Number(locked.headers['retry-after'])).toBeGreaterThan(0);
    });
  });

  it('never writes a token, a code or a password to the log', () => {
    const written = JSON.stringify(server.memory.entries);
    expect(written).not.toContain(adminAccess);
    expect(written).not.toContain(PASSWORD);
    for (const code of adminBackupCodes) {
      expect(written).not.toContain(code);
    }
  });
});
