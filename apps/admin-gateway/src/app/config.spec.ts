import { ConfigError } from '@hk/platform/config';
import {
  generateEs256KeyPair,
  type PrivateJwk,
} from '@hk/platform/internal-auth';
import { createAdminGatewayParts, settingsFrom } from './admin-gateway-parts';
import { readAdminGatewayConfig } from './config';
import { createMemoryLogger } from '@hk/platform/logger';

// Invented for this file. It must never show in an error.
const PASSWORD = 'spec-only-not-a-real-password'; // gitleaks:allow (made up for the tests)

describe('the admin gateway’s configuration', () => {
  let privateJwk: PrivateJwk;
  let complete: Record<string, string>;

  beforeAll(async () => {
    ({ privateJwk } = await generateEs256KeyPair('admin-gateway-spec-1'));
    complete = {
      CORE_URL: 'http://core:3000',
      INTERNAL_AUTH_SIGNING_KEY: JSON.stringify(privateJwk),
      REDIS_URL: `redis://:${PASSWORD}@redis:6379`,
      TRUSTED_PROXY_HOPS: '1',
    };
  });

  /** The variables a refusal names. It may repeat no secret. */
  const keysOf = (
    environment: Record<string, string | undefined>,
  ): string[] => {
    try {
      readAdminGatewayConfig(environment);
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      const text = `${(error as ConfigError).message} ${JSON.stringify((error as ConfigError).issues)}`;
      expect(text).not.toContain(PASSWORD);
      expect(text).not.toContain(privateJwk.d);
      return (error as ConfigError).issues.map((issue) => issue.key).sort();
    }
    throw new Error('The configuration was accepted.');
  };

  it('is read from the environment, with the limits of ADR 0121 and no networks by default', () => {
    const settings = settingsFrom(readAdminGatewayConfig(complete));

    expect(settings).toMatchObject({
      coreUrl: 'http://core:3000',
      trustedProxyHops: 1,
      allowedNetworks: [],
      addressPerMinute: 120,
      publicAddressPerMinute: 10,
      staffPerMinute: 300,
      admissionTimeoutMs: 3_000,
      upstreamTimeoutMs: 30_000,
    });
  });

  it('names every variable a deployment must set, and repeats no value', () => {
    expect(keysOf({})).toEqual([
      'CORE_URL',
      'INTERNAL_AUTH_SIGNING_KEY',
      'REDIS_URL',
      'TRUSTED_PROXY_HOPS',
    ]);
  });

  it('takes the networks separated by commas, with spaces, IPv4 and IPv6', () => {
    const config = readAdminGatewayConfig({
      ...complete,
      ADMIN_ALLOWED_NETWORKS: ' 203.0.113.0/24 , 2001:db8::/32,,',
    });

    expect(config.ADMIN_ALLOWED_NETWORKS).toEqual([
      '203.0.113.0/24',
      '2001:db8::/32',
    ]);
  });

  it('reads an empty list as every address', () => {
    expect(
      readAdminGatewayConfig({ ...complete, ADMIN_ALLOWED_NETWORKS: '' })
        .ADMIN_ALLOWED_NETWORKS,
    ).toEqual([]);
  });

  it.each(['office', '203.0.113.0/24,203.0.113.300', '0.0.0.0/33'])(
    'refuses to start with a list that has an entry that is no network: %s',
    (networks) => {
      expect(keysOf({ ...complete, ADMIN_ALLOWED_NETWORKS: networks })).toEqual(
        ['ADMIN_ALLOWED_NETWORKS'],
      );
    },
  );

  it.each([
    ['CORE_URL', 'ftp://core'],
    ['CORE_URL', 'http://user:secret@core:3000'], // gitleaks:allow (made up for the tests)
    ['INTERNAL_AUTH_SIGNING_KEY', '{"kty":"RSA"}'],
    ['INTERNAL_AUTH_SIGNING_KEY', 'not json'],
    ['TRUSTED_PROXY_HOPS', '-1'],
    ['RATE_LIMIT_STAFF_PER_MINUTE', '0'],
  ])('refuses %s=%s', (name, value) => {
    // A key with the wrong fields is named field by field, under its name.
    const named = keysOf({ ...complete, [name]: value });
    expect(named.length).toBeGreaterThan(0);
    for (const key of named) {
      expect(key === name || key.startsWith(`${name}.`)).toBe(true);
    }
  });

  it('signs as the admin gateway, not as the gateway', async () => {
    const memory = createMemoryLogger();
    const parts = createAdminGatewayParts(
      settingsFrom(
        readAdminGatewayConfig({
          ...complete,
          REDIS_URL: 'redis://127.0.0.1:1',
        }),
      ),
      memory.logger,
    );
    try {
      const token = await parts.signer.serviceToken({
        audience: 'core',
        scopes: ['core.staff-public:forward'],
      });
      const claims = JSON.parse(
        Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'),
      ) as { iss?: string };
      expect(claims.iss).toBe('admin-gateway');
    } finally {
      await parts.close();
    }
  });
});
