import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { packagesMissingFrom, readBuiltApp } from './built-app';

describe('reading a built app', () => {
  let directory: string;

  const built = (
    imports: { path: string; external?: boolean }[],
    dependencies: Record<string, string> | undefined,
    lockfile = true,
  ): void => {
    writeFileSync(
      join(directory, 'meta.json'),
      JSON.stringify({
        inputs: {
          'libs/platform/db/src/index.ts': {},
          'apps/thing/src/main.ts': {},
        },
        outputs: {
          'dist/apps/thing/main.js': { imports },
          'dist/apps/thing/main.js.map': { imports: [] },
        },
      }),
    );
    writeFileSync(
      join(directory, 'package.json'),
      JSON.stringify(dependencies === undefined ? {} : { dependencies }),
    );
    if (lockfile) {
      writeFileSync(join(directory, 'pnpm-lock.yaml'), 'lockfileVersion: 9');
    }
  };

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'hk-built-app-spec-'));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('lists the packages the app loads, each once, by its package name', () => {
    built(
      [
        { path: 'pg', external: true },
        { path: 'drizzle-orm/pg-core', external: true },
        { path: 'drizzle-orm/node-postgres', external: true },
        { path: '@nestjs/common', external: true },
        { path: '@nestjs/common/constants', external: true },
      ],
      { pg: '8.23.1' },
    );

    expect(readBuiltApp(directory).packagesLoaded).toEqual([
      '@nestjs/common',
      'drizzle-orm',
      'pg',
    ]);
  });

  it('leaves out what Node has built in, and what was put into the file', () => {
    built(
      [
        { path: 'node:fs', external: true },
        { path: 'path', external: true },
        { path: 'fs/promises', external: true },
        { path: 'libs/platform/db/src/index.ts' },
        { path: 'zod', external: false },
        { path: 'pino', external: true },
      ],
      {},
    );

    expect(readBuiltApp(directory).packagesLoaded).toEqual(['pino']);
  });

  it('lists the files of ours that went in', () => {
    built([], {});

    expect(readBuiltApp(directory).sourceFiles).toEqual([
      'apps/thing/src/main.ts',
      'libs/platform/db/src/index.ts',
    ]);
  });

  it('reads the packages the image will install', () => {
    built([], { pg: '8.23.1', pino: '10.4.0' });

    expect(readBuiltApp(directory).packagesListed).toEqual({
      pg: '8.23.1',
      pino: '10.4.0',
    });
  });

  it('says whether there is a lockfile', () => {
    built([], {}, false);
    expect(readBuiltApp(directory).hasLockfile).toBe(false);

    built([], {}, true);
    expect(readBuiltApp(directory).hasLockfile).toBe(true);
  });

  it('names a package the app loads and the image would not have', () => {
    built(
      [
        { path: 'pg', external: true },
        { path: 'pino', external: true },
        { path: '@nestjs/core', external: true },
      ],
      { pg: '8.23.1' },
    );

    expect(packagesMissingFrom(readBuiltApp(directory))).toEqual([
      '@nestjs/core',
      'pino',
    ]);
  });

  it('names every package when the build listed none', () => {
    built([{ path: 'pg', external: true }], undefined);

    expect(packagesMissingFrom(readBuiltApp(directory))).toEqual(['pg']);
  });

  it('names nothing when the list is longer than what is loaded', () => {
    built([{ path: 'pg', external: true }], { pg: '8.23.1', ioredis: '6.1.0' });

    expect(packagesMissingFrom(readBuiltApp(directory))).toEqual([]);
  });
});
