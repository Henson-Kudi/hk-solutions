import { ConfigError } from '@hk/platform/config';
import { readWorkerConfig } from './config';
import { settingsFrom } from './worker-parts';

// Invented for this file. It may not show in an error.
const PASSWORD = 'spec-only-not-a-real-password'; // gitleaks:allow (made up for the tests)

const complete = {
  DATABASE_URL: `postgres://hk_core_app:${PASSWORD}@db.internal:5432/hk`,
  REDIS_URL: `redis://:${PASSWORD}@redis.internal:6379`,
};

const keysOf = (environment: Record<string, string | undefined>): string[] => {
  try {
    readWorkerConfig(environment);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    const text = `${(error as ConfigError).message} ${JSON.stringify((error as ConfigError).issues)}`;
    expect(text).not.toContain(PASSWORD);
    return (error as ConfigError).issues.map((issue) => issue.key).sort();
  }
  throw new Error('The configuration was accepted.');
};

describe("the worker's configuration", () => {
  it('is read from the environment', () => {
    const config = readWorkerConfig(complete);

    expect(config.DATABASE_URL).toBe(complete.DATABASE_URL);
    expect(config.REDIS_URL).toBe(complete.REDIS_URL);
    // What every service has.
    expect(config.PORT).toBe(3000);
    expect(config.LOG_LEVEL).toBe('info');
  });

  it('names what is missing, and nothing else', () => {
    expect(keysOf({})).toEqual(['DATABASE_URL', 'REDIS_URL']);
  });

  it.each([
    ['DATABASE_URL', `mysql://hk:${PASSWORD}@db.internal/hk`],
    ['DATABASE_URL', 'not a url'],
    ['REDIS_URL', `http://:${PASSWORD}@redis.internal:6379`],
    ['REDIS_URL', 'redis.internal:6379'],
  ])('refuses %s=%s, without repeating it', (name, value) => {
    expect(keysOf({ ...complete, [name]: value })).toEqual([name]);
  });

  it('takes TLS to Redis', () => {
    const tls = `rediss://:${PASSWORD}@redis.internal:6380`;

    expect(readWorkerConfig({ ...complete, REDIS_URL: tls }).REDIS_URL).toBe(
      tls,
    );
  });

  it("becomes the settings of the parts: core's schema, a publish that may take 5 seconds, and a cleanup every hour", () => {
    const migrations = [{ name: '0001_first', sql: 'select 1' }];

    expect(settingsFrom(readWorkerConfig(complete), migrations)).toEqual({
      databaseUrl: complete.DATABASE_URL,
      redisUrl: complete.REDIS_URL,
      schema: 'core',
      migrations,
      publishTimeoutMs: 5_000,
      schemaRetryMs: 5_000,
      cleanupIntervalMs: 60 * 60 * 1000,
    });
  });
});
