import { ConfigError } from '@hk/platform/config';
import {
  generateEs256KeyPair,
  type PrivateJwk,
  type PublicJwk,
} from '@hk/platform/internal-auth';
import { readGatewayConfig } from './config';
import { settingsFrom } from './gateway-parts';

// Invented for this file. It must never show in an error.
const PASSWORD = 'spec-only-not-a-real-password';

describe("the gateway's configuration", () => {
  // Made for each run, and kept nowhere.
  let privateJwk: PrivateJwk;
  let publicJwk: PublicJwk;
  let complete: Record<string, string>;

  beforeAll(async () => {
    ({ privateJwk, publicJwk } = await generateEs256KeyPair('gateway-spec-1'));
    complete = {
      HK_SERVICE_URLS: JSON.stringify({ core: 'http://core:3000' }),
      INTERNAL_AUTH_SIGNING_KEY: JSON.stringify(privateJwk),
      REDIS_URL: 'redis://redis:6379',
      TRUSTED_PROXY_HOPS: '1',
    };
  });

  /** The variables a refusal names. It may repeat no secret. */
  const keysOf = (
    environment: Record<string, string | undefined>,
  ): string[] => {
    try {
      readGatewayConfig(environment);
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      const text = `${(error as ConfigError).message} ${JSON.stringify((error as ConfigError).issues)}`;
      expect(text).not.toContain(PASSWORD);
      expect(text).not.toContain(privateJwk.d);
      return (error as ConfigError).issues.map((issue) => issue.key).sort();
    }
    throw new Error('The configuration was accepted.');
  };

  const urls = (value: unknown): Record<string, string | undefined> => ({
    ...complete,
    HK_SERVICE_URLS: typeof value === 'string' ? value : JSON.stringify(value),
  });

  const key = (value: unknown): Record<string, string | undefined> => ({
    ...complete,
    INTERNAL_AUTH_SIGNING_KEY:
      typeof value === 'string' ? value : JSON.stringify(value),
  });

  it('is read from the environment', () => {
    const config = readGatewayConfig({
      ...complete,
      HK_SERVICE_URLS: JSON.stringify({
        core: 'http://core:3000',
        sales: 'https://sales.internal',
      }),
    });

    expect(config.HK_SERVICE_URLS).toEqual({
      core: 'http://core:3000',
      sales: 'https://sales.internal',
    });
    expect(config.INTERNAL_AUTH_SIGNING_KEY).toEqual(privateJwk);
    // What every service has.
    expect(config.PORT).toBe(3000);
    expect(config.LOG_LEVEL).toBe('info');
    expect(config.CORE_HEALTH_TIMEOUT).toBe(1500);
    expect(config.ADMISSION_TIMEOUT).toBe(3000);
    expect(config.UPSTREAM_TIMEOUT).toBe(30_000);
    expect(config.REDIS_URL).toBe('redis://redis:6379');
    expect(config.TRUSTED_PROXY_HOPS).toBe(1);
    expect(config.RATE_LIMIT_ADDRESS_PER_MINUTE).toBe(600);
    expect(config.RATE_LIMIT_PERSON_PER_MINUTE).toBe(300);
    // ADR 0079: to the routes that need no session, such as signing in.
    expect(config.RATE_LIMIT_PUBLIC_ADDRESS_PER_MINUTE).toBe(20);
  });

  it('refuses to start without knowing where the services are, or without its key', () => {
    expect(keysOf({})).toEqual([
      'HK_SERVICE_URLS',
      'INTERNAL_AUTH_SIGNING_KEY',
      'REDIS_URL',
      'TRUSTED_PROXY_HOPS',
    ]);
  });

  describe('where the services are', () => {
    it('refuses a list of services without core: nothing works without it', () => {
      expect(keysOf(urls({ sales: 'http://sales:3000' }))).toEqual([
        'HK_SERVICE_URLS',
      ]);
      expect(keysOf(urls({}))).toEqual(['HK_SERVICE_URLS']);
    });

    it.each([
      ['text that is not JSON', '{core'],
      ['a list', ['http://core:3000']],
      ['a URL that is not one', { core: 'core:3000' }],
      ['a URL that is not http', { core: 'postgres://core:5432/hk' }],
      ['a URL that is not text', { core: 3000 }],
      [
        'a service name that is not one',
        { core: 'http://core:3000', 'Sa les': 'http://x' },
      ],
    ])('refuses %s', (_case, value) => {
      const keys = keysOf(urls(value));

      expect(keys).toHaveLength(1);
      expect(keys[0]).toMatch(/^HK_SERVICE_URLS(\.|$)/);
    });

    it.each([
      ['a user and a password', `http://gateway:${PASSWORD}@core:3000`],
      ['a user alone', 'http://gateway@core:3000'],
      ['a password alone', `http://:${PASSWORD}@core:3000`],
    ])('refuses a URL with %s in it, without repeating it', (_case, url) => {
      // Such a URL ends up in logs and errors. A service is reached without one.
      const keys = keysOf(urls({ core: url }));

      expect(keys).toHaveLength(1);
      expect(keys[0]).toMatch(/^HK_SERVICE_URLS/);
    });
  });

  describe('the key it signs with', () => {
    it.each([
      ['text that is not JSON', () => '{kty'],
      ['a list', () => [privateJwk]],
      // What a service holds to check the gateway's tokens with.
      ['the public half', () => publicJwk],
      ['a key without an id', () => ({ ...privateJwk, kid: undefined })],
      ['a key with an empty id', () => ({ ...privateJwk, kid: '' })],
      ['a key of another kind', () => ({ ...privateJwk, kty: 'RSA' })],
      ['a key on another curve', () => ({ ...privateJwk, crv: 'P-384' })],
      ['a key with a part missing', () => ({ ...privateJwk, y: undefined })],
    ])('refuses %s, without repeating any of it', (_case, value) => {
      const keys = keysOf(key(value()));

      expect(keys).toHaveLength(1);
      expect(keys[0]).toMatch(/^INTERNAL_AUTH_SIGNING_KEY(\.|$)/);
    });
  });

  describe('rate limits', () => {
    it('has no default for the number of proxies in front: it is said, not assumed', () => {
      expect(keysOf({ ...complete, TRUSTED_PROXY_HOPS: undefined })).toEqual([
        'TRUSTED_PROXY_HOPS',
      ]);
      expect(
        readGatewayConfig({ ...complete, TRUSTED_PROXY_HOPS: '0' })
          .TRUSTED_PROXY_HOPS,
      ).toBe(0);
    });

    it.each([
      ['TRUSTED_PROXY_HOPS', '-1'],
      ['TRUSTED_PROXY_HOPS', '6'],
      ['TRUSTED_PROXY_HOPS', 'one'],
      ['RATE_LIMIT_ADDRESS_PER_MINUTE', '0'],
      ['RATE_LIMIT_PERSON_PER_MINUTE', '0'],
      ['RATE_LIMIT_PERSON_PER_MINUTE', 'many'],
      ['RATE_LIMIT_PUBLIC_ADDRESS_PER_MINUTE', '0'],
      ['RATE_LIMIT_PUBLIC_ADDRESS_PER_MINUTE', 'few'],
      ['REDIS_URL', 'http://redis:6379'],
      ['REDIS_URL', `redis//:${PASSWORD}@redis`],
    ])('refuses %s=%s, without repeating it', (name, value) => {
      expect(keysOf({ ...complete, [name]: value })).toEqual([name]);
    });

    it('takes the three limits', () => {
      const config = readGatewayConfig({
        ...complete,
        RATE_LIMIT_ADDRESS_PER_MINUTE: '1200',
        RATE_LIMIT_PERSON_PER_MINUTE: '120',
        RATE_LIMIT_PUBLIC_ADDRESS_PER_MINUTE: '30',
      });

      expect(config.RATE_LIMIT_ADDRESS_PER_MINUTE).toBe(1200);
      expect(config.RATE_LIMIT_PERSON_PER_MINUTE).toBe(120);
      expect(config.RATE_LIMIT_PUBLIC_ADDRESS_PER_MINUTE).toBe(30);
    });
  });

  describe('how long it waits', () => {
    it.each([
      ['CORE_HEALTH_TIMEOUT', '3s', 3000],
      ['ADMISSION_TIMEOUT', '750ms', 750],
      ['UPSTREAM_TIMEOUT', '2m', 120_000],
    ] as const)('takes %s as a length of time', (name, written, read) => {
      expect(readGatewayConfig({ ...complete, [name]: written })[name]).toBe(
        read,
      );
      expect(keysOf({ ...complete, [name]: 'soon' })).toEqual([name]);
    });
  });

  describe('handed to the parts', () => {
    it('takes each setting from its own variable', () => {
      const settings = settingsFrom(
        readGatewayConfig({
          ...complete,
          HK_SERVICE_URLS: JSON.stringify({
            core: 'http://core:3000',
            sales: 'http://sales:3001',
          }),
          CORE_HEALTH_TIMEOUT: '750ms',
          ADMISSION_TIMEOUT: '2s',
          UPSTREAM_TIMEOUT: '45s',
          REDIS_URL: 'rediss://redis.internal:6380',
          TRUSTED_PROXY_HOPS: '2',
          RATE_LIMIT_ADDRESS_PER_MINUTE: '900',
          RATE_LIMIT_PERSON_PER_MINUTE: '90',
          RATE_LIMIT_PUBLIC_ADDRESS_PER_MINUTE: '15',
        }),
      );

      expect(settings).toEqual({
        serviceUrls: { core: 'http://core:3000', sales: 'http://sales:3001' },
        coreHealthTimeoutMs: 750,
        signingKey: privateJwk,
        admissionTimeoutMs: 2000,
        upstreamTimeoutMs: 45_000,
        redisUrl: 'rediss://redis.internal:6380',
        trustedProxyHops: 2,
        addressPerMinute: 900,
        publicAddressPerMinute: 15,
        personPerMinute: 90,
      });
    });
  });
});
