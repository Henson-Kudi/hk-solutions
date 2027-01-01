import { FAKE_CODE, FakeAuth, type FakeAccount } from './fake-auth';
import { SessionStore, type SessionStoreOptions } from './session-store';
import { createSyncBus } from './session-sync';

// Every value is made up.
const PASSWORD = 'Harbour73-green'; // gitleaks:allow (made up for the tests)
const ADA: FakeAccount = {
  name: 'Ada Example',
  identifier: '+237600000001',
  password: PASSWORD,
};
const BEA: FakeAccount = {
  name: 'Bea Example',
  identifier: 'bea@example.com',
  password: PASSWORD,
  authenticatorCode: '135790',
};
const CAL: FakeAccount = {
  name: 'Cal Example',
  identifier: '+971500000003',
  password: PASSWORD,
  setupRequired: true,
};

const MINUTE = 60_000;

function fakeBrowser() {
  return new FakeAuth({ accounts: [ADA, BEA, CAL] });
}

function storeOver(port: FakeAuth, options: Partial<SessionStoreOptions> = {}) {
  return new SessionStore({ port, ...options });
}

/** Lets the new tab's question to the others time out, and answers land. */
const settle = (ms = 200) => vi.advanceTimersByTimeAsync(ms);

const signInAda = (store: SessionStore) =>
  store.signInWithPassword({ identifier: ADA.identifier, password: PASSWORD });

const refreshes = (port: FakeAuth) =>
  port.calls.filter((call) => call === 'refresh').length;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2027-01-04T09:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('starting', () => {
  it('finds no session without a cookie, and does not ask again', async () => {
    const port = fakeBrowser();
    const store = storeOver(port);
    expect(store.getState()).toEqual({ status: 'starting', retrying: false });

    await Promise.all([store.start(), settle()]);
    await settle(10 * MINUTE);

    expect(store.getState()).toEqual({
      status: 'signed_out',
      reason: 'no_session',
    });
    expect(port.calls).toEqual(['refresh']);
  });

  it('finds the session the cookie holds, as on a page load', async () => {
    const port = fakeBrowser();
    const before = storeOver(port);
    await signInAda(before);
    before.dispose();

    const store = storeOver(port);
    await Promise.all([store.start(), settle()]);

    expect(store.getState()).toMatchObject({ status: 'signed_in' });
    const token = await store.accessToken();
    expect(token).not.toBeNull();
    expect(port.isLive(token as string)).toBe(true);
  });

  it.each([
    [400, 'REQUEST_INVALID'],
    [404, 'GATEWAY_ROUTE_NOT_FOUND'],
  ])(
    'finds no session when the refresh is refused with a %i, which asking again would not change (ADR 0138)',
    async (status, code) => {
      const port = fakeBrowser();
      await signInAda(storeOver(port));
      port.failNext('refresh', { status, code });

      const store = storeOver(port);
      await Promise.all([store.start(), settle()]);
      await settle(10 * MINUTE);

      expect(store.getState()).toEqual({
        status: 'signed_out',
        reason: 'no_session',
      });
      expect(refreshes(port)).toBe(1);
    },
  );

  it.each([
    [429, 'GATEWAY_RATE_LIMITED'],
    [408, 'REQUEST_TIMEOUT'],
    [503, 'GATEWAY_SERVICE_UNAVAILABLE'],
  ])('keeps trying after a %i, a moment’s trouble', async (status, code) => {
    const port = fakeBrowser();
    await signInAda(storeOver(port));
    port.failNext('refresh', { status, code });

    const store = storeOver(port);
    await Promise.all([store.start(), settle()]);
    expect(store.getState()).toEqual({ status: 'starting', retrying: true });

    await settle(2_000);
    expect(store.getState()).toMatchObject({ status: 'signed_in' });
    expect(refreshes(port)).toBe(2);
  });

  it('keeps trying when no answer comes, and says so', async () => {
    const port = fakeBrowser();
    await signInAda(storeOver(port));
    port.failNext('refresh', 'unreachable');
    port.failNext('refresh', 'unreachable');

    const store = storeOver(port);
    await Promise.all([store.start(), settle()]);
    expect(store.getState()).toEqual({ status: 'starting', retrying: true });

    await settle(2_000);
    expect(store.getState()).toEqual({ status: 'starting', retrying: true });
    await settle(5_000);
    expect(store.getState()).toMatchObject({ status: 'signed_in' });
    expect(refreshes(port)).toBe(3);
  });

  it('starts once, however often it is asked', async () => {
    const port = fakeBrowser();
    const store = storeOver(port);
    await Promise.all([store.start(), store.start(), settle()]);
    await store.start();
    expect(refreshes(port)).toBe(1);
  });
});

describe('signing in', () => {
  it('with a password starts the session', async () => {
    const port = fakeBrowser();
    const store = storeOver(port);
    const seen: string[] = [];
    store.subscribe(() => seen.push(store.getState().status));

    await expect(signInAda(store)).resolves.toEqual({ outcome: 'signed_in' });

    expect(store.getState()).toMatchObject({
      status: 'signed_in',
      setupRequired: false,
    });
    expect(seen).toEqual(['signed_in']);
    expect(port.isLive((await store.accessToken()) as string)).toBe(true);
  });

  it('with an authenticator waits for the second step', async () => {
    const port = fakeBrowser();
    const store = storeOver(port);
    await Promise.all([store.start(), settle()]);

    const step = await store.signInWithPassword({
      identifier: BEA.identifier,
      password: PASSWORD,
    });
    expect(step).toMatchObject({
      outcome: 'second_step',
      secondStep: { methods: ['authenticator', 'backup_code'] },
    });
    expect(store.getState()).toMatchObject({ status: 'signed_out' });

    if (step.outcome !== 'second_step') throw new Error('no second step');
    await expect(
      store.finishSignIn({ token: step.secondStep.token, code: '135790' }),
    ).resolves.toEqual({ outcome: 'signed_in' });
    expect(store.getState()).toMatchObject({ status: 'signed_in' });
  });

  it('with a code works as with a password', async () => {
    const port = fakeBrowser();
    const store = storeOver(port);
    await store.port.requestSignInCode({ identifier: ADA.identifier });
    await store.signInWithCode({ identifier: ADA.identifier, code: FAKE_CODE });
    expect(store.getState()).toMatchObject({ status: 'signed_in' });
  });

  it('marks a session that may only set up a strong factor, through refreshes', async () => {
    const port = fakeBrowser();
    const store = storeOver(port);
    await expect(
      store.signInWithPassword({
        identifier: CAL.identifier,
        password: PASSWORD,
      }),
    ).resolves.toEqual({ outcome: 'setup_required' });
    expect(store.getState()).toMatchObject({ setupRequired: true });

    await settle(15 * MINUTE);
    expect(refreshes(port)).toBe(1);
    expect(store.getState()).toMatchObject({ setupRequired: true });

    store.setSetupRequired(false);
    expect(store.getState()).toMatchObject({ setupRequired: false });
  });

  it('is marked for setting up when the data client meets the refusal', async () => {
    const port = fakeBrowser();
    const store = storeOver(port);
    await store.signInWithPassword({
      identifier: ADA.identifier,
      password: PASSWORD,
    });
    expect(store.getState()).toMatchObject({ setupRequired: false });
    store.strongFactorRequired();
    expect(store.getState()).toMatchObject({ setupRequired: true });
  });

  it('leaves the state alone when refused', async () => {
    const port = fakeBrowser();
    const store = storeOver(port);
    await Promise.all([store.start(), settle()]);
    await expect(
      store.signInWithPassword({
        identifier: ADA.identifier,
        password: 'wrong',
      }),
    ).rejects.toMatchObject({
      problem: { status: 401, code: 'IDENTITY_CREDENTIALS_INVALID' },
    });
    expect(store.getState()).toEqual({
      status: 'signed_out',
      reason: 'no_session',
    });
  });
});

describe('signing up (ADR 0133)', () => {
  it('signs in on the last code, after the email’s', async () => {
    const port = fakeBrowser();
    const store = storeOver(port);
    await Promise.all([store.start(), settle()]);
    await port.signUp({
      name: 'Dee Example',
      phone: '+237600000009',
      email: 'dee@example.com',
    });

    const first = await store.verifySignUp({
      identifier: '+237600000009',
      code: FAKE_CODE,
    });
    expect(first).toMatchObject({
      outcome: 'next_code',
      codeSent: { kind: 'email' },
    });
    expect(store.getState()).toMatchObject({ status: 'signed_out' });

    await expect(
      store.verifySignUp({ identifier: 'dee@example.com', code: FAKE_CODE }),
    ).resolves.toEqual({ outcome: 'signed_in' });
    expect(store.getState()).toMatchObject({
      status: 'signed_in',
      setupRequired: false,
    });
    expect(port.isLive((await store.accessToken()) as string)).toBe(true);
  });

  it('leaves the state alone when the code is wrong', async () => {
    const port = fakeBrowser();
    const store = storeOver(port);
    await Promise.all([store.start(), settle()]);
    await port.signUp({ name: 'Dee Example', phone: '+237600000009' });
    await expect(
      store.verifySignUp({ identifier: '+237600000009', code: '000000' }),
    ).rejects.toMatchObject({ problem: { code: 'IDENTITY_OTP_INVALID' } });
    expect(store.getState()).toMatchObject({ status: 'signed_out' });
  });
});

describe('refreshing', () => {
  it('happens a minute before the token expires, and kills the old one', async () => {
    const port = fakeBrowser();
    const store = storeOver(port);
    await signInAda(store);
    const first = (await store.accessToken()) as string;

    await settle(13 * MINUTE);
    expect(refreshes(port)).toBe(0);
    await settle(MINUTE);
    expect(refreshes(port)).toBe(1);

    const second = (await store.accessToken()) as string;
    expect(second).not.toBe(first);
    expect(port.isLive(first)).toBe(false);
    expect(port.isLive(second)).toBe(true);
  });

  it('goes on, every fourteen minutes', async () => {
    const port = fakeBrowser();
    const store = storeOver(port);
    await signInAda(store);
    await settle(60 * MINUTE);
    expect(refreshes(port)).toBe(4);
    expect(port.isLive((await store.accessToken()) as string)).toBe(true);
  });

  it('tries again when no answer came, and the person stays signed in', async () => {
    const port = fakeBrowser();
    const store = storeOver(port);
    await signInAda(store);
    port.failNext('refresh', 'unreachable');

    await settle(14 * MINUTE);
    expect(refreshes(port)).toBe(1);
    expect(store.getState()).toMatchObject({ status: 'signed_in' });

    await settle(2_000);
    expect(refreshes(port)).toBe(2);
    expect(port.isLive((await store.accessToken()) as string)).toBe(true);
  });

  it('signs the person out when core ended the session', async () => {
    const port = fakeBrowser();
    const store = storeOver(port);
    await signInAda(store);
    port.endEverySession();

    await settle(14 * MINUTE);
    expect(store.getState()).toEqual({ status: 'signed_out', reason: 'ended' });
    expect(await store.accessToken()).toBeNull();
    await settle(30 * MINUTE);
    expect(refreshes(port)).toBe(1);
  });

  it('signs the person out when a refresh is refused in a way that would not change (ADR 0138)', async () => {
    const port = fakeBrowser();
    const store = storeOver(port);
    await signInAda(store);
    port.failNext('refresh', { status: 400, code: 'REQUEST_INVALID' });

    await settle(14 * MINUTE);
    expect(store.getState()).toEqual({ status: 'signed_out', reason: 'ended' });
    await settle(30 * MINUTE);
    expect(refreshes(port)).toBe(1);
  });

  it('refreshes once for callers who ask together', async () => {
    const port = fakeBrowser();
    const store = storeOver(port);
    await signInAda(store);
    const rejected = (await store.accessToken()) as string;

    const tokens = await Promise.all([
      store.renew(rejected),
      store.renew(rejected),
      store.renew(rejected),
    ]);
    expect(refreshes(port)).toBe(1);
    expect(new Set(tokens).size).toBe(1);
    expect(port.isLive(tokens[0] as string)).toBe(true);
  });

  it('after a 401 with an old token, gives the newer one without a refresh', async () => {
    const port = fakeBrowser();
    const store = storeOver(port);
    await signInAda(store);
    const old = (await store.accessToken()) as string;
    await settle(14 * MINUTE);

    const renewed = await store.renew(old);
    expect(renewed).not.toBe(old);
    expect(refreshes(port)).toBe(1);
  });

  it('drops a slow first refresh that a sign-in came before', async () => {
    const port = new FakeAuth({ accounts: [ADA], latencyMs: 1_000 });
    const store = storeOver(port);
    // The sign-in leaves first; the first refresh leaves with no cookie
    // while it is on its way, and answers after it.
    const signingIn = signInAda(store);
    const starting = store.start();
    await settle(1_500);
    await Promise.all([starting, signingIn]);
    expect(port.calls).toEqual(['signInWithPassword', 'refresh']);

    expect(store.getState()).toMatchObject({ status: 'signed_in' });
    expect(port.isLive((await store.accessToken()) as string)).toBe(true);
  });

  it('does not refresh without end when the device clock is fast', async () => {
    const port = fakeBrowser();
    // Twenty minutes ahead: every token looks expired when it arrives.
    const store = storeOver(port, { now: () => Date.now() + 20 * MINUTE });
    await signInAda(store);

    await settle(MINUTE);
    expect(refreshes(port)).toBeLessThanOrEqual(2);
    expect(port.isLive((await store.accessToken()) as string)).toBe(true);
  });
});

describe('signing out', () => {
  it('ends the session at core and in the store', async () => {
    const port = fakeBrowser();
    const store = storeOver(port);
    await signInAda(store);
    const token = (await store.accessToken()) as string;

    await expect(store.signOut()).resolves.toEqual({ ended: true });

    expect(store.getState()).toEqual({
      status: 'signed_out',
      reason: 'signed_out',
    });
    expect(port.isLive(token)).toBe(false);
    expect(port.hasCookie).toBe(false);
    expect(await store.accessToken()).toBeNull();
    await settle(30 * MINUTE);
    expect(refreshes(port)).toBe(0);
  });

  it('says so when core could not be told, and is signed out here all the same', async () => {
    const port = fakeBrowser();
    const store = storeOver(port);
    await signInAda(store);
    port.failNext('signOut', 'unreachable');

    await expect(store.signOut()).resolves.toEqual({ ended: false });
    expect(store.getState()).toMatchObject({ status: 'signed_out' });
    // The cookie still holds the session: the next page load finds it.
    expect(port.hasCookie).toBe(true);
  });
});

describe('the tabs of one browser', () => {
  function tabs(port: FakeAuth) {
    const bus = createSyncBus();
    return () => storeOver(port, { sync: bus.join() });
  }

  it('share the token: a new tab does not refresh and kill the others', async () => {
    const port = fakeBrowser();
    const openTab = tabs(port);
    const first = openTab();
    await signInAda(first);

    const second = openTab();
    await Promise.all([second.start(), settle()]);

    expect(refreshes(port)).toBe(0);
    const token = (await first.accessToken()) as string;
    expect(await second.accessToken()).toBe(token);
    expect(port.isLive(token)).toBe(true);
  });

  it('refresh once between them, and all hold the new token', async () => {
    const port = fakeBrowser();
    const openTab = tabs(port);
    const all = [openTab(), openTab(), openTab()];
    await signInAda(all[0] as SessionStore);
    await Promise.all(all.map((tab) => Promise.all([tab.start(), settle()])));

    await settle(14 * MINUTE);

    expect(refreshes(port)).toBe(1);
    const tokens = await Promise.all(all.map((tab) => tab.accessToken()));
    expect(new Set(tokens).size).toBe(1);
    expect(port.isLive(tokens[0] as string)).toBe(true);
  });

  it('refresh once when two find their token dead together', async () => {
    const port = fakeBrowser();
    const openTab = tabs(port);
    const [a, b] = [openTab(), openTab()];
    await signInAda(a);
    await Promise.all([b.start(), settle()]);
    const dead = (await a.accessToken()) as string;

    const [fromA, fromB] = await Promise.all([a.renew(dead), b.renew(dead)]);
    await settle();

    expect(refreshes(port)).toBe(1);
    expect(fromA).toBe(fromB);
    expect(port.isLive(fromA as string)).toBe(true);
  });

  it('sign out together', async () => {
    const port = fakeBrowser();
    const openTab = tabs(port);
    const [a, b] = [openTab(), openTab()];
    await signInAda(a);
    await Promise.all([b.start(), settle()]);

    await b.signOut();
    await settle();

    expect(a.getState()).toEqual({
      status: 'signed_out',
      reason: 'signed_out',
    });
    await settle(30 * MINUTE);
    expect(refreshes(port)).toBe(0);
  });

  it('drop a refresh answer that came after another tab signed out', async () => {
    const port = new FakeAuth({ accounts: [ADA], latencyMs: 1_000 });
    const openTab = tabs(port);
    const [a, b] = [openTab(), openTab()];
    const signingIn = signInAda(a);
    await settle(1_000);
    await signingIn;
    const starting = b.start();
    await settle(200);
    await starting;
    const held = (await a.accessToken()) as string;

    const renewing = a.renew(held);
    await settle(100);
    const signingOut = b.signOut();
    await settle(3_000);
    await Promise.all([renewing, signingOut]);

    expect(a.getState()).toEqual({
      status: 'signed_out',
      reason: 'signed_out',
    });
    expect(b.getState()).toEqual({
      status: 'signed_out',
      reason: 'signed_out',
    });
  });

  it('drop a slow first refresh when another tab signed in meanwhile', async () => {
    const port = new FakeAuth({ accounts: [ADA], latencyMs: 1_000 });
    const openTab = tabs(port);
    const [a, b] = [openTab(), openTab()];
    const signingIn = signInAda(b);
    const starting = a.start();
    await settle(1_500);
    await Promise.all([signingIn, starting]);

    expect(a.getState()).toMatchObject({ status: 'signed_in' });
    expect(await a.accessToken()).toBe(await b.accessToken());
  });

  it('are signed in together', async () => {
    const port = fakeBrowser();
    const openTab = tabs(port);
    const [a, b] = [openTab(), openTab()];
    await Promise.all([a.start(), b.start(), settle()]);

    await signInAda(b);
    await settle();

    expect(a.getState()).toMatchObject({ status: 'signed_in' });
    expect(await a.accessToken()).toBe(await b.accessToken());
  });

  it('all learn that core ended the session', async () => {
    const port = fakeBrowser();
    const openTab = tabs(port);
    const [a, b] = [openTab(), openTab()];
    await signInAda(a);
    await Promise.all([b.start(), settle()]);
    port.endEverySession();

    await settle(14 * MINUTE);

    expect(a.getState()).toEqual({ status: 'signed_out', reason: 'ended' });
    expect(b.getState()).toEqual({ status: 'signed_out', reason: 'ended' });
    expect(refreshes(port)).toBe(1);
  });
});
