import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  packagesMissingFrom,
  readBuiltApp,
  waitFor,
} from '@hk/platform/testing';
import {
  ADMITTED,
  admits,
  freePort,
  startFakeCore,
  type FakeCore,
} from './testing/fake-core';
import { startFakeService, type FakeService } from './testing/fake-service';
import { testKeys } from './testing/test-gateway';

/**
 * The gateway as it is shipped: the built app, run as a process, with a
 * stand-in for core. This is where what only the build can get wrong
 * shows (ADR 0063, ADR 0065). The `test` target builds the app first.
 */
const BUILT = join(__dirname, '../../../dist/apps/gateway');

interface Running {
  child: ChildProcess;
  lines: () => Record<string, unknown>[];
  output: () => string;
  ended: Promise<number | null>;
}

const startBuiltApp = (environment: Record<string, string>): Running => {
  const child = spawn(process.execPath, [join(BUILT, 'main.js')], {
    // Nothing of the test's own environment.
    env: { PATH: process.env['PATH'] ?? '', ...environment },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout?.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
  child.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
  const ended = new Promise<number | null>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => resolve(code));
  });
  return {
    child,
    lines: () =>
      stdout
        .split('\n')
        .filter((line) => line.trim().startsWith('{'))
        .flatMap((line) => {
          try {
            return [JSON.parse(line) as Record<string, unknown>];
          } catch {
            // A line still being written.
            return [];
          }
        }),
    output: () => stdout + stderr,
    ended,
  };
};

describe('the built gateway', () => {
  let core: FakeCore;
  let sales: FakeService;
  let running: Running | undefined;

  /** What a deployment gives it. */
  const environment = async (): Promise<Record<string, string>> => ({
    HK_SERVICE_URLS: JSON.stringify({ core: core.url, sales: sales.url }),
    INTERNAL_AUTH_SIGNING_KEY: JSON.stringify((await testKeys()).privateJwk),
    // Not there: limits are counted in memory, and the server starts and
    // serves all the same.
    REDIS_URL: `redis://127.0.0.1:${await freePort()}`,
    TRUSTED_PROXY_HOPS: '0',
    PORT: String(await freePort()),
  });

  const listening = async (server: Running): Promise<string> => {
    const port = (): unknown =>
      server.lines().find((line) => line['message'] === 'listening')?.['port'];
    await waitFor(() => port() !== undefined, 30_000);
    return `http://127.0.0.1:${String(port())}`;
  };

  beforeAll(async () => {
    core = await startFakeCore();
    sales = await startFakeService();
  });

  afterEach(async () => {
    if (running && running.child.exitCode === null) {
      running.child.kill();
      await running.ended;
    }
    running = undefined;
  });

  afterAll(async () => {
    await sales.stop();
    await core.stop();
  });

  it('is there to test', () => {
    // Run it through nx (nx test gateway), which builds first.
    expect(existsSync(join(BUILT, 'main.js'))).toBe(true);
  });

  it('lists every package it loads, at one exact version, with a lockfile', () => {
    const built = readBuiltApp(BUILT);

    expect(built.packagesLoaded).toEqual(
      expect.arrayContaining([
        '@nestjs/core',
        'http-proxy-middleware',
        'pino',
        'reflect-metadata',
      ]),
    );
    expect(packagesMissingFrom(built)).toEqual([]);
    for (const version of Object.values(built.packagesListed)) {
      expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    }
    expect(built.hasLockfile).toBe(true);
  });

  it('has none of the code of core or of a product in it', () => {
    // It is what the outside reaches: it knows the contracts and no more.
    const inside = readBuiltApp(BUILT).sourceFiles.filter((path) =>
      /^libs\/(core|products|country-packs)\//.test(path),
    );

    expect(inside).toEqual([]);
  });

  it('ends with 1, and one line naming what is missing, when it is not configured', async () => {
    running = startBuiltApp({});

    expect(await running.ended).toBe(1);
    expect(running.lines()).toEqual([
      expect.objectContaining({
        level: 'error',
        service: 'gateway',
        message: 'configuration is invalid',
        issues: [
          expect.objectContaining({ key: 'HK_SERVICE_URLS' }),
          expect.objectContaining({ key: 'INTERNAL_AUTH_SIGNING_KEY' }),
          expect.objectContaining({ key: 'REDIS_URL' }),
          expect.objectContaining({ key: 'TRUSTED_PROXY_HOPS' }),
        ],
      }),
    ]);
  }, 30_000);

  it('starts, is ready when core is, and answers 404 as problem details to what nobody owns', async () => {
    core.ready = 200;
    running = startBuiltApp(await environment());
    const url = await listening(running);

    const live = await fetch(`${url}/health/live`);
    const ready = await fetch(`${url}/health/ready`);
    const metrics = await fetch(`${url}/metrics`);
    const elsewhere = await fetch(`${url}/v1/nothing/here`);

    expect(live.status).toBe(200);
    expect(ready.status).toBe(200);
    expect(await ready.json()).toMatchObject({
      checks: { core: { status: 'ok' } },
    });
    expect(metrics.status).toBe(200);
    expect(elsewhere.status).toBe(404);
    expect(elsewhere.headers.get('content-type')).toContain(
      'application/problem+json',
    );
    expect(running.lines().filter((line) => line['level'] === 'error')).toEqual(
      [],
    );
    expect(new Set(running.lines().map((line) => line['service']))).toEqual(
      new Set(['gateway']),
    );
  }, 60_000);

  it('lets a request through to a service, with its body, and the answer back', async () => {
    // What only the built app can get wrong here: the library that sends
    // a request on is loaded from the image's own packages, and the server
    // must leave the body unread for it.
    core.ready = 200;
    core.admit = admits();
    sales.answer = () => ({
      status: 201,
      headers: { 'content-type': 'application/json' },
      body: '{"id":9}',
    });
    running = startBuiltApp(await environment());
    const url = await listening(running);

    const answer = await fetch(`${url}/v1/sales/invoices?draft=1`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer hka_an-access-token-for-the-tests',
        'x-business-id': ADMITTED.businessId,
        'content-type': 'application/json',
      },
      body: '{"total":"1500.00"}',
    });

    expect(answer.status).toBe(201);
    expect(await answer.json()).toEqual({ id: 9 });
    expect(sales.requests).toHaveLength(1);
    expect(sales.requests[0]).toMatchObject({
      method: 'POST',
      url: '/sales/invoices?draft=1',
    });
    expect(sales.requests[0]?.body.toString()).toBe('{"total":"1500.00"}');
    expect(sales.requests[0]?.headers.authorization).not.toContain('hka_');
    expect(running.output()).not.toContain('hka_an-access-token');
    expect(running.lines().filter((line) => line['level'] === 'error')).toEqual(
      [],
    );
  }, 60_000);

  it('is not ready while core is not', async () => {
    core.ready = 503;
    running = startBuiltApp(await environment());
    const url = await listening(running);

    expect((await fetch(`${url}/health/ready`)).status).toBe(503);
    expect((await fetch(`${url}/health/live`)).status).toBe(200);
  }, 60_000);

  // On Windows a process cannot be asked to stop: it is ended at once.
  const itWhereSignalsWork = process.platform === 'win32' ? it.skip : it;

  itWhereSignalsWork(
    'stops when asked to, and ends with 0',
    async () => {
      core.ready = 200;
      running = startBuiltApp(await environment());
      await listening(running);

      running.child.kill('SIGTERM');

      expect(await running.ended).toBe(0);
    },
    60_000,
  );
});
