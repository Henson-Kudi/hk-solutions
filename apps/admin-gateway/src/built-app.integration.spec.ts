import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  packagesMissingFrom,
  readBuiltApp,
  waitFor,
} from '@hk/platform/testing';
import {
  freePort,
  knowsStaff,
  startFakeCore,
  type FakeCore,
} from './testing/fake-core';
import { testKeys } from './testing/test-admin-gateway';

/**
 * The admin gateway as it is shipped: the built app, run as a process,
 * with a stand-in for core. The `test` target builds the app first.
 */
const BUILT = join(__dirname, '../../../dist/apps/admin-gateway');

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

describe('the built admin gateway', () => {
  let core: FakeCore;
  let running: Running | undefined;

  /** What a deployment gives it. */
  const environment = async (
    more: Record<string, string> = {},
  ): Promise<Record<string, string>> => ({
    CORE_URL: core.url,
    INTERNAL_AUTH_SIGNING_KEY: JSON.stringify((await testKeys()).privateJwk),
    // Not there: limits are counted in memory, and it serves all the same.
    REDIS_URL: `redis://127.0.0.1:${await freePort()}`,
    TRUSTED_PROXY_HOPS: '0',
    PORT: String(await freePort()),
    ...more,
  });

  const listening = async (server: Running): Promise<string> => {
    const port = (): unknown =>
      server.lines().find((line) => line['message'] === 'listening')?.['port'];
    await waitFor(() => port() !== undefined, 30_000);
    return `http://127.0.0.1:${String(port())}`;
  };

  beforeAll(async () => {
    core = await startFakeCore();
  });

  afterEach(async () => {
    if (running && running.child.exitCode === null) {
      running.child.kill();
      await running.ended;
    }
    running = undefined;
  });

  afterAll(async () => {
    await core.stop();
  });

  it('is there to test', () => {
    // Run it through nx (nx test admin-gateway), which builds first.
    expect(existsSync(join(BUILT, 'main.js'))).toBe(true);
  });

  it('lists every package it loads, at one exact version, with a lockfile', () => {
    const built = readBuiltApp(BUILT);

    expect(built.packagesLoaded).toEqual(
      expect.arrayContaining([
        '@nestjs/core',
        'http-proxy-middleware',
        'ipaddr.js',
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

  it('has none of the code of core, of a product or of the merchant gateway in it', () => {
    const inside = readBuiltApp(BUILT).sourceFiles.filter((path) =>
      /^(libs\/(core|products|country-packs)|apps\/gateway)\//.test(path),
    );

    expect(inside).toEqual([]);
  });

  it('ends with 1, and one line naming what is missing, when it is not configured', async () => {
    running = startBuiltApp({});

    expect(await running.ended).toBe(1);
    expect(running.lines()).toEqual([
      expect.objectContaining({
        level: 'error',
        service: 'admin-gateway',
        message: 'configuration is invalid',
        issues: [
          expect.objectContaining({ key: 'CORE_URL' }),
          expect.objectContaining({ key: 'INTERNAL_AUTH_SIGNING_KEY' }),
          expect.objectContaining({ key: 'REDIS_URL' }),
          expect.objectContaining({ key: 'TRUSTED_PROXY_HOPS' }),
        ],
      }),
    ]);
  }, 30_000);

  it('ends with 1 when a network it is given is not one, and names the variable only', async () => {
    running = startBuiltApp(
      await environment({ ADMIN_ALLOWED_NETWORKS: '203.0.113.0/24,office' }),
    );

    expect(await running.ended).toBe(1);
    expect(running.lines()).toEqual([
      expect.objectContaining({
        message: 'configuration is invalid',
        issues: [expect.objectContaining({ key: 'ADMIN_ALLOWED_NETWORKS' })],
      }),
    ]);
  }, 30_000);

  it('starts, is ready when core is, and lets a member of staff through to core with a staff token', async () => {
    core.ready = 200;
    core.authenticate = knowsStaff();
    core.answer = () => ({ status: 201, body: { id: 'role-1' } });
    running = startBuiltApp(await environment());
    const url = await listening(running);

    const ready = await fetch(`${url}/health/ready`);
    const elsewhere = await fetch(`${url}/v1/sales/invoices`);
    const answer = await fetch(`${url}/v1/staff/roles`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer hks_a-staff-access-token-for-the-tests',
        'content-type': 'application/json',
      },
      body: '{"name":"Support"}',
    });

    expect(ready.status).toBe(200);
    expect(elsewhere.status).toBe(404);
    expect(answer.status).toBe(201);
    expect(await answer.json()).toEqual({ id: 'role-1' });
    const forwarded = core.forwarded.at(-1);
    expect(forwarded?.url).toBe('/staff/roles');
    expect(forwarded?.body.toString()).toBe('{"name":"Support"}');
    expect(forwarded?.headers.authorization).not.toContain('hks_');
    expect(running.output()).not.toContain('hks_a-staff-access-token');
    expect(running.lines().filter((line) => line['level'] === 'error')).toEqual(
      [],
    );
    expect(new Set(running.lines().map((line) => line['service']))).toEqual(
      new Set(['admin-gateway']),
    );
  }, 60_000);

  it('is not ready while core is not', async () => {
    core.ready = 503;
    running = startBuiltApp(await environment());
    const url = await listening(running);

    expect((await fetch(`${url}/health/ready`)).status).toBe(503);
    expect((await fetch(`${url}/health/live`)).status).toBe(200);
  }, 60_000);
});
