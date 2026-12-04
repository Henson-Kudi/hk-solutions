import { ConfigError } from '@hk/platform/config';
import { readGatewayConfig } from './config';
import { settingsFrom } from './gateway-parts';

// Invented for this file. It must never show in an error.
const PASSWORD = 'spec-only-not-a-real-password';

const complete = {
  HK_SERVICE_URLS: JSON.stringify({ core: 'http://core:3000' }),
};

const keysOf = (environment: Record<string, string | undefined>): string[] => {
  try {
    readGatewayConfig(environment);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    const text = `${(error as ConfigError).message} ${JSON.stringify((error as ConfigError).issues)}`;
    expect(text).not.toContain(PASSWORD);
    return (error as ConfigError).issues.map((issue) => issue.key).sort();
  }
  throw new Error('The configuration was accepted.');
};

const urls = (value: unknown): Record<string, string | undefined> => ({
  HK_SERVICE_URLS: typeof value === 'string' ? value : JSON.stringify(value),
});

describe("the gateway's configuration", () => {
  it('is read from the environment', () => {
    const config = readGatewayConfig({
      HK_SERVICE_URLS: JSON.stringify({
        core: 'http://core:3000',
        sales: 'https://sales.internal',
      }),
    });

    expect(config.HK_SERVICE_URLS).toEqual({
      core: 'http://core:3000',
      sales: 'https://sales.internal',
    });
    // What every service has.
    expect(config.PORT).toBe(3000);
    expect(config.LOG_LEVEL).toBe('info');
    expect(config.CORE_HEALTH_TIMEOUT).toBe(1500);
  });

  it('refuses to start without knowing where the services are', () => {
    expect(keysOf({})).toEqual(['HK_SERVICE_URLS']);
  });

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

  it('takes how long core may take to answer', () => {
    expect(
      readGatewayConfig({ ...complete, CORE_HEALTH_TIMEOUT: '3s' })
        .CORE_HEALTH_TIMEOUT,
    ).toBe(3000);
    expect(keysOf({ ...complete, CORE_HEALTH_TIMEOUT: 'soon' })).toEqual([
      'CORE_HEALTH_TIMEOUT',
    ]);
  });
});

describe('what a deployment decides, handed to the parts', () => {
  it('takes each setting from its own variable', () => {
    const settings = settingsFrom(
      readGatewayConfig({
        HK_SERVICE_URLS: JSON.stringify({
          core: 'http://core:3000',
          sales: 'http://sales:3001',
        }),
        CORE_HEALTH_TIMEOUT: '750ms',
      }),
    );

    expect(settings).toEqual({
      serviceUrls: { core: 'http://core:3000', sales: 'http://sales:3001' },
      coreHealthTimeoutMs: 750,
    });
  });
});
