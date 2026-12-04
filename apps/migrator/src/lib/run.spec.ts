import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createMemoryLogger,
  type LogLevel,
  type MemoryLogger,
} from '@hk/platform/logger';
import { EXIT_FAILED, run } from './run';

/**
 * What a run does before it has a database, and when it cannot reach one.
 * Runs that migrate are in migrate-services.integration.spec.ts and, for
 * the built app, in built-app.integration.spec.ts.
 */

// Invented for this file. It must never show in a log line.
const PASSWORD = 'spec-only-not-a-real-password';
// Port 1 is never a PostgreSQL: the connection is refused at once.
const UNREACHABLE = `postgres://hk_migrator:${PASSWORD}@127.0.0.1:1/hk`;

describe('a run of the migrator', () => {
  let root: string;
  let memory: MemoryLogger;
  let levels: (LogLevel | undefined)[];

  const start = (
    environment: Record<string, string>,
    args: string[] = [],
    migrationsRoot = root,
  ): Promise<number> =>
    run({
      environment,
      args,
      migrationsRoot,
      createLogger: (level) => {
        levels.push(level);
        return memory.logger;
      },
    });

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'hk-migrator-spec-'));
    await mkdir(join(root, 'core'));
    memory = createMemoryLogger();
    levels = [];
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('ends with 1 and names what is wrong with its configuration', async () => {
    const code = await start({
      DATABASE_URL: `mysql://root:${PASSWORD}@db/hk`,
    });

    expect(code).toBe(EXIT_FAILED);
    expect(memory.entries).toEqual([
      expect.objectContaining({
        level: 'error',
        message: 'configuration is invalid',
        issues: [
          expect.objectContaining({ key: 'DATABASE_URL' }),
          expect.objectContaining({ key: 'HK_SERVICES' }),
        ],
      }),
    ]);
    expect(memory.text()).not.toContain(PASSWORD);
  });

  it('ends with 1 for a service it has no migrations for, before it connects', async () => {
    const code = await start({
      DATABASE_URL: UNREACHABLE,
      HK_SERVICES: 'core,payroll',
    });

    expect(code).toBe(EXIT_FAILED);
    // One line, and it is about the name: no connection was tried.
    expect(memory.entries).toEqual([
      expect.objectContaining({
        level: 'error',
        message: 'configuration is invalid',
        issues: [
          {
            key: 'HK_SERVICES',
            message:
              'names a service this migrator has no migrations for; it has: core',
          },
        ],
      }),
    ]);
  });

  it('ends with 1 when it was built without migrations', async () => {
    const code = await start(
      { DATABASE_URL: UNREACHABLE, HK_SERVICES: 'core' },
      [],
      join(root, 'not-there'),
    );

    expect(code).toBe(EXIT_FAILED);
    expect(memory.entries).toEqual([
      expect.objectContaining({
        level: 'error',
        message: 'migrations failed',
        err: expect.objectContaining({ code: 'ENOENT' }),
      }),
    ]);
  });

  it('ends with 1 when the database cannot be reached, and keeps the URL out of the log', async () => {
    const code = await start({
      DATABASE_URL: UNREACHABLE,
      HK_SERVICES: 'core',
    });

    expect(code).toBe(EXIT_FAILED);
    expect(memory.entries).toEqual([
      expect.objectContaining({
        level: 'error',
        message: 'migrations failed',
        err: expect.objectContaining({ code: 'ECONNREFUSED' }),
      }),
    ]);
    expect(memory.text()).not.toContain(PASSWORD);
    expect(memory.text()).not.toContain('hk_migrator:');
  });

  it('logs at the level it is configured with', async () => {
    await start({
      DATABASE_URL: UNREACHABLE,
      HK_SERVICES: 'core',
      LOG_LEVEL: 'warn',
    });

    // First the logger it starts with, then the configured one.
    expect(levels).toEqual([undefined, 'warn']);
  });

  it('takes the services from the command line', async () => {
    const code = await start(
      { DATABASE_URL: UNREACHABLE, HK_SERVICES: 'core' },
      ['--services', 'payroll'],
    );

    expect(code).toBe(EXIT_FAILED);
    expect(memory.entries[0]).toEqual(
      expect.objectContaining({ message: 'configuration is invalid' }),
    );
  });
});
