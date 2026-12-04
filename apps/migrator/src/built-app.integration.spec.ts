import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join } from 'node:path';
import {
  createScratchDatabase,
  postgresTestUrl,
  type ScratchDatabase,
} from '@hk/platform/testing';

/**
 * The migrator as it is shipped: the built app, run as a process.
 *
 * The other specs test its parts from the source. This one is about what
 * only the build can get wrong: a migration that was not copied, a package
 * the image will not have, an exit code, a log line lost when the process
 * ends. The `test` target builds the app first.
 *
 * The runs against PostgreSQL need HK_TEST_DATABASE_URL. They connect as
 * the superuser, because no role of the bootstrap file has a password
 * there; logging in as the migrator is tested with Compose.
 */
const BUILT = join(__dirname, '../../../dist/apps/migrator');
// By its path, not through @hk/core/schema: see lib/services.spec.ts.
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
    // Run it through nx (nx test migrator), which builds first.
    expect(existsSync(join(BUILT, 'main.js'))).toBe(true);
  });
});

interface Finished {
  code: number | null;
  /** Each line the app wrote to stdout, parsed. */
  lines: Record<string, unknown>[];
  /** Everything it wrote, to either stream, as text. */
  output: string;
}

const runBuiltApp = (
  environment: Record<string, string>,
  args: string[] = [],
): Promise<Finished> =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(BUILT, 'main.js'), ...args], {
      // Nothing of the test's own environment, so the app is configured by
      // what is given here and nothing else.
      env: { PATH: process.env['PATH'] ?? '', ...environment },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.on('error', reject);
    child.on('close', (code) => {
      const lines = stdout
        .split('\n')
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      resolve({ code, lines, output: stdout + stderr });
    });
  });

describe('the built migrator', () => {
  it('carries every migration of core, unchanged', () => {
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
    // In the image only the packages of this package.json are installed. On
    // a developer's machine every package of the repository is in reach, so
    // a missing one would go unseen until the container starts.
    const meta = JSON.parse(readFileSync(join(BUILT, 'meta.json'), 'utf8')) as {
      outputs: Record<
        string,
        { imports: { path: string; external?: boolean }[] }
      >;
    };
    const manifest = JSON.parse(
      readFileSync(join(BUILT, 'package.json'), 'utf8'),
    ) as { dependencies: Record<string, string> };

    const packageOf = (path: string): string =>
      path
        .split('/')
        .slice(0, path.startsWith('@') ? 2 : 1)
        .join('/');
    const loaded = new Set<string>();
    for (const output of Object.values(meta.outputs)) {
      for (const imported of output.imports) {
        const builtin =
          imported.path.startsWith('node:') ||
          builtinModules.includes(imported.path);
        if (imported.external === true && !builtin) {
          loaded.add(packageOf(imported.path));
        }
      }
    }

    expect([...loaded].sort()).toEqual(
      expect.arrayContaining(['pg', 'pino', 'zod']),
    );
    for (const name of loaded) {
      expect(manifest.dependencies).toHaveProperty([name]);
    }
    for (const version of Object.values(manifest.dependencies)) {
      expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    }
    expect(existsSync(join(BUILT, 'pnpm-lock.yaml'))).toBe(true);
  });

  it('has none of the code of core in it', () => {
    // It runs as the owner of every table, so it carries as little as it can.
    const meta = JSON.parse(readFileSync(join(BUILT, 'meta.json'), 'utf8')) as {
      inputs: Record<string, unknown>;
    };

    const fromServices = Object.keys(meta.inputs).filter((path) =>
      /^libs\/(core|products|country-packs|contracts)\//.test(path),
    );
    expect(fromServices).toEqual([]);
  });

  it('ends with 1, and one line saying why, when it is not configured', async () => {
    const finished = await runBuiltApp({});

    expect(finished.code).toBe(1);
    expect(finished.lines).toEqual([
      expect.objectContaining({
        level: 'error',
        service: 'migrator',
        message: 'configuration is invalid',
      }),
    ]);
  }, 30_000);
});

describeWithPostgres('the built migrator on PostgreSQL', () => {
  let scratch: ScratchDatabase;
  const BOOTSTRAP = readFileSync(
    join(__dirname, '../../../deploy/sql/bootstrap.sql'),
    'utf8',
  );

  beforeAll(async () => {
    scratch = await createScratchDatabase({
      adminUrl: adminUrl as string,
      prefix: 'migrator_built',
      setup: BOOTSTRAP,
    });
  }, 120_000);

  afterAll(async () => {
    await scratch?.drop();
    // Dropping a database is slow when the server is busy with other suites.
  }, 120_000);

  const history = async (): Promise<string[]> =>
    (
      await scratch.client.query<{ name: string }>(
        'select name from core.__migrations order by name',
      )
    ).rows.map((row) => row.name);

  it('migrates core, says so in its log, and ends with 0', async () => {
    const finished = await runBuiltApp({
      DATABASE_URL: scratch.url,
      HK_SERVICES: 'core',
    });

    expect(finished.output).not.toContain(new URL(scratch.url).password);
    expect(finished.code).toBe(0);
    const messages = finished.lines.map((line) => line['message']);
    expect(messages[0]).toBe('migration applied');
    expect(finished.lines[0]).toMatchObject({
      level: 'info',
      service: 'migrator',
      schema: 'core',
      migration: '0001_initial',
    });
    // The last lines are written as the process ends: they must not be lost.
    expect(messages.slice(-2)).toEqual(['service migrated', 'migrations done']);
    expect(finished.lines.at(-1)).toMatchObject({ services: ['core'] });
    expect(finished.lines.at(-2)).toMatchObject({ schema: 'core' });
    // Every line says which app wrote it.
    expect(new Set(finished.lines.map((line) => line['service']))).toEqual(
      new Set(['migrator']),
    );

    expect((await history())[0]).toBe('0001_initial');
    const owners = await scratch.client.query<{ owner: string }>(
      "select distinct tableowner as owner from pg_tables where schemaname = 'core'",
    );
    expect(owners.rows).toEqual([{ owner: 'hk_core_owner' }]);
  }, 120_000);

  it('run again, applies nothing and ends with 0', async () => {
    const before = await history();

    const finished = await runBuiltApp({ DATABASE_URL: scratch.url }, [
      '--services',
      'core',
    ]);

    expect(finished.code).toBe(0);
    expect(finished.lines.map((line) => line['message'])).toEqual([
      'service migrated',
      'migrations done',
    ]);
    expect(finished.lines[0]).toMatchObject({ applied: 0 });
    expect(await history()).toEqual(before);
  }, 60_000);

  it('ends with 1 when the password is wrong, and repeats no part of the URL', async () => {
    const wrong = new URL(scratch.url);
    // Invented for this test.
    wrong.password = 'spec-only-wrong-password';

    const finished = await runBuiltApp({
      DATABASE_URL: wrong.toString(),
      HK_SERVICES: 'core',
    });

    expect(finished.code).toBe(1);
    expect(finished.lines).toEqual([
      expect.objectContaining({
        level: 'error',
        message: 'migrations failed',
      }),
    ]);
    expect(finished.output).not.toContain('spec-only-wrong-password');
    expect(finished.output).not.toContain(wrong.host);
  }, 60_000);

  it('ends with 1 for a service it has no migrations for', async () => {
    const finished = await runBuiltApp({
      DATABASE_URL: scratch.url,
      HK_SERVICES: 'core,payroll',
    });

    expect(finished.code).toBe(1);
    expect(finished.lines).toEqual([
      expect.objectContaining({ message: 'configuration is invalid' }),
    ]);
  }, 60_000);
});
