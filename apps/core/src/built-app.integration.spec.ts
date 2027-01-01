import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { CORE_GATEWAY_ROUTES, GATEWAY_SCOPES } from '@hk/contracts/core-api';
import { loadMigrations, runMigrations } from '@hk/platform/db';
import {
  createTokenSigner,
  generateEs256KeyPair,
  type TokenSigner,
} from '@hk/platform/internal-auth';
import {
  createScratchDatabase,
  packagesMissingFrom,
  postgresTestUrl,
  readBuiltApp,
  waitFor,
  type ScratchDatabase,
} from '@hk/platform/testing';

/**
 * Core's server as it is shipped: the built app, run as a process.
 *
 * The other specs test the frame from the source, where the compiler writes
 * the types Nest can inject by. The build does not (ADR 0065). So this is
 * where it shows that the built server starts, puts core together, and
 * answers a request that goes through the guard and the interceptor.
 *
 * The runs against PostgreSQL need HK_TEST_DATABASE_URL. They connect as
 * the superuser, because no role of the bootstrap file has a password
 * there. The `test` target builds the app first.
 */
const BUILT = join(__dirname, '../../../dist/apps/core');
const CORE_MIGRATIONS = join(
  __dirname,
  '../../../libs/core/schema/src/migrations',
);
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });

  it('has a built app to test', () => {
    // Run it through nx (nx test core), which builds first.
    expect(existsSync(join(BUILT, 'main.js'))).toBe(true);
  });
});

interface Running {
  child: ChildProcess;
  /** Each line the app wrote to stdout so far, parsed. */
  lines: () => Record<string, unknown>[];
  /** Everything it wrote, to either stream, as text. */
  output: () => string;
  /** Resolves with the exit code when the process has ended. */
  ended: Promise<number | null>;
}

const startBuiltApp = (
  environment: Record<string, string>,
  script = 'main.js',
  args: readonly string[] = [],
): Running => {
  const child = spawn(process.execPath, [join(BUILT, script), ...args], {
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

/** A port nothing listens on. The app is told it: it accepts no "any port". */
const freePort = (): Promise<string> =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(String(port)));
    });
  });

describe('the built server', () => {
  it('carries every migration of core, unchanged, to compare the schema with', () => {
    const sqlFiles = (folder: string): string[] =>
      readdirSync(folder)
        .filter((name) => name.endsWith('.sql'))
        .sort();
    const built = join(BUILT, 'migrations/core');

    expect(sqlFiles(built)).toEqual(sqlFiles(CORE_MIGRATIONS));
    for (const name of sqlFiles(built)) {
      expect(readFileSync(join(built, name))).toEqual(
        readFileSync(join(CORE_MIGRATIONS, name)),
      );
    }
  });

  it('lists every package it loads, at one exact version, with a lockfile', () => {
    const built = readBuiltApp(BUILT);

    expect(built.packagesLoaded).toEqual(
      expect.arrayContaining([
        '@nestjs/core',
        'pg',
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

  it('ends with 1, and one line naming what is missing, when it is not configured', async () => {
    const running = startBuiltApp({});

    expect(await running.ended).toBe(1);
    expect(running.lines()).toEqual([
      expect.objectContaining({
        level: 'error',
        service: 'core',
        message: 'configuration is invalid',
        issues: expect.arrayContaining([
          expect.objectContaining({ key: 'DATABASE_URL' }),
          expect.objectContaining({ key: 'IDENTITY_OTP_SECRET' }),
        ]),
      }),
    ]);
  }, 30_000);
});

describeWithPostgres('the built server on PostgreSQL', () => {
  const BOOTSTRAP = readFileSync(
    join(__dirname, '../../../deploy/sql/bootstrap.sql'),
    'utf8',
  );
  let scratch: ScratchDatabase;
  let running: Running | undefined;
  let environment: Record<string, string>;
  /** Signs as the gateway, whose key the server is given. */
  let gateway: TokenSigner;

  const listening = async (server: Running): Promise<string> => {
    const port = (): unknown =>
      server.lines().find((line) => line['message'] === 'listening')?.['port'];
    await waitFor(() => port() !== undefined, 30_000);
    return `http://127.0.0.1:${String(port())}`;
  };

  beforeAll(async () => {
    scratch = await createScratchDatabase({
      adminUrl: adminUrl as string,
      prefix: 'core_built',
      setup: BOOTSTRAP,
    });
    const { publicJwk, privateJwk } =
      await generateEs256KeyPair('gateway-spec');
    const stepUpKeys = await generateEs256KeyPair('step-up-spec');
    gateway = createTokenSigner({ issuer: 'gateway', privateJwk });
    environment = {
      DATABASE_URL: scratch.url,
      IDENTITY_OTP_SECRET: randomBytes(32).toString('base64'),
      INTERNAL_AUTH_TRUSTED_KEYS: JSON.stringify({ gateway: [publicJwk] }),
      IDENTITY_STEP_UP_SIGNING_KEY: JSON.stringify(stepUpKeys.privateJwk),
      IDENTITY_TOTP_KEY: `totp-1:${randomBytes(32).toString('base64')}`,
      REQUEST_FINGERPRINT_KEY: randomBytes(32).toString('base64'),
      REGISTRATION_INDEX_KEY: randomBytes(32).toString('base64'),
      BILLING_PRICE_MOVE_NOTICE_DAYS: '30',
      BILLING_RENEWAL_LEAD_DAYS: '7',
      BILLING_CHARGE_VALID_DAYS: '7',
      BILLING_EXPIRY_MARGIN_HOURS: '48',
      INVITE_LINK_BASE: 'https://app.example.com/invite',
      RECOVERY_LINK_BASE: 'https://app.example.com/recovery',
      IDENTIFIER_CHANGE_LINK_BASE: 'https://app.example.com/identifier-change',
      STAFF_INVITE_LINK_BASE: 'https://admin.example.com/join',
    };
  }, 120_000);

  afterEach(async () => {
    if (running && running.child.exitCode === null) {
      running.child.kill();
      await running.ended;
    }
    running = undefined;
  });

  afterAll(async () => {
    await scratch?.drop();
    // Dropping a database is slow when the server is busy with other suites.
  }, 120_000);

  it('starts on a schema that has no table yet, and says it is not ready', async () => {
    running = startBuiltApp({ ...environment, PORT: await freePort() });
    const url = await listening(running);

    const live = await fetch(`${url}/health/live`);
    const ready = await fetch(`${url}/health/ready`);

    expect(live.status).toBe(200);
    expect(ready.status).toBe(503);
    expect(await ready.json()).toMatchObject({
      checks: {
        postgres: { status: 'ok' },
        migrations: { status: 'failed' },
      },
    });
    // It made no table itself.
    const tables = await scratch.client.query(
      "select count(*) as n from pg_tables where schemaname = 'core'",
    );
    expect(Number(tables.rows[0].n)).toBe(0);
  }, 60_000);

  it('once the migrator has run: is ready, lets nobody in without a token, and is open only for health and metrics', async () => {
    await scratch.client.query('set role hk_core_owner');
    try {
      await runMigrations({
        client: scratch.client,
        schema: 'core',
        migrations: await loadMigrations(CORE_MIGRATIONS),
      });
    } finally {
      await scratch.client.query('reset role');
    }
    running = startBuiltApp({ ...environment, PORT: await freePort() });
    const url = await listening(running);

    // Each of these goes through the guard, which reads what the route
    // declares: the part that fails when Nest injected nothing.
    const ready = await fetch(`${url}/health/ready`);
    const metrics = await fetch(`${url}/metrics`);
    const nothing = await fetch(`${url}/nothing`, { method: 'POST' });

    expect(ready.status).toBe(200);
    expect(await ready.json()).toMatchObject({
      status: 'ok',
      checks: { postgres: { status: 'ok' }, migrations: { status: 'ok' } },
    });
    expect(metrics.status).toBe(200);
    expect(nothing.status).toBe(404);
    expect(nothing.headers.get('content-type')).toContain(
      'application/problem+json',
    );

    // A route of core, through the guard, both interceptors and into a use
    // case: asked by the gateway whose a token is that is nobody's.
    const whose = (authorization?: string): Promise<Response> =>
      fetch(`${url}${CORE_GATEWAY_ROUTES.authenticateSession}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(authorization ? { authorization } : {}),
        },
        body: JSON.stringify({ accessToken: 'hka_not-a-session-of-anyone' }),
      });
    const asked = await whose(
      `Bearer ${await gateway.serviceToken({
        audience: 'core',
        scopes: [GATEWAY_SCOPES.authenticateSession],
      })}`,
    );
    const unasked = await whose();

    expect(asked.status).toBe(401);
    expect(await asked.json()).toMatchObject({
      code: 'IDENTITY_SESSION_INVALID',
    });
    expect(unasked.status).toBe(401);
    expect(await unasked.json()).toMatchObject({ code: 'UNAUTHENTICATED' });

    // Nothing it wrote is an error, and no line holds the database URL.
    expect(running.lines().filter((line) => line['level'] === 'error')).toEqual(
      [],
    );
    expect(running.output()).not.toContain(new URL(scratch.url).password);
    expect(new Set(running.lines().map((line) => line['service']))).toEqual(
      new Set(['core']),
    );
  }, 120_000);

  // On Windows a process cannot be asked to stop: it is ended at once.
  const itWhereSignalsWork = process.platform === 'win32' ? it.skip : it;

  itWhereSignalsWork(
    'stops when asked to, closes its database, and ends with 0',
    async () => {
      running = startBuiltApp({ ...environment, PORT: await freePort() });
      const url = await listening(running);
      await fetch(`${url}/health/ready`);
      const connections = async (): Promise<number> =>
        Number(
          (
            await scratch.client.query(
              "select count(*) as n from pg_stat_activity where datname = current_database() and application_name = 'core'",
            )
          ).rows[0].n,
        );
      expect(await connections()).toBeGreaterThan(0);

      running.child.kill('SIGTERM');

      expect(await running.ended).toBe(0);
      // PostgreSQL lists a connection for a moment after its client has gone.
      await waitFor(async () => (await connections()) === 0, 5_000);
      expect(await connections()).toBe(0);
    },
    60_000,
  );
  it('makes the first administrator’s invitation with the built command, once there is no staff (ADR 0120)', async () => {
    // The schema was migrated by the test above.
    const command = ['--email', 'ada@example.test', '--name', 'Ada Example'];
    const first = startBuiltApp(environment, 'start-platform.js', command);
    expect(await first.ended).toBe(0);
    const link = /https:\/\/admin\.example\.com\/join#(\S+)/;
    const token = link.exec(first.output())?.[1];
    expect(token).toBeDefined();
    // The log has a line for it, without the token or the email.
    const logged = first.lines();
    expect(logged).toEqual([
      expect.objectContaining({ message: 'first administrator invited' }),
    ]);
    expect(JSON.stringify(logged)).not.toContain(token);
    expect(JSON.stringify(logged)).not.toContain('ada@example.test');

    // Again before anyone joined: a new link, and the first stops working.
    const second = startBuiltApp(environment, 'start-platform.js', command);
    expect(await second.ended).toBe(0);
    const invites = await scratch.client.query(
      'select revoked_at is not null as revoked from core.staff_invites order by created_at',
    );
    expect(invites.rows).toEqual([{ revoked: true }, { revoked: false }]);
    const trail = await scratch.client.query(
      'select actor_type, entity_type from core.platform_audit_events order by sequence',
    );
    expect(trail.rows).toEqual([
      { actor_type: 'system', entity_type: 'platform.staff_invite' },
      { actor_type: 'system', entity_type: 'platform.staff_invite' },
    ]);

    // Once there is staff, it refuses.
    await scratch.client.query(
      `insert into core.staff_members (id, email, name, role_id, status, password_hash, created_at)
       select '019400e0-0000-7000-8000-0000000000a1', 'bea@example.test', 'Bea Example', id, 'active', 'test-hash', now()
         from core.staff_roles where key = 'hk_admin'`,
    );
    const refused = startBuiltApp(environment, 'start-platform.js', command);
    expect(await refused.ended).toBe(1);
    expect(refused.output()).toContain('STAFF_ALREADY_STARTED');
  }, 120_000);
});
