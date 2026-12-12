import {
  ADMISSION_REFUSALS,
  CORE_GATEWAY_ROUTES,
  GATEWAY_FORWARD_SCOPE,
  GATEWAY_SCOPES,
  type CorePublicRoute,
} from '@hk/contracts/core-api';
import {
  createServiceScopeRegistry,
  createTokenVerifier,
  type Principal,
} from '@hk/platform/internal-auth';
import {
  ADMITTED,
  SIGNED_IN,
  admits,
  freePort,
  knows,
  refuses,
  startFakeCore,
  type FakeCore,
} from '../testing/fake-core';
import { startFakeService, type FakeService } from '../testing/fake-service';
import {
  call,
  startTestGateway,
  testKeys,
  testSettings,
  type Answer,
  type CallOptions,
  type TestGateway,
} from '../testing/test-gateway';
import type { GatewaySettings } from '../app/gateway-parts';
import { NOT_PASSED_ON } from './forwarder';

/**
 * A request from the outside, through the gateway as it is served, to a
 * stand-in for a service, with a stand-in for core (ADR 0070). It needs no
 * database.
 *
 * Every id and token here is invented.
 */
const ACCESS_TOKEN = 'hka_an-access-token-for-the-tests';
const BUSINESS = ADMITTED.businessId;
const BRANCH = '0193a1f0-0000-7000-8000-00000000c001';

/** Bytes of every value, that are not text. */
const bytes = (length: number, step: number): Buffer =>
  Buffer.from(Array.from({ length }, (_, at) => (at * step) % 256));

describe('a request from the outside', () => {
  let core: FakeCore;
  let sales: FakeService;
  let gateway: TestGateway;

  const start = async (
    overrides: Partial<GatewaySettings> = {},
    serviceUrls: Record<string, string> = {},
  ): Promise<void> => {
    gateway = await startTestGateway(
      await testSettings(
        { core: core.url, sales: sales.url, ...serviceUrls },
        overrides,
      ),
    );
  };

  /** A request as a signed-in app sends it. */
  const asClient = (
    method: string,
    path: string,
    options: CallOptions = {},
  ): Promise<Answer> =>
    call(gateway.url, method, path, {
      ...options,
      headers: {
        authorization: `Bearer ${ACCESS_TOKEN}`,
        'x-business-id': BUSINESS,
        ...options.headers,
      },
    });

  /** The token a request carried, without its "Bearer ". */
  const bearerOf = (headers: { authorization?: string }): string => {
    expect(headers.authorization).toMatch(/^Bearer /);
    return (headers.authorization ?? '').slice('Bearer '.length);
  };

  /** What a service called `audience` makes of a token, with the gateway's public key. */
  const verifiedBy = async (
    audience: string,
    token: string,
  ): Promise<Principal> =>
    createTokenVerifier({
      audience,
      trustedIssuers: { gateway: [(await testKeys()).publicJwk] },
      scopes: createServiceScopeRegistry({
        gateway: [...Object.values(GATEWAY_SCOPES), GATEWAY_FORWARD_SCOPE],
      }),
    }).verify(token);

  const logged = (): string => JSON.stringify(gateway.memory.entries);

  // Each test starts three servers. On a busy machine that alone can take
  // seconds, and the first test also pays for making the key.
  jest.setTimeout(30_000);

  beforeAll(async () => {
    await testKeys();
  });

  beforeEach(async () => {
    core = await startFakeCore();
    sales = await startFakeService();
    core.admit = admits();
  });

  afterEach(async () => {
    await gateway?.stop();
    await sales.stop();
    await core.stop();
  });

  describe('that core lets through', () => {
    it('goes to the service its address belongs to, without the version, and the answer comes back as given', async () => {
      await start();
      sales.answer = () => ({
        status: 201,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          location: '/sales/invoices/9',
          'x-made-by': 'sales',
        },
        body: '{"id":9}',
      });

      const answer = await asClient(
        'POST',
        '/v1/sales/invoices?draft=1&tag=a%20b',
        {
          headers: { 'content-type': 'application/json' },
          body: '{"total":"1500.00"}',
        },
      );

      expect(answer.status).toBe(201);
      expect(answer.body.toString()).toBe('{"id":9}');
      expect(answer.headers).toMatchObject({
        'content-type': 'application/json; charset=utf-8',
        location: '/sales/invoices/9',
        'x-made-by': 'sales',
      });
      expect(sales.requests).toHaveLength(1);
      expect(sales.requests[0]).toMatchObject({
        method: 'POST',
        url: '/sales/invoices?draft=1&tag=a%20b',
      });
      expect(sales.requests[0]?.body.toString()).toBe('{"total":"1500.00"}');
      expect(sales.requests[0]?.headers['content-type']).toBe(
        'application/json',
      );
    });

    it('goes to the prefix itself too, with its query', async () => {
      await start();

      await asClient('GET', '/v1/sales?page=2');

      expect(sales.requests[0]?.url).toBe('/sales?page=2');
    });

    it.each([
      ['GET', 'read'],
      ['HEAD', 'read'],
      ['OPTIONS', 'read'],
      ['POST', 'write'],
      ['PUT', 'write'],
      ['PATCH', 'write'],
      ['DELETE', 'write'],
    ])(
      'asks core about exactly this request first: %s is a %s',
      async (method, mode) => {
        await start();

        const answer = await asClient(method, '/v1/sales/invoices/4');

        expect(answer.status).toBe(200);
        expect(core.asked).toEqual([CORE_GATEWAY_ROUTES.admit]);
        expect(core.admissions[0]?.body).toEqual({
          accessToken: ACCESS_TOKEN,
          businessId: BUSINESS,
          branchId: null,
          product: 'sales',
          mode,
        });
        expect(sales.requests[0]?.method).toBe(method);
      },
    );

    it('asks about the branch the request names, in small letters as an id is kept', async () => {
      await start();

      await asClient('GET', '/v1/sales/invoices', {
        headers: {
          'x-business-id': BUSINESS.toUpperCase(),
          'x-branch-id': BRANCH.toUpperCase(),
        },
      });

      expect(core.admissions[0]?.body).toMatchObject({
        businessId: BUSINESS,
        branchId: BRANCH,
      });
    });

    it('asks as the gateway, with the scope of that question and no other, in a token core accepts', async () => {
      await start();

      await asClient('GET', '/v1/sales/invoices');

      const token = bearerOf(core.admissions[0]?.headers ?? {});
      expect(await verifiedBy('core', token)).toMatchObject({
        kind: 'service',
        service: 'gateway',
        scopes: [GATEWAY_SCOPES.admit],
      });
      // Addressed to core, and to nobody else.
      await expect(verifiedBy('sales', token)).rejects.toThrow();
    });

    it('gives the service a token of the gateway’s own, saying what core answered, good for a minute', async () => {
      core.admit = admits({
        branchId: BRANCH,
        permissions: ['invoices:read'],
      });
      await start();

      await asClient('GET', '/v1/sales/invoices', {
        headers: { 'x-branch-id': BRANCH },
      });

      const token = bearerOf(sales.requests[0]?.headers ?? {});
      expect(await verifiedBy('sales', token)).toMatchObject({
        kind: 'user',
        issuer: 'gateway',
        userId: ADMITTED.userId,
        tenantId: ADMITTED.tenantId,
        businessId: ADMITTED.businessId,
        branchId: BRANCH,
        permissions: ['invoices:read'],
      });
      // For the service it was sent to, and no other.
      await expect(verifiedBy('payroll', token)).rejects.toThrow();
      const claims = JSON.parse(
        Buffer.from(token.split('.')[1] ?? '', 'base64url').toString(),
      ) as { iat: number; exp: number };
      expect(claims.exp - claims.iat).toBe(60);
    });

    it('names no branch in the token when the request names none', async () => {
      await start();

      await asClient('GET', '/v1/sales/invoices');

      const principal = await verifiedBy(
        'sales',
        bearerOf(sales.requests[0]?.headers ?? {}),
      );
      expect(principal).not.toHaveProperty('branchId');
    });

    it('does not pass on the session token, nor what the client says of where it is or where it comes from', async () => {
      await start();

      await asClient('POST', '/v1/sales/invoices', {
        headers: {
          'x-branch-id': BRANCH,
          cookie: 'session=abc',
          forwarded: 'for=203.0.113.9',
          'x-forwarded-for': '203.0.113.9',
          'x-forwarded-host': 'evil.example',
          'x-forwarded-port': '443',
          'x-forwarded-proto': 'https',
          'x-real-ip': '203.0.113.9',
          expect: '100-continue',
        },
        body: '{}',
      });

      const received = sales.requests[0]?.headers ?? {};
      // Written out here, and not read from the code: a header taken off
      // the code's list must fail this test.
      const held = [
        'x-business-id',
        'x-branch-id',
        'cookie',
        'forwarded',
        'x-forwarded-for',
        'x-forwarded-host',
        'x-forwarded-port',
        'x-forwarded-proto',
        'x-real-ip',
        'expect',
      ];
      for (const header of held) {
        // X-Forwarded-For is set again, to the address the gateway found
        // for itself: here, the one the test connected from.
        expect([header, received[header]]).toEqual([
          header,
          header === 'x-forwarded-for' ? '127.0.0.1' : undefined,
        ]);
      }
      expect([...NOT_PASSED_ON].sort()).toEqual([...held].sort());
      expect(JSON.stringify(received)).not.toContain(ACCESS_TOKEN);
      expect(JSON.stringify(received)).not.toContain('203.0.113.9');
      // And the token in its place is the gateway's.
      await expect(
        verifiedBy('sales', bearerOf(received)),
      ).resolves.toMatchObject({ kind: 'user' });
    });

    it('tells the service its own name as the host, not the public one', async () => {
      await start();

      await asClient('GET', '/v1/sales/invoices', {
        headers: { host: 'api.hk.example' },
      });

      expect(sales.requests[0]?.headers.host).toBe(new URL(sales.url).host);
    });

    it('passes on the rest of what the client sent', async () => {
      await start();

      await asClient('POST', '/v1/sales/invoices', {
        headers: {
          'content-type': 'application/json',
          'idempotency-key': 'sale-0001',
          'accept-language': 'fr-CM',
          'x-app-version': '1.4.0',
        },
        body: '{}',
      });

      expect(sales.requests[0]?.headers).toMatchObject({
        'content-type': 'application/json',
        'idempotency-key': 'sale-0001',
        'accept-language': 'fr-CM',
        'x-app-version': '1.4.0',
      });
    });

    it('gives core, the service and the client one id for the request', async () => {
      await start();

      const answer = await asClient('GET', '/v1/sales/invoices');

      const id = answer.headers['x-request-id'];
      expect(id).toEqual(expect.any(String));
      expect(core.admissions[0]?.headers['x-request-id']).toBe(id);
      expect(sales.requests[0]?.headers['x-request-id']).toBe(id);
    });

    it('sends a body on as it came, whatever it is, and a long answer back', async () => {
      await start();
      const sent = bytes(300_000, 31);
      const back = bytes(500_000, 17);
      sales.answer = () => ({
        status: 200,
        headers: { 'content-type': 'application/octet-stream' },
        body: back,
      });

      const answer = await asClient('PUT', '/v1/sales/files/7', {
        headers: { 'content-type': 'application/octet-stream' },
        body: sent,
      });

      expect(sales.requests[0]?.body.equals(sent)).toBe(true);
      expect(answer.body.equals(back)).toBe(true);
    });

    it('sends on a body that comes piece by piece, without its length', async () => {
      await start();

      await asClient('POST', '/v1/sales/imports', {
        headers: { 'content-type': 'text/csv' },
        body: [Buffer.from('a,b\n'), Buffer.from('1,2\n'), Buffer.from('3,4')],
      });

      expect(sales.requests[0]?.body.toString()).toBe('a,b\n1,2\n3,4');
    });

    it('passes back what the service refuses or gets wrong, as the service said it', async () => {
      await start();
      for (const status of [400, 401, 404, 409, 422, 500, 503]) {
        sales.answer = () => ({
          status,
          headers: { 'content-type': 'application/problem+json' },
          body: JSON.stringify({ code: 'SALES_SAID_SO', status }),
        });

        const answer = await asClient('GET', '/v1/sales/invoices');

        expect(answer.status).toBe(status);
        expect(answer.json()).toEqual({ code: 'SALES_SAID_SO', status });
      }
    });

    it('never writes the session token or the token it minted to the log', async () => {
      await start();

      await asClient('POST', '/v1/sales/invoices', { body: '{}' });

      expect(gateway.memory.entries.length).toBeGreaterThan(0);
      expect(logged()).not.toContain(ACCESS_TOKEN);
      expect(logged()).not.toContain(
        bearerOf(sales.requests[0]?.headers ?? {}),
      );
      expect(logged()).not.toContain(
        bearerOf(core.admissions[0]?.headers ?? {}),
      );
    });
  });

  describe('to a route of core that needs no session (ADR 0079)', () => {
    /** Made up for the tests: core's routes of each kind. */
    const CORE_ROUTES: CorePublicRoute[] = [
      { prefix: '/auth', kind: 'public' },
      { prefix: '/me', kind: 'account' },
    ];

    it('goes to core with the gateway’s own token, and core is asked nothing first', async () => {
      await start({ coreRoutes: CORE_ROUTES });

      const answer = await call(gateway.url, 'POST', '/v1/auth/sign-in', {
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });

      expect(answer.status).toBe(200);
      expect(answer.json()).toEqual({ from: 'core' });
      expect(core.admissions).toEqual([]);
      expect(core.sessions).toEqual([]);
      expect(core.forwarded.map(({ method, url }) => [method, url])).toEqual([
        ['POST', '/auth/sign-in'],
      ]);
      const token = bearerOf(core.forwarded[0]?.headers ?? {});
      expect(await verifiedBy('core', token)).toMatchObject({
        kind: 'service',
        service: 'gateway',
        scopes: [GATEWAY_FORWARD_SCOPE],
      });
      // Addressed to core, and to nobody else.
      await expect(verifiedBy('sales', token)).rejects.toThrow();
    });

    it('does not pass on a session token, a business or a branch the client sent', async () => {
      await start({ coreRoutes: CORE_ROUTES });

      const answer = await asClient('POST', '/v1/auth/sign-in', {
        headers: { 'x-branch-id': BRANCH },
        body: '{}',
      });

      expect(answer.status).toBe(200);
      const received = core.forwarded[0]?.headers ?? {};
      expect(received['x-business-id']).toBeUndefined();
      expect(received['x-branch-id']).toBeUndefined();
      expect(JSON.stringify(received)).not.toContain(ACCESS_TOKEN);
      expect(core.admissions).toEqual([]);
    });

    it('counts the address against the stricter limit, and only on such a route', async () => {
      await start({ coreRoutes: CORE_ROUTES, publicAddressPerMinute: 2 });
      const signIn = () => call(gateway.url, 'POST', '/v1/auth/sign-in');

      expect((await signIn()).status).toBe(200);
      expect((await signIn()).status).toBe(200);
      const refused = await signIn();
      expect(refused.status).toBe(429);
      expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
      expect(core.forwarded).toHaveLength(2);
      // The same address may still use a route that needs a business.
      expect((await asClient('GET', '/v1/sales/invoices')).status).toBe(200);
    });
  });

  describe('to a route of core that needs a session and no business (ADR 0079)', () => {
    const CORE_ROUTES: CorePublicRoute[] = [
      { prefix: '/auth', kind: 'public' },
      { prefix: '/me', kind: 'account' },
    ];
    /** A request as a signed-in app sends it, in no business. */
    const asPerson = (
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

    beforeEach(() => {
      core.authenticate = knows();
    });

    it('asks core whose session it is, and gives core a person token: the session, and no business', async () => {
      await start({ coreRoutes: CORE_ROUTES });

      const answer = await asPerson('GET', '/v1/me/sessions?page=2');

      expect(answer.status).toBe(200);
      expect(core.admissions).toEqual([]);
      expect(core.sessions.map(({ body }) => body)).toEqual([
        { accessToken: ACCESS_TOKEN },
      ]);
      expect(
        await verifiedBy('core', bearerOf(core.sessions[0]?.headers ?? {})),
      ).toMatchObject({
        kind: 'service',
        scopes: [GATEWAY_SCOPES.authenticateSession],
      });
      expect(core.forwarded.map(({ url }) => url)).toEqual([
        '/me/sessions?page=2',
      ]);
      const token = bearerOf(core.forwarded[0]?.headers ?? {});
      expect(await verifiedBy('core', token)).toEqual({
        kind: 'person',
        userId: SIGNED_IN.userId,
        sessionId: SIGNED_IN.sessionId,
        signedInAt: SIGNED_IN.signedInAt,
        setupOnly: false,
        issuer: 'gateway',
        tokenId: expect.any(String),
      });
      expect(JSON.stringify(core.forwarded[0]?.headers)).not.toContain(
        ACCESS_TOKEN,
      );
    });

    it('says in the token that the session is setup-only, for core to refuse by (ADR 0095)', async () => {
      core.authenticate = knows({ setupOnly: true });
      await start({ coreRoutes: CORE_ROUTES });

      expect((await asPerson('GET', '/v1/me')).status).toBe(200);

      expect(
        await verifiedBy('core', bearerOf(core.forwarded[0]?.headers ?? {})),
      ).toMatchObject({ kind: 'person', setupOnly: true });
    });

    it('takes the sign-in time as core writes any instant, and gives it in UTC', async () => {
      core.authenticate = knows({ signedInAt: '2030-01-01T01:00:00+01:00' });
      await start({ coreRoutes: CORE_ROUTES });

      expect((await asPerson('GET', '/v1/me')).status).toBe(200);

      expect(
        await verifiedBy('core', bearerOf(core.forwarded[0]?.headers ?? {})),
      ).toMatchObject({ signedInAt: '2030-01-01T00:00:00.000Z' });
    });

    it('drops the business and branch the client names, and does not read them', async () => {
      await start({ coreRoutes: CORE_ROUTES });

      const answer = await asPerson('GET', '/v1/me', {
        headers: { 'x-business-id': 'not-an-id', 'x-branch-id': BRANCH },
      });

      expect(answer.status).toBe(200);
      const received = core.forwarded[0]?.headers ?? {};
      expect(received['x-business-id']).toBeUndefined();
      expect(received['x-branch-id']).toBeUndefined();
    });

    it('is a 401 without a token, and core is not asked', async () => {
      await start({ coreRoutes: CORE_ROUTES });

      const answer = await call(gateway.url, 'GET', '/v1/me');

      expect(answer.status).toBe(401);
      expect(core.sessions).toEqual([]);
      expect(core.forwarded).toEqual([]);
    });

    it('passes on core’s 401 for a session that is over, and core’s route is not asked', async () => {
      core.authenticate = refuses(401, 'IDENTITY_SESSION_INVALID');
      await start({ coreRoutes: CORE_ROUTES });

      const answer = await asPerson('GET', '/v1/me');

      expect(answer.status).toBe(401);
      expect(answer.json()).toMatchObject({ code: 'IDENTITY_SESSION_INVALID' });
      expect(core.forwarded).toEqual([]);
    });

    it.each([
      // A refusal of an admission is not an answer to this question.
      [
        'a refusal that is not about the session',
        refuses(403, 'IDENTITY_ACCESS_DENIED'),
      ],
      // Core does not believe the gateway's own token: not the person's fault.
      ['a 401 that is not about the session', refuses(401, 'UNAUTHENTICATED')],
      ['an error', refuses(500, 'INTERNAL')],
      [
        'an answer the contract does not describe',
        () => ({ status: 200, body: { userId: 'someone' } }),
      ],
      ['a sign-in time that is not one', knows({ signedInAt: 'yesterday' })],
    ])(
      'is a 503 for %s, and core’s route is not asked',
      async (_label, answer) => {
        core.authenticate = answer;
        await start({ coreRoutes: CORE_ROUTES });

        const refused = await asPerson('GET', '/v1/me');

        expect(refused.status).toBe(503);
        expect(refused.json()).toMatchObject({
          code: 'GATEWAY_CORE_UNAVAILABLE',
        });
        expect(core.forwarded).toEqual([]);
      },
    );

    it('counts the person, as on a route that needs a business', async () => {
      await start({ coreRoutes: CORE_ROUTES, personPerMinute: 1 });

      expect((await asPerson('GET', '/v1/me')).status).toBe(200);
      expect((await asPerson('GET', '/v1/me')).status).toBe(429);
    });
  });

  describe('to an address nobody owns', () => {
    it.each([
      ['a prefix no service has', '/v1/nothing/here'],
      ['another version', '/v2/sales/invoices'],
      ['no version', '/sales/invoices'],
      ['the version alone', '/v1'],
      ['a prefix that only starts like one', '/v1/salesforce/x'],
      ["core's own routes for the gateway", '/v1/internal/admissions'],
      ['a segment that climbs', '/v1/sales/../payroll/runs'],
      ['a segment that climbs, encoded', '/v1/sales/%2e%2e/payroll/runs'],
      ['an empty segment', '/v1/sales//invoices'],
      ['an encoded slash', '/v1/sales/a%2Fb'],
      ['a backslash', '/v1/sales/a\\b'],
    ])('is a 404, and nobody is asked: %s', async (_case, path) => {
      await start();

      const answer = await asClient('GET', path);

      expect(answer.status).toBe(404);
      expect(answer.headers['content-type']).toContain(
        'application/problem+json',
      );
      expect(answer.json()).toMatchObject({ code: 'NOT_FOUND' });
      expect(core.asked).toEqual([]);
      expect(sales.requests).toEqual([]);
    });

    it('is a 404 before it is anything else: also without a token', async () => {
      await start();

      const answer = await call(gateway.url, 'GET', '/v1/nothing/here');

      expect(answer.status).toBe(404);
    });
  });

  describe('that does not say who is asking', () => {
    it.each([
      ['no Authorization', {}],
      ['another scheme', { authorization: 'Basic dXNlcjpwYXNz' }],
      ['the scheme alone', { authorization: 'Bearer' }],
      ['an empty token', { authorization: 'Bearer ' }],
      ['a token with a space in it', { authorization: 'Bearer one two' }],
      [
        'a token longer than any session token',
        { authorization: `Bearer ${'a'.repeat(513)}` },
      ],
    ])('is a 401, and core is not asked: %s', async (_case, headers) => {
      await start();

      const answer = await call(gateway.url, 'GET', '/v1/sales/invoices', {
        headers: { 'x-business-id': BUSINESS, ...headers },
      });

      expect(answer.status).toBe(401);
      expect(answer.json()).toMatchObject({ code: 'UNAUTHENTICATED' });
      expect(core.asked).toEqual([]);
      expect(sales.requests).toEqual([]);
    });

    it('takes the scheme in any case, as HTTP says', async () => {
      await start();

      const answer = await asClient('GET', '/v1/sales/invoices', {
        headers: { authorization: `bearer ${ACCESS_TOKEN}` },
      });

      expect(answer.status).toBe(200);
      expect(core.admissions[0]?.body).toMatchObject({
        accessToken: ACCESS_TOKEN,
      });
    });

    it('is a 401 before it is a 400: who is asking comes first', async () => {
      await start();

      const answer = await call(gateway.url, 'GET', '/v1/sales/invoices');

      expect(answer.status).toBe(401);
    });
  });

  describe('that does not say where it is', () => {
    it('is a 400 without a business, and core is not asked', async () => {
      await start();

      const answer = await call(gateway.url, 'GET', '/v1/sales/invoices', {
        headers: { authorization: `Bearer ${ACCESS_TOKEN}` },
      });

      expect(answer.status).toBe(400);
      expect(answer.json()).toMatchObject({
        code: 'GATEWAY_BUSINESS_REQUIRED',
      });
      expect(core.asked).toEqual([]);
    });

    it.each([
      ['x-business-id', 'not-an-id'],
      ['x-business-id', `${BUSINESS}, ${BUSINESS}`],
      ['x-business-id', ''],
      ['x-branch-id', 'not-an-id'],
      ['x-branch-id', `${BRANCH}0`],
      ['x-branch-id', ''],
    ])(
      'is a 400 when %s is not an id (%j), naming the header and not what was in it',
      async (header, value) => {
        await start();

        const answer = await asClient('GET', '/v1/sales/invoices', {
          headers: { [header]: value },
        });

        expect(answer.status).toBe(400);
        expect(answer.json()).toMatchObject({
          code: 'GATEWAY_HEADER_INVALID',
          details: { header },
        });
        if (value !== '') {
          expect(answer.body.toString()).not.toContain(value);
        }
        expect(core.asked).toEqual([]);
        expect(sales.requests).toEqual([]);
      },
    );
  });

  describe('that core refuses', () => {
    it.each(Object.entries(ADMISSION_REFUSALS))(
      'is answered as core answered, and the service is not asked: %s, %i',
      async (code, status) => {
        core.admit = refuses(status, code, { details: { product: 'sales' } });
        await start();

        const answer = await asClient('POST', '/v1/sales/invoices', {
          body: '{}',
        });

        expect(answer.status).toBe(status);
        expect(answer.headers['content-type']).toContain(
          'application/problem+json',
        );
        expect(answer.json()).toMatchObject({
          code,
          status,
          detail: `Refused as ${code}.`,
          details: { product: 'sales' },
        });
        expect(sales.requests).toEqual([]);
      },
    );
  });

  describe('that core cannot be asked about', () => {
    it.each([
      // Core does not believe the gateway's own token. Passed on, this would
      // tell every person their session is over.
      ['a 401 that is not about the session', refuses(401, 'UNAUTHENTICATED')],
      ['a 403 that is not about the person', refuses(403, 'PERMISSION_DENIED')],
      ['a 404 that is not about the branch', refuses(404, 'NOT_FOUND')],
      ['a 400', refuses(400, 'REQUEST_INVALID')],
      ['a 500', refuses(500, 'INTERNAL')],
      [
        'a listed refusal with another status',
        refuses(403, 'IDENTITY_SESSION_INVALID'),
      ],
      ['a refusal without a code', () => ({ status: 403, body: 'no' })],
      ['a 200 that is not an answer', () => ({ status: 200, body: {} })],
      [
        'a 200 with a part missing',
        () => ({ status: 200, body: { ...ADMITTED, tenantId: undefined } }),
      ],
      [
        'a 200 with an id that is not one',
        admits({ userId: 'someone' as never }),
      ],
    ])(
      'is a 503 that says nothing of why, and nobody is let through: %s',
      async (_case, admit) => {
        core.admit = admit;
        await start();

        const answer = await asClient('GET', '/v1/sales/invoices');

        expect(answer.status).toBe(503);
        expect(answer.json()).toMatchObject({
          code: 'GATEWAY_CORE_UNAVAILABLE',
          // These words and no others: nothing of what core said, or of
          // how it was asked.
          detail: 'The request could not be checked just now. Try again.',
        });
        expect(answer.json()).not.toHaveProperty('details');
        expect(answer.body.toString()).not.toMatch(
          /UNAUTHENTICATED|PERMISSION_DENIED|REQUEST_INVALID|SESSION|admissions/,
        );
        expect(sales.requests).toEqual([]);
        // It is the operator's to know.
        expect(gateway.memory.entries).toEqual(
          expect.arrayContaining([expect.objectContaining({ level: 'error' })]),
        );
        expect(logged()).not.toContain(ACCESS_TOKEN);
      },
    );

    it('is a 503 when core cannot be reached', async () => {
      const nowhere = `http://127.0.0.1:${await freePort()}`;
      gateway = await startTestGateway(
        await testSettings({ core: nowhere, sales: sales.url }),
      );

      const answer = await asClient('GET', '/v1/sales/invoices');

      expect(answer.status).toBe(503);
      expect(answer.json()).toMatchObject({ code: 'GATEWAY_CORE_UNAVAILABLE' });
      expect(sales.requests).toEqual([]);
    });

    it('is a 503 when core does not answer in time, and core is asked once', async () => {
      core.admit = () =>
        new Promise((resolve) => {
          setTimeout(() => resolve(admits()()), 5_000).unref();
        });
      await start({ admissionTimeoutMs: 200 });
      const before = Date.now();

      const answer = await asClient('POST', '/v1/sales/invoices', {
        body: '{}',
      });

      expect(answer.status).toBe(503);
      expect(Date.now() - before).toBeLessThan(2_000);
      expect(core.admissions).toHaveLength(1);
      expect(sales.requests).toEqual([]);
    });
  });

  describe('for a service that is not there', () => {
    it('is a 503 for a product nothing is deployed for, once core has let it through', async () => {
      await start();

      const answer = await asClient('GET', '/v1/payroll/runs');

      expect(answer.status).toBe(503);
      expect(answer.json()).toMatchObject({
        code: 'GATEWAY_SERVICE_NOT_DEPLOYED',
      });
      expect(core.admissions[0]?.body).toMatchObject({ product: 'payroll' });
    });

    it('is first what core says: a business without the product hears 402', async () => {
      core.admit = refuses(402, 'PRODUCT_NOT_ENABLED');
      await start();

      const answer = await asClient('GET', '/v1/payroll/runs');

      expect(answer.status).toBe(402);
    });

    it('is a 502 when the service cannot be reached', async () => {
      await start({}, { payroll: `http://127.0.0.1:${await freePort()}` });

      const answer = await asClient('GET', '/v1/payroll/runs');

      expect(answer.status).toBe(502);
      expect(answer.headers['content-type']).toContain(
        'application/problem+json',
      );
      expect(answer.json()).toMatchObject({
        code: 'GATEWAY_UPSTREAM_UNREACHABLE',
      });
      // Where the service is stays inside.
      expect(answer.body.toString()).not.toContain('127.0.0.1');
    });

    it('is a 502 when the service drops the connection without a word', async () => {
      sales.answer = () => 'breaks';
      await start();

      const answer = await asClient('POST', '/v1/sales/invoices', {
        body: '{}',
      });

      expect(answer.status).toBe(502);
      expect(answer.json()).toMatchObject({
        code: 'GATEWAY_UPSTREAM_UNREACHABLE',
      });
    });

    it('is a 504 when the service stays silent, and the service is asked once', async () => {
      sales.answer = () => 'silent';
      await start({ upstreamTimeoutMs: 200 });
      const before = Date.now();

      const answer = await asClient('POST', '/v1/sales/invoices', {
        body: '{}',
      });

      expect(answer.status).toBe(504);
      expect(answer.json()).toMatchObject({ code: 'GATEWAY_UPSTREAM_TIMEOUT' });
      expect(Date.now() - before).toBeLessThan(2_000);
      // A write is never sent twice by the gateway: a repeat is the client's.
      expect(sales.requests).toHaveLength(1);
    });

    it('cuts an answer that breaks off midway, and does not finish it as if it were whole', async () => {
      sales.answer = () => 'breaks-midway';
      await start();

      await expect(asClient('GET', '/v1/sales/exports/3')).rejects.toThrow();
    });

    it('cuts an answer that stops midway and stays silent, and does not leave the client waiting', async () => {
      sales.answer = () => 'stalls-midway';
      await start({ upstreamTimeoutMs: 200 });
      const before = Date.now();

      await expect(asClient('GET', '/v1/sales/exports/3')).rejects.toThrow();
      expect(Date.now() - before).toBeLessThan(2_000);
    });

    it('serves the next request all the same', async () => {
      sales.answer = () => 'breaks';
      await start();
      await asClient('GET', '/v1/sales/invoices');

      sales.answer = () => ({ status: 204 });

      expect((await asClient('GET', '/v1/sales/invoices')).status).toBe(204);
    });
  });
});
