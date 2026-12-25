import {
  ADMIN_GATEWAY_FORWARD_SCOPE,
  ADMIN_GATEWAY_SCOPES,
  CORE_SERVICE,
} from '@hk/contracts/core-api';
import {
  createServiceScopeRegistry,
  createTokenVerifier,
  type Principal,
} from '@hk/platform/internal-auth';
import type { AdminGatewaySettings } from '../app/admin-gateway-parts';
import {
  SIGNED_IN_STAFF,
  freePort,
  knowsStaff,
  refuses,
  startFakeCore,
  type FakeCore,
} from '../testing/fake-core';
import {
  call,
  startTestAdminGateway,
  testKeys,
  testSettings,
  type Answer,
  type CallOptions,
  type TestAdminGateway,
} from '../testing/test-admin-gateway';

/**
 * A request of HK's staff, through the admin gateway as it is served, to a
 * stand-in for core (ADR 0121). Every id and token here is invented.
 */
const ACCESS_TOKEN = 'hks_a-staff-access-token-for-the-tests';

describe('a request of HK’s staff', () => {
  let core: FakeCore;
  let gateway: TestAdminGateway;

  const start = async (
    overrides: Partial<AdminGatewaySettings> = {},
  ): Promise<void> => {
    gateway = await startTestAdminGateway(
      await testSettings(core.url, overrides),
    );
  };

  /** A request as the staff console sends it, signed in. */
  const asStaff = (
    method: string,
    path: string,
    options: CallOptions = {},
  ): Promise<Answer> =>
    call(gateway.url, method, path, {
      ...options,
      headers: {
        authorization: `Bearer ${ACCESS_TOKEN}`,
        ...options.headers,
      },
    });

  const bearerOf = (headers: { authorization?: string }): string => {
    expect(headers.authorization).toMatch(/^Bearer /);
    return (headers.authorization ?? '').slice('Bearer '.length);
  };

  /** What core makes of a token, trusting the admin gateway's public key. */
  const verifiedByCore = async (token: string): Promise<Principal> =>
    createTokenVerifier({
      audience: CORE_SERVICE,
      trustedIssuers: { 'admin-gateway': [(await testKeys()).publicJwk] },
      scopes: createServiceScopeRegistry({
        'admin-gateway': [
          ...Object.values(ADMIN_GATEWAY_SCOPES),
          ADMIN_GATEWAY_FORWARD_SCOPE,
        ],
      }),
    }).verify(token);

  const logged = (): string => JSON.stringify(gateway.memory.entries);

  jest.setTimeout(30_000);

  beforeAll(async () => {
    await testKeys();
  });

  beforeEach(async () => {
    core = await startFakeCore();
    core.authenticate = knowsStaff();
  });

  afterEach(async () => {
    await gateway?.stop();
    await core.stop();
  });

  describe('to a route that needs a staff session', () => {
    it('asks core whose session it is, as the admin gateway, and nothing more', async () => {
      await start();

      await asStaff('GET', '/v1/staff/roles');

      expect(core.sessions).toHaveLength(1);
      expect(core.sessions[0]?.body).toEqual({ accessToken: ACCESS_TOKEN });
      const asked = await verifiedByCore(
        bearerOf(core.sessions[0]?.headers ?? {}),
      );
      expect(asked).toMatchObject({
        kind: 'service',
        service: 'admin-gateway',
        scopes: [ADMIN_GATEWAY_SCOPES.authenticateStaff],
      });
    });

    it('goes to core without the version, with a staff token in place of the client’s, its body, and the answer back', async () => {
      await start();
      core.answer = () => ({ status: 201, body: { id: 'role-1' } });

      const answer = await asStaff('POST', '/v1/staff/roles?draft=1', {
        headers: { 'content-type': 'application/json' },
        body: '{"name":"Support"}',
      });

      expect(answer.status).toBe(201);
      expect(answer.json()).toEqual({ id: 'role-1' });
      expect(core.forwarded).toHaveLength(1);
      const forwarded = core.forwarded[0];
      expect(forwarded).toMatchObject({
        method: 'POST',
        url: '/staff/roles?draft=1',
      });
      expect(forwarded?.body.toString()).toBe('{"name":"Support"}');
      const token = bearerOf(forwarded?.headers ?? {});
      expect(token).not.toBe(ACCESS_TOKEN);
      expect(await verifiedByCore(token)).toEqual({
        kind: 'staff',
        issuer: 'admin-gateway',
        staffId: SIGNED_IN_STAFF.staffId,
        sessionId: SIGNED_IN_STAFF.sessionId,
        permissions: SIGNED_IN_STAFF.permissions,
        tokenId: expect.any(String),
      });
    });

    it('gives core neither a business nor a branch a client names, nor its cookies', async () => {
      await start();

      await asStaff('GET', '/v1/staff/roles', {
        headers: {
          'x-business-id': '0193a1f0-0000-7000-8000-00000000b001',
          'x-branch-id': '0193a1f0-0000-7000-8000-00000000c001',
          cookie: 'session=a-cookie',
        },
      });

      const headers = core.forwarded[0]?.headers ?? {};
      expect(headers['x-business-id']).toBeUndefined();
      expect(headers['x-branch-id']).toBeUndefined();
      expect(headers['cookie']).toBeUndefined();
    });

    it('answers 401 without a token, and asks core nothing', async () => {
      await start();

      const answer = await call(gateway.url, 'GET', '/v1/staff/roles');

      expect(answer.status).toBe(401);
      expect(core.sessions).toEqual([]);
      expect(core.forwarded).toEqual([]);
    });

    it('passes on core’s refusal of the token, as core gave it, and forwards nothing', async () => {
      await start();
      core.authenticate = refuses(401, 'STAFF_TOKEN_INVALID');

      const answer = await asStaff('GET', '/v1/staff/roles');

      expect(answer.status).toBe(401);
      expect(answer.json()).toMatchObject({ code: 'STAFF_TOKEN_INVALID' });
      expect(core.forwarded).toEqual([]);
    });

    it.each([
      [
        'a 401 of its own, of the admin gateway’s token',
        refuses(401, 'INTERNAL_TOKEN_INVALID'),
      ],
      [
        'a listed code with another status',
        refuses(403, 'STAFF_TOKEN_INVALID'),
      ],
      ['a 500', refuses(500, 'INTERNAL')],
      [
        'an answer it cannot read',
        () => ({ status: 200, body: { staffId: 'not-a-uuid' } }),
      ],
    ])(
      'answers 503, and signs nobody out, when core gives %s',
      async (_what, answer) => {
        await start();
        core.authenticate = answer;

        const refused = await asStaff('GET', '/v1/staff/roles');

        expect(refused.status).toBe(503);
        expect(refused.json()).toMatchObject({
          code: 'ADMIN_GATEWAY_CORE_UNAVAILABLE',
        });
        expect(core.forwarded).toEqual([]);
      },
    );

    it('answers 503 when core cannot be reached', async () => {
      const port = await freePort();
      gateway = await startTestAdminGateway(
        await testSettings(`http://127.0.0.1:${port}`),
      );

      const answer = await asStaff('GET', '/v1/staff/roles');

      expect(answer.status).toBe(503);
    });

    it('logs neither the access token nor the token it minted', async () => {
      await start();

      await asStaff('GET', '/v1/staff/roles');

      const minted = bearerOf(core.forwarded[0]?.headers ?? {});
      expect(logged()).not.toContain(ACCESS_TOKEN);
      expect(logged()).not.toContain(minted);
    });
  });

  describe('to signing in or joining', () => {
    it.each(['/v1/staff/auth/sign-in', '/v1/staff/join/accept'])(
      'goes to core with the admin gateway’s own token for %s, and asks core about no session',
      async (path) => {
        await start();

        const answer = await asStaff('POST', path, {
          headers: { 'content-type': 'application/json' },
          body: '{"email":"staff@example.test"}',
        });

        expect(answer.status).toBe(200);
        expect(core.sessions).toEqual([]);
        const forwarded = core.forwarded[0];
        expect(forwarded?.url).toBe(path.slice('/v1'.length));
        expect(forwarded?.body.toString()).toBe(
          '{"email":"staff@example.test"}',
        );
        const token = bearerOf(forwarded?.headers ?? {});
        expect(token).not.toBe(ACCESS_TOKEN);
        expect(await verifiedByCore(token)).toMatchObject({
          kind: 'service',
          service: 'admin-gateway',
          scopes: [ADMIN_GATEWAY_FORWARD_SCOPE],
        });
      },
    );
  });

  describe('to anything else', () => {
    it.each([
      '/v1/sales/invoices',
      '/v1/auth/sign-in',
      '/v1/me',
      '/v1/staffs',
      '/v1/staff/../auth/sign-in',
      '/v1/staff/%2e%2e/auth',
      '/v1',
    ])('answers 404 to %s, and sends nothing on', async (path) => {
      await start();

      const answer = await asStaff('GET', path);

      expect(answer.status).toBe(404);
      expect(core.sessions).toEqual([]);
      expect(core.forwarded).toEqual([]);
    });
  });

  describe('from where', () => {
    const OFFICE = ['203.0.113.0/24'];

    it('answers 404 to an address outside the networks, before anything else', async () => {
      await start({ allowedNetworks: OFFICE, trustedProxyHops: 1 });

      for (const path of ['/v1/staff/roles', '/v1/staff/auth/sign-in']) {
        const answer = await asStaff('GET', path, {
          headers: { 'x-forwarded-for': '198.51.100.7' },
        });
        expect(answer.status).toBe(404);
      }
      expect(core.sessions).toEqual([]);
      expect(core.forwarded).toEqual([]);
    });

    it('lets an address in the networks through', async () => {
      await start({ allowedNetworks: OFFICE, trustedProxyHops: 1 });

      const answer = await asStaff('GET', '/v1/staff/roles', {
        headers: { 'x-forwarded-for': '203.0.113.9' },
      });

      expect(answer.status).toBe(200);
      expect(core.forwarded).toHaveLength(1);
    });

    it('does not take an address a client writes when no proxy of ours is in front', async () => {
      // Reached directly: the address is the connection's, 127.0.0.1 here.
      await start({ allowedNetworks: OFFICE, trustedProxyHops: 0 });

      const answer = await asStaff('GET', '/v1/staff/roles', {
        headers: { 'x-forwarded-for': '203.0.113.9' },
      });

      expect(answer.status).toBe(404);
    });

    it('answers health and metrics from anywhere: they are not for the outside', async () => {
      await start({ allowedNetworks: OFFICE, trustedProxyHops: 1 });

      const live = await call(gateway.url, 'GET', '/health/live', {
        headers: { 'x-forwarded-for': '198.51.100.7' },
      });

      expect(live.status).toBe(200);
    });
  });

  describe('how often', () => {
    it('counts signing in from one address against its stricter limit', async () => {
      await start({ publicAddressPerMinute: 2 });

      const statuses: number[] = [];
      for (let at = 0; at < 3; at += 1) {
        statuses.push((await asStaff('POST', '/v1/staff/auth/sign-in')).status);
      }
      // A staff route is not counted against it.
      statuses.push((await asStaff('GET', '/v1/staff/roles')).status);

      expect(statuses).toEqual([200, 200, 429, 200]);
    });

    it('counts one member of staff, after core has said who', async () => {
      await start({ staffPerMinute: 1 });

      const first = await asStaff('GET', '/v1/staff/roles');
      const second = await asStaff('GET', '/v1/staff/roles');

      expect([first.status, second.status]).toEqual([200, 429]);
      expect(second.headers['retry-after']).toBeDefined();
      expect(core.forwarded).toHaveLength(1);
    });

    it('counts every request from one address, whatever it asks for', async () => {
      await start({ addressPerMinute: 2 });

      const statuses: number[] = [];
      for (const path of [
        '/v1/nothing',
        '/v1/staff/roles',
        '/v1/staff/roles',
      ]) {
        statuses.push((await asStaff('GET', path)).status);
      }

      expect(statuses).toEqual([404, 200, 429]);
    });
  });
});
