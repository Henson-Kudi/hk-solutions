import { ConfigError } from '@hk/platform/config';
import { readWorkerConfig } from './config';
import { settingsFrom } from './worker-parts';

// Invented for this file. It may not show in an error.
const PASSWORD = 'spec-only-not-a-real-password'; // gitleaks:allow (made up for the tests)

const complete = {
  DATABASE_URL: `postgres://hk_core_app:${PASSWORD}@db.internal:5432/hk`,
  REDIS_URL: `redis://:${PASSWORD}@redis.internal:6379`,
  S3_BUCKET: 'hk-files',
  S3_REGION: 'eu-north-1',
  AUDIT_HEADS_BUCKET: 'hk-audit-heads',
  BILLING_PRICE_MOVE_NOTICE_DAYS: '30',
  BILLING_RENEWAL_LEAD_DAYS: '7',
  BILLING_CHARGE_VALID_DAYS: '7',
  BILLING_EXPIRY_MARGIN_HOURS: '48',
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
    expect(keysOf({})).toEqual([
      'AUDIT_HEADS_BUCKET',
      'BILLING_CHARGE_VALID_DAYS',
      'BILLING_EXPIRY_MARGIN_HOURS',
      'BILLING_PRICE_MOVE_NOTICE_DAYS',
      'BILLING_RENEWAL_LEAD_DAYS',
      'DATABASE_URL',
      'REDIS_URL',
      'S3_BUCKET',
      'S3_REGION',
    ]);
  });

  it.each([
    ['DATABASE_URL', `mysql://hk:${PASSWORD}@db.internal/hk`],
    ['DATABASE_URL', 'not a url'],
    ['REDIS_URL', `http://:${PASSWORD}@redis.internal:6379`],
    ['REDIS_URL', 'redis.internal:6379'],
  ])('refuses %s=%s, without repeating it', (name, value) => {
    expect(keysOf({ ...complete, [name]: value })).toEqual([name]);
  });

  it('takes an object store at an endpoint, with a key pair', () => {
    const config = readWorkerConfig({
      ...complete,
      S3_ENDPOINT: 'http://objects.internal:9090',
      S3_ACCESS_KEY_ID: 'spec-key-id',
      S3_SECRET_ACCESS_KEY: PASSWORD,
    });

    expect(config).toMatchObject({
      S3_ENDPOINT: 'http://objects.internal:9090',
      S3_ACCESS_KEY_ID: 'spec-key-id',
      S3_SECRET_ACCESS_KEY: PASSWORD,
    });
  });

  it.each([
    ['S3_SECRET_ACCESS_KEY', { S3_ACCESS_KEY_ID: 'spec-key-id' }],
    ['S3_ACCESS_KEY_ID', { S3_SECRET_ACCESS_KEY: PASSWORD }],
    ['S3_ENDPOINT', { S3_ENDPOINT: 'objects.internal:9090' }],
    ['S3_ENDPOINT', { S3_ENDPOINT: 'ftp://objects.internal' }],
  ])(
    'refuses an object store missing or with a bad %s, without repeating it',
    (name, extra) => {
      expect(keysOf({ ...complete, ...extra })).toEqual([name]);
    },
  );

  it.each([
    ['BILLING_RENEWAL_LEAD_DAYS', '-1'],
    ['BILLING_CHARGE_VALID_DAYS', '7.5'],
    ['BILLING_PRICE_MOVE_NOTICE_DAYS', '367'],
    ['BILLING_EXPIRY_MARGIN_HOURS', 'two days'],
    ['BILLING_EXPIRY_MARGIN_HOURS', '721'],
  ])(
    'refuses %s=%s: HK’s billing settings are whole numbers',
    (name, value) => {
      expect(keysOf({ ...complete, [name]: value })).toEqual([name]);
    },
  );

  it('takes TLS to Redis', () => {
    const tls = `rediss://:${PASSWORD}@redis.internal:6380`;

    expect(readWorkerConfig({ ...complete, REDIS_URL: tls }).REDIS_URL).toBe(
      tls,
    );
  });

  it("becomes the settings of the parts: core's schema, a publish that may take 5 seconds, a cleanup every hour, an audit check every day and renewals every 15 minutes", () => {
    const migrations = [{ name: '0001_first', sql: 'select 1' }];

    expect(settingsFrom(readWorkerConfig(complete), migrations)).toEqual({
      databaseUrl: complete.DATABASE_URL,
      redisUrl: complete.REDIS_URL,
      schema: 'core',
      migrations,
      publishTimeoutMs: 5_000,
      schemaRetryMs: 5_000,
      cleanupIntervalMs: 60 * 60 * 1000,
      objectStore: { bucket: 'hk-files', region: 'eu-north-1' },
      auditCheck: {
        headsBucket: 'hk-audit-heads',
        intervalMs: 24 * 60 * 60 * 1000,
      },
      renewals: {
        billingSettings: {
          priceMoveNoticeDays: 30,
          renewalLeadDays: 7,
          chargeValidDays: 7,
          expiryMarginHours: 48,
        },
        intervalMs: 15 * 60 * 1000,
        batchSize: 100,
        leaseMs: 60 * 60 * 1000,
      },
    });
  });

  it('passes the endpoint and the key pair on when given', () => {
    const settings = settingsFrom(
      readWorkerConfig({
        ...complete,
        S3_ENDPOINT: 'http://objects.internal:9090',
        S3_ACCESS_KEY_ID: 'spec-key-id',
        S3_SECRET_ACCESS_KEY: PASSWORD,
      }),
      [],
    );

    expect(settings.objectStore).toEqual({
      bucket: 'hk-files',
      region: 'eu-north-1',
      endpoint: 'http://objects.internal:9090',
      accessKeyId: 'spec-key-id',
      secretAccessKey: PASSWORD,
    });
  });
});
