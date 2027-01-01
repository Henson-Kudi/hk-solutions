import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { ConfigError } from '@hk/platform/config';
import { readCoreConfig, secretBytes } from './config';

// Invented for this file. Neither may show in an error.
const PASSWORD = 'spec-only-not-a-real-password';
const SECRET = randomBytes(32).toString('base64');

const KEY = {
  kty: 'EC',
  crv: 'P-256',
  kid: 'gateway-1',
  x: 'f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU',
  y: 'x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0',
};

/** A step-up signing key made for this run (ADR 0086). It may not show in an error either. */
const STEP_UP_KEY = JSON.stringify({
  ...generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({
    format: 'jwk',
  }),
  kid: 'step-up-1',
});

/** Keys to seal authenticator secrets with, made for this run (ADR 0087). Never in an error. */
const TOTP_KEY_MATERIAL = randomBytes(32).toString('base64');
const TOTP_KEY = `totp-1:${TOTP_KEY_MATERIAL}`;

/** The key request fingerprints are made with, for this run (ADR 0089). Never in an error. */
const FINGERPRINT_KEY = randomBytes(32).toString('base64');
const REGISTRATION_KEY = randomBytes(32).toString('base64');

const complete = {
  DATABASE_URL: `postgres://hk_core_app:${PASSWORD}@db.internal:5432/hk`,
  IDENTITY_OTP_SECRET: SECRET,
  INTERNAL_AUTH_TRUSTED_KEYS: JSON.stringify({ gateway: [KEY] }),
  IDENTITY_STEP_UP_SIGNING_KEY: STEP_UP_KEY,
  IDENTITY_TOTP_KEY: TOTP_KEY,
  REQUEST_FINGERPRINT_KEY: FINGERPRINT_KEY,
  REGISTRATION_INDEX_KEY: REGISTRATION_KEY,
  BILLING_PRICE_MOVE_NOTICE_DAYS: '30',
  BILLING_RENEWAL_LEAD_DAYS: '7',
  BILLING_CHARGE_VALID_DAYS: '7',
  BILLING_EXPIRY_MARGIN_HOURS: '48',
  INVITE_LINK_BASE: 'https://app.example.com/invite',
  RECOVERY_LINK_BASE: 'https://app.example.com/recovery',
  IDENTIFIER_CHANGE_LINK_BASE: 'https://app.example.com/identifier-change',
  STAFF_INVITE_LINK_BASE: 'https://admin.example.com/join',
};

const issuesOf = (
  environment: Record<string, string | undefined>,
): ConfigError['issues'] => {
  try {
    readCoreConfig(environment);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    const text = `${(error as ConfigError).message} ${JSON.stringify((error as ConfigError).issues)}`;
    expect(text).not.toContain(PASSWORD);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain(JSON.parse(STEP_UP_KEY).d);
    expect(text).not.toContain(TOTP_KEY_MATERIAL);
    return (error as ConfigError).issues;
  }
  throw new Error('The configuration was accepted.');
};

const keysOf = (environment: Record<string, string | undefined>): string[] =>
  issuesOf(environment)
    .map((issue) => issue.key)
    .sort();

describe("core's configuration", () => {
  it('is read from the environment', () => {
    const config = readCoreConfig(complete);

    expect(config.DATABASE_URL).toBe(complete.DATABASE_URL);
    expect(config.INTERNAL_AUTH_TRUSTED_KEYS).toEqual({ gateway: [KEY] });
    expect(config.BILLING_PRICE_MOVE_NOTICE_DAYS).toBe(30);
    expect(config.BILLING_RENEWAL_LEAD_DAYS).toBe(7);
    expect(config.BILLING_CHARGE_VALID_DAYS).toBe(7);
    // What every service has.
    expect(config.PORT).toBe(3000);
    expect(config.LOG_LEVEL).toBe('info');
    expect(config.APP_NAME).toBe('HK');
  });

  it('gives the key of the one-time codes back as the bytes it was', () => {
    const bytes = randomBytes(48);

    const config = readCoreConfig({
      ...complete,
      IDENTITY_OTP_SECRET: bytes.toString('base64'),
    });

    expect(Buffer.from(secretBytes(config.IDENTITY_OTP_SECRET))).toEqual(bytes);
  });

  it('sends no email unless an SMTP server is set, and then requires encryption', () => {
    const none = readCoreConfig(complete);
    expect(none.SMTP_URL).toBeUndefined();

    const set = readCoreConfig({
      ...complete,
      SMTP_URL: `smtps://hk:${PASSWORD}@mail.internal:465`,
      EMAIL_FROM: 'HK <no-reply@example.com>',
    });
    expect(set.SMTP_REQUIRE_TLS).toBe(true);
    expect(
      readCoreConfig({
        ...complete,
        SMTP_URL: 'smtp://mailpit:1025',
        SMTP_REQUIRE_TLS: 'false',
        EMAIL_FROM: 'HK <no-reply@example.com>',
      }).SMTP_REQUIRE_TLS,
    ).toBe(false);
  });

  it('makes PDFs only where a Gotenberg is set, over HTTP', () => {
    expect(readCoreConfig(complete).GOTENBERG_URL).toBeUndefined();
    expect(
      readCoreConfig({ ...complete, GOTENBERG_URL: 'http://gotenberg:3000' })
        .GOTENBERG_URL,
    ).toBe('http://gotenberg:3000');
    expect(
      keysOf({ ...complete, GOTENBERG_URL: 'ftp://gotenberg:3000' }),
    ).toEqual(['GOTENBERG_URL']);
  });

  it('stores files only where a bucket and its region are set together, with both keys or neither', () => {
    expect(readCoreConfig(complete).S3_BUCKET).toBeUndefined();
    const store = {
      ...complete,
      S3_BUCKET: 'hk-files',
      S3_REGION: 'eu-north-1',
    };
    expect(readCoreConfig(store).S3_BUCKET).toBe('hk-files');
    expect(keysOf({ ...complete, S3_BUCKET: 'hk-files' })).toEqual([
      'S3_REGION',
    ]);
    expect(keysOf({ ...complete, S3_REGION: 'eu-north-1' })).toEqual([
      'S3_REGION',
    ]);
    expect(keysOf({ ...store, S3_ACCESS_KEY_ID: 'local' })).toEqual([
      'S3_SECRET_ACCESS_KEY',
    ]);
    expect(keysOf({ ...store, S3_ENDPOINT: 'ftp://store:9090' })).toEqual([
      'S3_ENDPOINT',
    ]);
  });

  it('needs who email is from when it sends email, and an SMTP URL, without repeating it', () => {
    expect(
      keysOf({
        ...complete,
        SMTP_URL: `smtps://hk:${PASSWORD}@mail.internal:465`,
      }),
    ).toEqual(['EMAIL_FROM']);
    expect(
      keysOf({
        ...complete,
        SMTP_URL: `https://hk:${PASSWORD}@mail.internal`,
        EMAIL_FROM: 'HK <no-reply@example.com>',
      }),
    ).toEqual(['SMTP_URL']);
  });

  it('names everything that is missing at once', () => {
    expect(keysOf({})).toEqual([
      'BILLING_CHARGE_VALID_DAYS',
      'BILLING_EXPIRY_MARGIN_HOURS',
      'BILLING_PRICE_MOVE_NOTICE_DAYS',
      'BILLING_RENEWAL_LEAD_DAYS',
      'DATABASE_URL',
      'IDENTIFIER_CHANGE_LINK_BASE',
      'IDENTITY_OTP_SECRET',
      'IDENTITY_STEP_UP_SIGNING_KEY',
      'IDENTITY_TOTP_KEY',
      'INTERNAL_AUTH_TRUSTED_KEYS',
      'INVITE_LINK_BASE',
      'RECOVERY_LINK_BASE',
      'REGISTRATION_INDEX_KEY',
      'REQUEST_FINGERPRINT_KEY',
      'STAFF_INVITE_LINK_BASE',
    ]);
  });

  it('takes a key of at least 32 bytes for the registration index, and never shows it (ADR 0141)', () => {
    expect(readCoreConfig(complete).REGISTRATION_INDEX_KEY).toBe(
      REGISTRATION_KEY,
    );
    const short = randomBytes(31).toString('base64');
    for (const value of [short, 'not base64!']) {
      const issues = issuesOf({ ...complete, REGISTRATION_INDEX_KEY: value });
      expect(issues.map((issue) => issue.key)).toEqual([
        'REGISTRATION_INDEX_KEY',
      ]);
      expect(JSON.stringify(issues)).toContain('at least 32 bytes');
      expect(JSON.stringify(issues)).not.toContain(short);
    }
  });

  it('takes a key of at least 32 bytes for request fingerprints, and never shows it (ADR 0089)', () => {
    expect(readCoreConfig(complete).REQUEST_FINGERPRINT_KEY).toBe(
      FINGERPRINT_KEY,
    );
    const short = randomBytes(31).toString('base64');
    for (const value of [short, 'not base64!']) {
      const issues = issuesOf({ ...complete, REQUEST_FINGERPRINT_KEY: value });
      expect(issues.map((issue) => issue.key)).toEqual([
        'REQUEST_FINGERPRINT_KEY',
      ]);
      expect(JSON.stringify(issues)).toContain('at least 32 bytes');
      expect(JSON.stringify(issues)).not.toContain(short);
    }
  });

  it('takes a private P-256 key to sign step-up tokens with, and nothing less (ADR 0086)', () => {
    expect(readCoreConfig(complete).IDENTITY_STEP_UP_SIGNING_KEY).toEqual(
      JSON.parse(STEP_UP_KEY),
    );
    const publicHalf = { ...JSON.parse(STEP_UP_KEY), d: undefined };
    for (const value of [
      'not json',
      JSON.stringify(publicHalf),
      JSON.stringify({ ...JSON.parse(STEP_UP_KEY), kid: undefined }),
      JSON.stringify({ ...JSON.parse(STEP_UP_KEY), crv: 'P-384' }),
    ]) {
      // The setting, or the part of it that is wrong: "….d".
      expect(
        keysOf({ ...complete, IDENTITY_STEP_UP_SIGNING_KEY: value }).map(
          (key) => key.split('.')[0],
        ),
      ).toEqual(['IDENTITY_STEP_UP_SIGNING_KEY']);
    }
  });

  it('takes keys of 32 bytes to seal authenticator secrets with, and says what is wrong without showing them (ADR 0087)', () => {
    const second = `totp-0:${randomBytes(32).toString('base64')}`;
    expect(
      readCoreConfig({
        ...complete,
        IDENTITY_TOTP_KEY: `${TOTP_KEY},${second}`,
      }).IDENTITY_TOTP_KEY,
    ).toBe(`${TOTP_KEY},${second}`);
    const short = randomBytes(16).toString('base64');
    for (const [value, said] of [
      [TOTP_KEY_MATERIAL, 'id:base64'],
      [`totp-1:${short}`, 'must be 32 bytes'],
      [`${TOTP_KEY},${TOTP_KEY}`, 'same id'],
    ] as const) {
      const issues = issuesOf({ ...complete, IDENTITY_TOTP_KEY: value });
      expect(issues.map((issue) => issue.key)).toEqual(['IDENTITY_TOTP_KEY']);
      expect(JSON.stringify(issues)).toContain(said);
      expect(JSON.stringify(issues)).not.toContain(short);
    }
  });

  it('takes the page an invite link opens, to put the token after "#" (ADR 0084)', () => {
    expect(readCoreConfig(complete).INVITE_LINK_BASE).toBe(
      'https://app.example.com/invite',
    );
    for (const value of [
      'https://app.example.com/invite#',
      'https://app.example.com/invite?from=mail',
      'ftp://app.example.com/invite',
      'not a link',
    ]) {
      expect(keysOf({ ...complete, INVITE_LINK_BASE: value })).toEqual([
        'INVITE_LINK_BASE',
      ]);
    }
  });

  it('takes the page a recovery cancel link opens, to put the token after "#" (ADR 0090)', () => {
    expect(readCoreConfig(complete).RECOVERY_LINK_BASE).toBe(
      'https://app.example.com/recovery',
    );
    for (const value of [
      'https://app.example.com/recovery#',
      'https://app.example.com/recovery?from=mail',
      'not a link',
    ]) {
      expect(keysOf({ ...complete, RECOVERY_LINK_BASE: value })).toEqual([
        'RECOVERY_LINK_BASE',
      ]);
    }
  });

  it('takes the page a phone number or email change cancel link opens, to put the token after "#" (ADR 0092)', () => {
    expect(readCoreConfig(complete).IDENTIFIER_CHANGE_LINK_BASE).toBe(
      'https://app.example.com/identifier-change',
    );
    for (const value of [
      'https://app.example.com/identifier-change#',
      'https://app.example.com/identifier-change?from=mail',
      'not a link',
    ]) {
      expect(
        keysOf({ ...complete, IDENTIFIER_CHANGE_LINK_BASE: value }),
      ).toEqual(['IDENTIFIER_CHANGE_LINK_BASE']);
    }
  });

  it('takes the page a member of HK’s staff opens to join, to put the token after "#" (ADR 0120)', () => {
    expect(readCoreConfig(complete).STAFF_INVITE_LINK_BASE).toBe(
      'https://admin.example.com/join',
    );
    for (const value of [
      'https://admin.example.com/join#',
      'https://admin.example.com/join?from=mail',
      'not a link',
    ]) {
      expect(keysOf({ ...complete, STAFF_INVITE_LINK_BASE: value })).toEqual([
        'STAFF_INVITE_LINK_BASE',
      ]);
    }
  });

  it('takes the passkey domain and its origins together, or neither (ADR 0085)', () => {
    expect(readCoreConfig(complete).PASSKEY_RP_ID).toBeUndefined();
    const both = readCoreConfig({
      ...complete,
      PASSKEY_RP_ID: 'example.com',
      PASSKEY_ORIGINS: 'https://app.example.com,https://example.com',
    });
    expect(both.PASSKEY_ORIGINS).toEqual([
      'https://app.example.com',
      'https://example.com',
    ]);
    expect(keysOf({ ...complete, PASSKEY_RP_ID: 'example.com' })).toEqual([
      'PASSKEY_ORIGINS',
    ]);
    expect(
      keysOf({ ...complete, PASSKEY_ORIGINS: 'https://app.example.com' }),
    ).toEqual(['PASSKEY_ORIGINS']);
  });

  it('has no default for what HK charges and when', () => {
    expect(
      keysOf({ ...complete, BILLING_RENEWAL_LEAD_DAYS: undefined }),
    ).toEqual(['BILLING_RENEWAL_LEAD_DAYS']);
  });

  it.each(['-1', '7.5', 'a week', '367'])(
    'refuses %j as a number of days',
    (value) => {
      expect(keysOf({ ...complete, BILLING_CHARGE_VALID_DAYS: value })).toEqual(
        ['BILLING_CHARGE_VALID_DAYS'],
      );
    },
  );

  it.each(['-1', '1.5', 'two days', '721'])(
    'refuses %j as a number of hours',
    (value) => {
      expect(
        keysOf({ ...complete, BILLING_EXPIRY_MARGIN_HOURS: value }),
      ).toEqual(['BILLING_EXPIRY_MARGIN_HOURS']);
    },
  );

  it('takes no days at all as a setting', () => {
    expect(
      readCoreConfig({ ...complete, BILLING_PRICE_MOVE_NOTICE_DAYS: '0' })
        .BILLING_PRICE_MOVE_NOTICE_DAYS,
    ).toBe(0);
  });

  it('refuses a key for one-time codes that is too short, without repeating it', () => {
    const short = randomBytes(31).toString('base64');

    const issues = issuesOf({ ...complete, IDENTITY_OTP_SECRET: short });

    expect(issues.map((issue) => issue.key)).toEqual(['IDENTITY_OTP_SECRET']);
    expect(JSON.stringify(issues)).not.toContain(short);
  });

  it('takes a key of exactly 32 bytes', () => {
    expect(() =>
      readCoreConfig({
        ...complete,
        IDENTITY_OTP_SECRET: randomBytes(32).toString('base64'),
      }),
    ).not.toThrow();
  });

  it.each(['not base64 !!', 'a secret with spaces', '%%%%'])(
    'refuses %j as a key: it is not base64',
    (value) => {
      expect(keysOf({ ...complete, IDENTITY_OTP_SECRET: value })).toEqual([
        'IDENTITY_OTP_SECRET',
      ]);
    },
  );

  it('refuses text that only looks long enough when what is not base64 is skipped', () => {
    // Node reads base64 leniently: it would find 48 bytes in this.
    const padded = `${randomBytes(48).toString('base64')} !!`;

    expect(keysOf({ ...complete, IDENTITY_OTP_SECRET: padded })).toEqual([
      'IDENTITY_OTP_SECRET',
    ]);
  });

  it('refuses a database URL that is not PostgreSQL, without repeating it', () => {
    expect(
      keysOf({
        ...complete,
        DATABASE_URL: `mysql://root:${PASSWORD}@db.internal/hk`,
      }),
    ).toEqual(['DATABASE_URL']);
  });

  it.each([
    ['text that is not JSON', '{gateway'],
    ['a list', JSON.stringify([KEY])],
    ['a service with no key', JSON.stringify({ gateway: [] })],
    ['a key with no id', JSON.stringify({ gateway: [{ ...KEY, kid: '' }] })],
    ['a key that is not an object', JSON.stringify({ gateway: ['a key'] })],
    ['keys that are not a list', JSON.stringify({ gateway: KEY })],
  ])('refuses %s as the trusted keys', (_case, value) => {
    const keys = keysOf({ ...complete, INTERNAL_AUTH_TRUSTED_KEYS: value });

    // The issue says where in the value: a service's name, a position.
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^INTERNAL_AUTH_TRUSTED_KEYS(\.|$)/);
  });

  it('takes the keys of several services, and several keys of one', () => {
    const second = { ...KEY, kid: 'gateway-2' };

    const config = readCoreConfig({
      ...complete,
      INTERNAL_AUTH_TRUSTED_KEYS: JSON.stringify({
        gateway: [KEY, second],
        sales: [{ ...KEY, kid: 'sales-1' }],
      }),
    });

    expect(Object.keys(config.INTERNAL_AUTH_TRUSTED_KEYS).sort()).toEqual([
      'gateway',
      'sales',
    ]);
    expect(config.INTERNAL_AUTH_TRUSTED_KEYS['gateway']).toHaveLength(2);
  });
});
