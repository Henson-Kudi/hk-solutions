import {
  CORE_AUTH_ROUTES,
  CORE_ME_ROUTES,
  REFRESH_COOKIE_MISSING,
  type CorePublicRoute,
} from '@hk/contracts/core-api';
import {
  admits,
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
  type TestGateway,
} from '../testing/test-gateway';

/**
 * A web client's refresh token, kept in an httpOnly cookie the gateway sets
 * (ADR 0131), through the gateway as it is served, with a stand-in for core.
 *
 * Every id and token here is invented.
 */
const REFRESH_TOKEN = 'hkr_a-refresh-token-for-the-tests';
const NEXT_REFRESH_TOKEN = 'hkr_the-next-refresh-token';
const ACCESS_TOKEN = 'hka_an-access-token-for-the-tests';
const WEB = { 'x-hk-refresh': 'cookie', 'content-type': 'application/json' };

const CORE_ROUTES: CorePublicRoute[] = [
  { prefix: '/auth', kind: 'public' },
  { prefix: '/me', kind: 'account' },
];

/** A session's tokens as core answers them, the refresh token good for a week. */
const tokens = (refreshToken: string) => ({
  outcome: 'signed_in',
  userId: '0193a1f0-0000-7000-8000-0000000000a1',
  sessionId: '0193a1f0-0000-7000-8000-0000000000b1',
  accessToken: ACCESS_TOKEN,
  accessExpiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
  refreshToken,
  refreshExpiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
});

const cookieOf = (answer: Answer): string[] =>
  answer.headers['set-cookie'] ?? [];

describe('a web client’s refresh token (ADR 0131)', () => {
  let core: FakeCore;
  let sales: FakeService;
  let gateway: TestGateway;

  jest.setTimeout(30_000);

  beforeAll(async () => {
    await testKeys();
  });

  beforeEach(async () => {
    core = await startFakeCore();
    sales = await startFakeService();
    core.admit = admits();
    core.authenticate = knows();
    gateway = await startTestGateway(
      await testSettings(
        { core: core.url, sales: sales.url },
        { coreRoutes: CORE_ROUTES },
      ),
    );
  });

  afterEach(async () => {
    await gateway?.stop();
    await sales.stop();
    await core.stop();
  });

  const post = (path: string, headers: Record<string, string>, body = '{}') =>
    call(gateway.url, 'POST', `/v1${path}`, { headers, body });

  describe('on a sign-in, with the header', () => {
    it.each([
      // A completed sign-up signs in (ADR 0133).
      CORE_AUTH_ROUTES.verifyCode,
      CORE_AUTH_ROUTES.signInWithPassword,
      CORE_AUTH_ROUTES.signInWithCode,
      CORE_AUTH_ROUTES.signInWithPasskey,
      CORE_AUTH_ROUTES.finishSignIn,
    ])(
      '%s: moves the token into an httpOnly cookie for the auth routes only',
      async (path) => {
        core.answerForwarded = () => ({
          status: 200,
          body: tokens(REFRESH_TOKEN),
        });

        const answer = await post(path, WEB, '{"identifier":"a@example.com"}');

        expect(answer.status).toBe(200);
        const body = answer.json();
        expect(body).not.toHaveProperty('refreshToken');
        expect(body).toMatchObject({
          outcome: 'signed_in',
          accessToken: ACCESS_TOKEN,
        });
        expect(answer.body.toString('utf8')).not.toContain(REFRESH_TOKEN);
        expect(Number(answer.headers['content-length'])).toBe(
          answer.body.length,
        );
        const [cookie, ...more] = cookieOf(answer);
        expect(more).toEqual([]);
        expect(cookie).toMatch(new RegExp(`^hk_refresh=${REFRESH_TOKEN};`));
        expect(cookie).toContain('Path=/v1/auth');
        expect(cookie).toContain('HttpOnly');
        expect(cookie).toContain('Secure');
        expect(cookie).toContain('SameSite=Strict');
        const maxAge = Number(/Max-Age=(\d+)/.exec(cookie ?? '')?.[1]);
        expect(maxAge).toBeGreaterThan(7 * 86_400 - 60);
        expect(maxAge).toBeLessThanOrEqual(7 * 86_400);
        // The client's own body went on as it came.
        expect(core.forwarded[0]?.body).toBe('{"identifier":"a@example.com"}');
      },
    );

    it('leaves a second step, which has no session yet, as it came', async () => {
      const secondStep = {
        outcome: 'second_step',
        secondStep: {
          token: 'a-second-step-token',
          expiresAt: '2027-01-01T00:05:00Z',
          methods: ['authenticator'],
        },
      };
      core.answerForwarded = () => ({ status: 200, body: secondStep });

      const answer = await post(CORE_AUTH_ROUTES.signInWithPassword, WEB);

      expect(answer.json()).toEqual(secondStep);
      expect(cookieOf(answer)).toEqual([]);
    });

    it('leaves a sign-up with another code to verify, which has no session yet, as it came', async () => {
      const nextCode = {
        outcome: 'next_code',
        userId: '0193a1f0-0000-7000-8000-0000000000a1',
        complete: false,
        codeSent: {
          kind: 'email',
          destination: 'a•••@example.com',
          channel: 'email',
          expiresAt: '2027-01-01T00:10:00Z',
        },
      };
      core.answerForwarded = () => ({ status: 200, body: nextCode });

      const answer = await post(CORE_AUTH_ROUTES.verifyCode, WEB);

      expect(answer.json()).toEqual(nextCode);
      expect(cookieOf(answer)).toEqual([]);
    });

    it('passes a refusal on as it came, with no cookie', async () => {
      core.answerForwarded = refuses(401, 'IDENTITY_INVALID_CREDENTIALS');

      const answer = await post(CORE_AUTH_ROUTES.signInWithPassword, WEB);

      expect(answer.status).toBe(401);
      expect(answer.json()).toMatchObject({
        code: 'IDENTITY_INVALID_CREDENTIALS',
      });
      expect(cookieOf(answer)).toEqual([]);
    });
  });

  it('without the header, leaves the token in the body for desktop and mobile', async () => {
    core.answerForwarded = () => ({ status: 200, body: tokens(REFRESH_TOKEN) });

    const answer = await post(CORE_AUTH_ROUTES.signInWithPassword, {
      'content-type': 'application/json',
    });

    expect(answer.json()).toMatchObject({ refreshToken: REFRESH_TOKEN });
    expect(cookieOf(answer)).toEqual([]);
  });

  describe('on a refresh, with the header', () => {
    it('sends core the cookie’s token as the body, and sets the next one', async () => {
      core.answerForwarded = () => ({
        status: 200,
        body: tokens(NEXT_REFRESH_TOKEN),
      });

      const answer = await post(
        CORE_AUTH_ROUTES.refresh,
        { ...WEB, cookie: `theme=dark; hk_refresh=${REFRESH_TOKEN}` },
        '{"refreshToken":"what-a-script-wrote"}',
      );

      expect(answer.status).toBe(200);
      expect(JSON.parse(core.forwarded[0]?.body ?? '')).toEqual({
        refreshToken: REFRESH_TOKEN,
      });
      // No cookie reaches core.
      expect(core.forwarded[0]?.headers.cookie).toBeUndefined();
      expect(answer.json()).not.toHaveProperty('refreshToken');
      expect(cookieOf(answer)[0]).toMatch(
        new RegExp(`^hk_refresh=${NEXT_REFRESH_TOKEN};`),
      );
    });

    it('is a 401 from the gateway when there is no cookie, and core is not asked', async () => {
      const answer = await post(CORE_AUTH_ROUTES.refresh, WEB);

      expect(answer.status).toBe(401);
      expect(answer.json()).toMatchObject({ code: REFRESH_COOKIE_MISSING });
      expect(core.forwarded).toEqual([]);
    });

    it('clears the cookie when core refuses the token', async () => {
      core.answerForwarded = refuses(401, 'IDENTITY_REFRESH_TOKEN_INVALID');

      const answer = await post(CORE_AUTH_ROUTES.refresh, {
        ...WEB,
        cookie: `hk_refresh=${REFRESH_TOKEN}`,
      });

      expect(answer.status).toBe(401);
      expect(answer.json()).toMatchObject({
        code: 'IDENTITY_REFRESH_TOKEN_INVALID',
      });
      expect(cookieOf(answer)).toEqual([
        expect.stringMatching(/^hk_refresh=; Max-Age=0;/),
      ]);
    });
  });

  it('clears the cookie on sign-out, once core has ended the session', async () => {
    core.answerForwarded = () => ({ status: 204, body: '' });

    const answer = await post(CORE_ME_ROUTES.signOut, {
      ...WEB,
      authorization: `Bearer ${ACCESS_TOKEN}`,
    });

    expect(answer.status).toBe(204);
    expect(cookieOf(answer)).toEqual([
      expect.stringMatching(/^hk_refresh=; Max-Age=0;.*Path=\/v1\/auth/),
    ]);
  });

  it('touches no other route, even with the header', async () => {
    core.answerForwarded = () => ({ status: 200, body: tokens(REFRESH_TOKEN) });

    const answer = await post(CORE_AUTH_ROUTES.signUp, WEB);

    expect(answer.json()).toMatchObject({ refreshToken: REFRESH_TOKEN });
    expect(cookieOf(answer)).toEqual([]);
  });

  it('cuts off an answer too large to be a token answer', async () => {
    core.answerForwarded = () => ({
      status: 200,
      body: { padding: 'x'.repeat(70 * 1024) },
    });

    const answer = await post(CORE_AUTH_ROUTES.signInWithPassword, WEB);

    expect(answer.status).toBe(502);
    expect(cookieOf(answer)).toEqual([]);
  });
});
