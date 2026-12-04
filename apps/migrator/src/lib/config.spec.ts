import { ConfigError } from '@hk/platform/config';
import { readMigratorConfig } from './config';

// Invented for this file. It must never show in an error.
const PASSWORD = 'spec-only-not-a-real-password';
const URL = `postgres://hk_migrator:${PASSWORD}@db.internal:5432/hk`;

const issuesOf = (read: () => unknown): ConfigError['issues'] => {
  try {
    read();
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).message).not.toContain(PASSWORD);
    return (error as ConfigError).issues;
  }
  throw new Error('The configuration was accepted.');
};

describe("the migrator's configuration", () => {
  it('is read from the environment', () => {
    const config = readMigratorConfig(
      { DATABASE_URL: URL, HK_SERVICES: 'core, sales' },
      [],
    );

    expect(config.DATABASE_URL).toBe(URL);
    expect(config.HK_SERVICES).toEqual(['core', 'sales']);
    expect(config.LOG_LEVEL).toBe('info');
    expect(config.NODE_ENV).toBe('development');
  });

  it('takes the log level it is given', () => {
    const config = readMigratorConfig(
      { DATABASE_URL: URL, HK_SERVICES: 'core', LOG_LEVEL: 'debug' },
      [],
    );

    expect(config.LOG_LEVEL).toBe('debug');
  });

  it.each([[['--services', 'core']], [['--services=core']]])(
    'lets %j replace HK_SERVICES',
    (args) => {
      const config = readMigratorConfig(
        { DATABASE_URL: URL, HK_SERVICES: 'sales,inventory' },
        args,
      );

      expect(config.HK_SERVICES).toEqual(['core']);
    },
  );

  it('needs no HK_SERVICES when the services are on the command line', () => {
    const config = readMigratorConfig({ DATABASE_URL: URL }, [
      '--services',
      'core,sales',
    ]);

    expect(config.HK_SERVICES).toEqual(['core', 'sales']);
  });

  it('refuses to start without a database URL', () => {
    expect(
      issuesOf(() => readMigratorConfig({ HK_SERVICES: 'core' }, [])),
    ).toEqual([expect.objectContaining({ key: 'DATABASE_URL' })]);
  });

  it('refuses a URL that is not PostgreSQL, without repeating it', () => {
    const issues = issuesOf(() =>
      readMigratorConfig(
        {
          DATABASE_URL: `mysql://root:${PASSWORD}@db.internal/hk`,
          HK_SERVICES: 'core',
        },
        [],
      ),
    );

    expect(issues).toEqual([expect.objectContaining({ key: 'DATABASE_URL' })]);
    expect(JSON.stringify(issues)).not.toContain(PASSWORD);
  });

  it.each([
    ['no HK_SERVICES', {}],
    ['an empty HK_SERVICES', { HK_SERVICES: '' }],
    ['an HK_SERVICES of commas only', { HK_SERVICES: ' , ,' }],
  ])('refuses %s: there is no "everything"', (_case, services) => {
    expect(
      issuesOf(() =>
        readMigratorConfig({ DATABASE_URL: URL, ...services }, []),
      ),
    ).toEqual([expect.objectContaining({ key: 'HK_SERVICES' })]);
  });

  it('refuses an empty --services too', () => {
    expect(
      issuesOf(() =>
        readMigratorConfig({ DATABASE_URL: URL, HK_SERVICES: 'core' }, [
          '--services',
          '',
        ]),
      ),
    ).toEqual([expect.objectContaining({ key: 'HK_SERVICES' })]);
  });

  it.each([
    ['an option it does not know', ['--database-url', URL]],
    ['an option it does not know, with its value attached', [`--url=${URL}`]],
    ['a bare argument', [URL]],
    ['--services without a value', ['--services']],
  ])('refuses %s, without repeating it', (_case, args) => {
    const issues = issuesOf(() =>
      readMigratorConfig({ DATABASE_URL: URL, HK_SERVICES: 'core' }, args),
    );

    expect(issues).toEqual([
      { key: 'arguments', message: 'only --services <names> is understood' },
    ]);
  });

  it('names every bad variable at once', () => {
    const issues = issuesOf(() =>
      readMigratorConfig({ LOG_LEVEL: 'loud' }, []),
    );

    expect(issues.map((issue) => issue.key).sort()).toEqual([
      'DATABASE_URL',
      'HK_SERVICES',
      'LOG_LEVEL',
    ]);
  });
});
