import { z } from 'zod';
import { ApiAnswerInvalid, ApiProblem, ApiUnreachable } from './errors';
import { json, recordingFetch } from './recording-fetch';
import { createTransport, pathOf } from './transport';

const answer = z.object({ name: z.string() });

describe('the transport', () => {
  it('calls under /v1, sends JSON, and checks the answer against its contract', async () => {
    const { fetch, asked } = recordingFetch(json(200, { name: 'Ada' }));
    const transport = createTransport({ baseUrl: 'https://app.test', fetch });

    await expect(
      transport.send(
        {
          method: 'POST',
          path: '/things',
          query: { kind: 'a', left: undefined },
          body: { name: 'Ada' },
          headers: { 'x-extra': '1' },
        },
        answer,
      ),
    ).resolves.toEqual({ name: 'Ada' });

    expect(asked[0]?.url).toBe('https://app.test/v1/things?kind=a');
    expect(asked[0]?.init).toMatchObject({
      method: 'POST',
      body: '{"name":"Ada"}',
      credentials: 'same-origin',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'x-extra': '1',
      },
    });
  });

  it('takes an empty answer where none is expected', async () => {
    const { fetch, asked } = recordingFetch(
      new Response(null, { status: 204 }),
    );
    const transport = createTransport({ baseUrl: '', fetch });
    await expect(
      transport.send({ method: 'DELETE', path: '/things/1' }),
    ).resolves.toBeUndefined();
    expect(asked[0]?.url).toBe('/v1/things/1');
    expect(asked[0]?.init.headers).not.toHaveProperty('content-type');
  });

  it('asks the browser to finish a request the page may not wait for, when told', async () => {
    const { fetch, asked } = recordingFetch(
      new Response(null, { status: 204 }),
      new Response(null, { status: 204 }),
    );
    const transport = createTransport({ baseUrl: '', fetch });
    await transport.send({ method: 'POST', path: '/out', keepalive: true });
    await transport.send({ method: 'POST', path: '/other' });
    expect(asked[0]?.init.keepalive).toBe(true);
    expect(asked[1]?.init).not.toHaveProperty('keepalive');
  });

  it('throws the problem a refusal answers with', async () => {
    const problem = {
      status: 422,
      code: 'IDENTITY_OTP_INVALID',
      details: { attemptsLeft: 2 },
    };
    const { fetch } = recordingFetch(json(422, problem));
    const transport = createTransport({ baseUrl: '', fetch });
    const thrown = await transport
      .send({ method: 'POST', path: '/x' })
      .catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(ApiProblem);
    expect((thrown as ApiProblem).problem).toEqual(problem);
  });

  it('names a refusal that is not a problem by its status', async () => {
    const { fetch } = recordingFetch(
      new Response('<html>Bad gateway</html>', { status: 502 }),
    );
    const transport = createTransport({ baseUrl: '', fetch });
    await expect(
      transport.send({ method: 'GET', path: '/x' }),
    ).rejects.toMatchObject({
      problem: { status: 502, code: 'API_UNEXPECTED_ANSWER' },
    });
  });

  it('says no answer came when the network fails or the answer is late', async () => {
    const { fetch } = recordingFetch(new TypeError('Failed to fetch'));
    const transport = createTransport({ baseUrl: '', fetch });
    await expect(
      transport.send({ method: 'GET', path: '/x' }),
    ).rejects.toBeInstanceOf(ApiUnreachable);

    const late = createTransport({
      baseUrl: '',
      timeoutMs: 20,
      fetch: ((_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(init.signal?.reason),
          );
        })) as unknown as typeof fetch,
    });
    await expect(
      late.send({ method: 'GET', path: '/x' }),
    ).rejects.toBeInstanceOf(ApiUnreachable);
  });

  it('lets the caller’s own stop through as it is', async () => {
    const stop = new AbortController();
    const transport = createTransport({
      baseUrl: '',
      fetch: ((_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          );
        })) as unknown as typeof fetch,
    });
    const sent = transport.send({
      method: 'GET',
      path: '/x',
      signal: stop.signal,
    });
    stop.abort();
    await expect(sent).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('refuses an answer its contract does not describe, naming the fields only', async () => {
    const { fetch } = recordingFetch(json(200, { name: 42 }));
    const transport = createTransport({ baseUrl: '', fetch });
    const thrown = await transport
      .send({ method: 'GET', path: '/x' }, answer)
      .catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(ApiAnswerInvalid);
    expect(thrown).toMatchObject({ path: '/x', fields: ['name'] });
    expect(JSON.stringify(thrown)).not.toContain('42');
  });
});

describe('a route with its parameters', () => {
  it('is filled in, each value encoded', () => {
    expect(pathOf('/members/:memberId/role', { memberId: 'a/b' })).toBe(
      '/members/a%2Fb/role',
    );
    expect(() => pathOf('/branches/:branchId', {})).toThrow();
  });
});
