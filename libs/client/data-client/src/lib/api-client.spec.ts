import { myBusinesses } from '@hk/contracts/core-api';
import { createApiClient, type TokenSource } from './api-client';
import { ApiProblem } from './errors';
import { createTransport } from './transport';
import { json, recordingFetch } from './recording-fetch';

// Every value is made up.
const BUSINESS = '01940000-0000-7000-8000-000000000001';
const BRANCH = '01940000-0000-7000-8000-000000000002';

/** A session that hands out tokens in turn, and keeps what was renewed. */
function session(...tokens: (string | null)[]): TokenSource & {
  renewed: string[];
} {
  const renewed: string[] = [];
  let now = tokens.shift() ?? null;
  return {
    renewed,
    accessToken: async () => now,
    renew: async (rejected) => {
      renewed.push(rejected);
      now = tokens.shift() ?? null;
      return now;
    },
  };
}

const keys = () => {
  let made = 0;
  return () => {
    made += 1;
    return `key-${made}`;
  };
};

const refused401 = () =>
  json(401, { status: 401, code: 'IDENTITY_SESSION_INVALID' });

describe('the API client', () => {
  it('tells the session when core wants a strong factor first (ADR 0095)', async () => {
    const { fetch } = recordingFetch(
      json(403, { status: 403, code: 'IDENTITY_STRONG_FACTOR_REQUIRED' }),
      json(403, { status: 403, code: 'IDENTITY_ACCESS_DENIED' }),
    );
    const told = vi.fn();
    const client = createApiClient({
      transport: createTransport({ baseUrl: '', fetch }),
      session: { ...session('token-1'), strongFactorRequired: told },
    });
    const ask = () =>
      client.call({ method: 'GET', path: '/me/businesses' }, myBusinesses);
    await expect(ask()).rejects.toMatchObject({
      problem: { code: 'IDENTITY_STRONG_FACTOR_REQUIRED' },
    });
    expect(told).toHaveBeenCalledTimes(1);
    // Any other refusal is the caller's alone.
    await expect(ask()).rejects.toBeInstanceOf(ApiProblem);
    expect(told).toHaveBeenCalledTimes(1);
  });

  it('sends the token, and the business and branch for a request in one', async () => {
    const { fetch, asked } = recordingFetch(json(200, { businesses: [] }));
    const client = createApiClient({
      transport: createTransport({ baseUrl: '', fetch }),
      session: session('token-1'),
    });
    await client.call({ method: 'GET', path: '/me/businesses' }, myBusinesses, {
      place: { businessId: BUSINESS, branchId: BRANCH },
    });
    expect(asked[0]?.init.headers).toMatchObject({
      authorization: 'Bearer token-1',
      'x-business-id': BUSINESS,
      'x-branch-id': BRANCH,
    });
    // A read is never a write to do once.
    expect(asked[0]?.init.headers).not.toHaveProperty('Idempotency-Key');
  });

  it('gives every write a key, and the step-up token when it has one', async () => {
    const { fetch, asked } = recordingFetch(
      new Response(null, { status: 204 }),
      new Response(null, { status: 204 }),
    );
    const client = createApiClient({
      transport: createTransport({ baseUrl: '', fetch }),
      session: session('token-1'),
      newKey: keys(),
    });
    await client.call({ method: 'POST', path: '/a', body: {} });
    await client.call({ method: 'PATCH', path: '/b', body: {} }, undefined, {
      idempotencyKey: 'mine',
      stepUpToken: 'step-up-1',
    });
    expect(asked[0]?.init.headers).toMatchObject({
      'Idempotency-Key': 'key-1',
    });
    expect(asked[1]?.init.headers).toMatchObject({
      'Idempotency-Key': 'mine',
      'Step-Up-Token': 'step-up-1',
    });
  });

  it('after a 401 sends the write once more with a newer token and the same key', async () => {
    const { fetch, asked } = recordingFetch(
      refused401(),
      new Response(null, { status: 204 }),
    );
    const tokens = session('old', 'new');
    const client = createApiClient({
      transport: createTransport({ baseUrl: '', fetch }),
      session: tokens,
      newKey: keys(),
    });
    await client.call({ method: 'POST', path: '/a', body: {} });
    expect(tokens.renewed).toEqual(['old']);
    expect(asked.map((each) => each.init.headers)).toMatchObject([
      { authorization: 'Bearer old', 'Idempotency-Key': 'key-1' },
      { authorization: 'Bearer new', 'Idempotency-Key': 'key-1' },
    ]);
  });

  it('gives up when the session is over, and does not ask twice', async () => {
    const { fetch, asked } = recordingFetch(refused401());
    const client = createApiClient({
      transport: createTransport({ baseUrl: '', fetch }),
      session: session('old', null),
    });
    await expect(
      client.call({ method: 'GET', path: '/a' }),
    ).rejects.toMatchObject({ problem: { status: 401 } });
    expect(asked).toHaveLength(1);
  });

  it('tries once only, even if the newer token is refused too', async () => {
    const { fetch, asked } = recordingFetch(refused401(), refused401());
    const client = createApiClient({
      transport: createTransport({ baseUrl: '', fetch }),
      session: session('old', 'new', 'newer'),
    });
    await expect(
      client.call({ method: 'GET', path: '/a' }),
    ).rejects.toBeInstanceOf(ApiProblem);
    expect(asked).toHaveLength(2);
  });

  it('leaves other refusals alone', async () => {
    const { fetch, asked } = recordingFetch(
      json(403, { status: 403, code: 'IDENTITY_ACCESS_DENIED' }),
    );
    const tokens = session('token-1');
    const client = createApiClient({
      transport: createTransport({ baseUrl: '', fetch }),
      session: tokens,
    });
    await expect(
      client.call({ method: 'GET', path: '/a' }),
    ).rejects.toMatchObject({ problem: { code: 'IDENTITY_ACCESS_DENIED' } });
    expect(tokens.renewed).toEqual([]);
    expect(asked).toHaveLength(1);
  });

  it('sends nothing when nobody is signed in', async () => {
    const { fetch, asked } = recordingFetch();
    const client = createApiClient({
      transport: createTransport({ baseUrl: '', fetch }),
      session: session(null),
    });
    await expect(
      client.call({ method: 'GET', path: '/a' }),
    ).rejects.toMatchObject({
      problem: { status: 401, code: 'IDENTITY_SESSION_INVALID' },
    });
    expect(asked).toHaveLength(0);
  });
});
