import { createTransport, json, recordingFetch } from '@hk/client/data-client';
import { AuthProblem, AuthUnreachable, endsSession } from './auth-errors';
import { httpAuthPort } from './http-auth-port';
import { SessionStore } from './session-store';

// Every value is made up.
const USER = '01940000-0000-7000-8000-000000000001';
const SESSION = '01940000-0000-7000-8000-000000000002';
const PASSWORD = 'Harbour73-green'; // gitleaks:allow (made up for the tests)

const tokens = (access: string) => ({
  userId: USER,
  sessionId: SESSION,
  accessToken: access,
  accessExpiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
  refreshExpiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
});

const portOver = (fetch: typeof globalThis.fetch) =>
  httpAuthPort(createTransport({ baseUrl: '', fetch }));

describe('the web’s sign-in over HTTP', () => {
  it('asks for the cookie on every call, and sends no access token to sign in', async () => {
    const { fetch, asked } = recordingFetch(
      json(200, { ...tokens('access-1'), outcome: 'signed_in' }),
    );
    const answer = await portOver(fetch).signInWithPassword({
      identifier: '+237671234567',
      password: PASSWORD,
    });
    expect(answer).toMatchObject({
      outcome: 'signed_in',
      accessToken: 'access-1',
    });
    expect(asked[0]?.url).toBe('/v1/auth/sign-in/password');
    expect(asked[0]?.init.headers).toMatchObject({ 'x-hk-refresh': 'cookie' });
    expect(asked[0]?.init.headers).not.toHaveProperty('authorization');
    expect(asked[0]?.init.headers).not.toHaveProperty('Idempotency-Key');
  });

  it('refreshes with an empty body: the gateway reads the cookie', async () => {
    const { fetch, asked } = recordingFetch(json(200, tokens('access-2')));
    await expect(portOver(fetch).refresh()).resolves.toMatchObject({
      accessToken: 'access-2',
    });
    expect(asked[0]?.url).toBe('/v1/auth/refresh');
    expect(asked[0]?.init.body).toBe('{}');
  });

  it('signs out with the access token, and takes the empty answer', async () => {
    const { fetch, asked } = recordingFetch(
      new Response(null, { status: 204 }),
    );
    await portOver(fetch).signOut('access-1');
    expect(asked[0]?.url).toBe('/v1/me/sign-out');
    expect(asked[0]?.init.headers).toMatchObject({
      authorization: 'Bearer access-1',
      'x-hk-refresh': 'cookie',
    });
    // Finished even if the page goes meanwhile (ADR 0138).
    expect(asked[0]?.init.keepalive).toBe(true);
  });

  it('refuses in the errors the screens and the session know', async () => {
    const missing = recordingFetch(
      json(401, { status: 401, code: 'GATEWAY_REFRESH_COOKIE_MISSING' }),
    );
    const refused = await portOver(missing.fetch)
      .refresh()
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(AuthProblem);
    expect(endsSession(refused)).toBe(true);

    const down = recordingFetch(new TypeError('Failed to fetch'));
    await expect(portOver(down.fetch).refresh()).rejects.toBeInstanceOf(
      AuthUnreachable,
    );
  });

  it('carries the session store: sign in, then the token is there', async () => {
    const { fetch } = recordingFetch(
      // The store first asks whether the cookie holds a session: it does not.
      json(401, { status: 401, code: 'GATEWAY_REFRESH_COOKIE_MISSING' }),
      json(200, { ...tokens('access-1'), outcome: 'signed_in' }),
    );
    const store = new SessionStore({ port: portOver(fetch), askMs: 1 });
    await store.start();
    expect(store.getState()).toMatchObject({ status: 'signed_out' });

    await store.signInWithPassword({
      identifier: '+237671234567',
      password: PASSWORD,
    });
    expect(store.getState()).toMatchObject({ status: 'signed_in' });
    await expect(store.accessToken()).resolves.toBe('access-1');
    store.dispose();
  });
});
