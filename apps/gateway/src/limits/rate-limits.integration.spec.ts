import { randomUUID } from 'node:crypto';
import { closeRedis, createRedis } from '@hk/platform/redis';
import type { GatewaySettings } from '../app/gateway-parts';
import {
  ADMITTED,
  admits,
  startFakeCore,
  type FakeCore,
} from '../testing/fake-core';
import { startFakeService, type FakeService } from '../testing/fake-service';
import {
  call,
  startTestGateway,
  testKeys,
  testSettings,
  type Answer,
  type TestGateway,
} from '../testing/test-gateway';

/**
 * How often anyone may ask (ADR 0071), through the gateway as it is
 * served. Without Redis the count is kept in memory, and most of this file
 * runs that way. The part that needs a real Redis needs HK_TEST_REDIS_URL.
 *
 * Every address is from the ranges set aside for examples.
 */
const redisUrl = process.env['HK_TEST_REDIS_URL'];
const describeWithRedis = redisUrl ? describe : describe.skip;

describe('test setup', () => {
  it('has a Redis to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(redisUrl).toBeDefined();
    }
  });
});

const ACCESS_TOKEN = 'hka_an-access-token-for-the-tests';

/** An address nobody has used in an earlier run: counts in Redis outlive a test. */
const anAddress = (): string => {
  // Each group four hex digits, never with a leading zero: the address is
  // then written as the gateway writes one (RFC 5952), and a test that
  // compares the text does not fail when a random group starts with 0.
  const [a, b, c, d] = (
    randomUUID().replaceAll('-', '').match(/.{4}/g) ?? []
  ).map((group) => (parseInt(group, 16) | 0x1000).toString(16));
  return `2001:db8:${a}:${b}:${c}:${d}:0:1`;
};

describe('how often anyone may ask', () => {
  let core: FakeCore;
  let sales: FakeService;
  const gateways: TestGateway[] = [];

  jest.setTimeout(30_000);

  beforeAll(async () => {
    await testKeys();
  });

  beforeEach(async () => {
    core = await startFakeCore();
    sales = await startFakeService();
    core.admit = admits({ userId: randomUUID() });
  });

  afterEach(async () => {
    for (const gateway of gateways.splice(0)) await gateway.stop();
    await sales.stop();
    await core.stop();
  });

  const start = async (
    overrides: Partial<GatewaySettings>,
  ): Promise<TestGateway> => {
    const gateway = await startTestGateway(
      await testSettings({ core: core.url, sales: sales.url }, overrides),
    );
    gateways.push(gateway);
    return gateway;
  };

  const ask = (
    gateway: TestGateway,
    path = '/v1/sales/invoices',
    headers: Record<string, string> = {},
  ): Promise<Answer> =>
    call(gateway.url, 'GET', path, {
      headers: {
        authorization: `Bearer ${ACCESS_TOKEN}`,
        'x-business-id': ADMITTED.businessId,
        ...headers,
      },
    });

  const statuses = async (asked: Promise<Answer>[]): Promise<number[]> =>
    (await Promise.all(asked)).map((answer) => answer.status);

  describe('from one address', () => {
    it('is the limit and no more: the next is a 429 that says when to come back, and nobody is asked', async () => {
      const gateway = await start({ addressPerMinute: 3 });

      const first = [
        await ask(gateway),
        await ask(gateway),
        await ask(gateway),
      ];
      const asked = core.admissions.length;
      const refused = await ask(gateway);

      expect(first.map((answer) => answer.status)).toEqual([200, 200, 200]);
      expect(refused.status).toBe(429);
      expect(refused.headers['content-type']).toContain(
        'application/problem+json',
      );
      expect(refused.json()).toMatchObject({ code: 'RATE_LIMITED' });
      const wait = Number(refused.headers['retry-after']);
      expect(wait).toBeGreaterThanOrEqual(1);
      expect(wait).toBeLessThanOrEqual(60);
      // Refused before anything else was done.
      expect(core.admissions).toHaveLength(asked);
      expect(sales.requests).toHaveLength(3);
    });

    it('counts every request under /v1: also one to an address nobody owns, or without a token', async () => {
      const gateway = await start({ addressPerMinute: 2 });

      const answers = [
        await call(gateway.url, 'GET', '/v1/nothing/here'),
        await call(gateway.url, 'GET', '/v1/sales/invoices'),
        await call(gateway.url, 'GET', '/v1/nothing/here'),
      ];

      expect(answers.map((answer) => answer.status)).toEqual([404, 401, 429]);
    });

    it('does not count health and metrics', async () => {
      const gateway = await start({ addressPerMinute: 1 });
      await ask(gateway);

      for (const path of ['/health/live', '/health/ready', '/metrics']) {
        expect((await call(gateway.url, 'GET', path)).status).toBe(200);
      }
    });

    it('counts each address on its own, by what our proxy saw and not what the client wrote', async () => {
      const gateway = await start({ addressPerMinute: 1, trustedProxyHops: 1 });
      const [one, other] = [anAddress(), anAddress()];
      const through = (written: string): Promise<Answer> =>
        ask(gateway, '/v1/sales/invoices', { 'x-forwarded-for': written });

      expect((await through(one)).status).toBe(200);
      expect((await through(other)).status).toBe(200);
      // The same address again, with another one written in front of it.
      expect((await through(`${anAddress()}, ${one}`)).status).toBe(429);
    });

    it('does not read the header at all with no proxy of ours in front', async () => {
      const gateway = await start({ addressPerMinute: 1, trustedProxyHops: 0 });

      await ask(gateway, '/v1/sales/invoices', {
        'x-forwarded-for': anAddress(),
      });
      const second = await ask(gateway, '/v1/sales/invoices', {
        'x-forwarded-for': anAddress(),
      });

      expect(second.status).toBe(429);
    });
  });

  describe('for one person', () => {
    it('is the limit and no more, wherever they ask from, and the service is not asked', async () => {
      const gateway = await start({ personPerMinute: 2, trustedProxyHops: 1 });
      const from = (): Promise<Answer> =>
        ask(gateway, '/v1/sales/invoices', { 'x-forwarded-for': anAddress() });

      const answers = [await from(), await from(), await from()];

      expect(answers.map((answer) => answer.status)).toEqual([200, 200, 429]);
      expect(answers[2]?.json()).toMatchObject({ code: 'RATE_LIMITED' });
      expect(answers[2]?.headers['retry-after']).toBeDefined();
      expect(sales.requests).toHaveLength(2);
    });

    it('counts each person on their own', async () => {
      const gateway = await start({ personPerMinute: 1 });
      await ask(gateway);

      core.admit = admits({ userId: randomUUID() });

      expect((await ask(gateway)).status).toBe(200);
    });

    it('does not count a request core refused: nobody is known to have asked', async () => {
      const gateway = await start({ personPerMinute: 1 });
      const admitted = core.admit;
      core.admit = () => ({
        status: 401,
        body: { code: 'IDENTITY_SESSION_INVALID', status: 401 },
      });
      await ask(gateway);
      await ask(gateway);

      core.admit = admitted;

      expect((await ask(gateway)).status).toBe(200);
    });
  });

  describe('what the service is told of where a request came from', () => {
    it('is the one address the gateway found, in place of what the client wrote', async () => {
      const gateway = await start({ trustedProxyHops: 1 });
      const real = anAddress();

      await ask(gateway, '/v1/sales/invoices', {
        'x-forwarded-for': `198.51.100.1, ${real}`,
      });

      expect(sales.requests[0]?.headers['x-forwarded-for']).toBe(real);
    });

    it('is the address that connected, with no proxy of ours in front', async () => {
      const gateway = await start({ trustedProxyHops: 0 });

      await ask(gateway, '/v1/sales/invoices', {
        'x-forwarded-for': '198.51.100.1',
      });

      expect(sales.requests[0]?.headers['x-forwarded-for']).toBe('127.0.0.1');
    });
  });

  describe('when Redis is away', () => {
    it('still lets requests through, still limits them, and says so once', async () => {
      // The settings of a test name a Redis that is not there.
      const gateway = await start({ addressPerMinute: 2 });

      const answers = [
        await ask(gateway),
        await ask(gateway),
        await ask(gateway),
      ];

      expect(answers.map((answer) => answer.status)).toEqual([200, 200, 429]);
      // Long enough for the connection to have been tried several times.
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      const said = gateway.memory.entries.filter(
        (entry) =>
          entry.message === 'rate limits are counted in memory: redis is away',
      );
      expect(said).toHaveLength(1);
      expect(said[0]).toMatchObject({ level: 'warn' });
    });

    it('does not make a request wait for it', async () => {
      const gateway = await start({});
      await ask(gateway);
      const before = Date.now();

      for (let asked = 0; asked < 10; asked += 1) {
        expect((await ask(gateway)).status).toBe(200);
      }

      // Waiting for Redis each time would take a quarter of a second each.
      expect(Date.now() - before).toBeLessThan(2_000);
    });

    it('is ready all the same', async () => {
      const gateway = await start({});

      expect((await call(gateway.url, 'GET', '/health/ready')).status).toBe(
        200,
      );
    });
  });

  describeWithRedis('with Redis', () => {
    const waitUntilCounted = async (gateway: TestGateway): Promise<void> => {
      const deadline = Date.now() + 10_000;
      while (
        !gateway.memory.entries.some(
          (entry) => entry.message === 'redis connection ready',
        )
      ) {
        if (Date.now() > deadline) throw new Error('Redis did not connect.');
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    };

    it('closes its connection when it stops', async () => {
      const name = 'gateway-limits';
      const watcher = createRedis({
        url: redisUrl ?? '',
        name: 'spec-watcher',
      });
      const connections = async (): Promise<number> =>
        ((await watcher.client('LIST')) as string)
          .split('\n')
          .filter((line) => line.includes(`name=${name} `)).length;
      try {
        const before = await connections();
        const gateway = await start({ redisUrl: redisUrl ?? '' });
        await waitUntilCounted(gateway);
        expect(await connections()).toBe(before + 1);

        await gateway.stop();
        gateways.splice(gateways.indexOf(gateway), 1);

        expect(await connections()).toBe(before);
      } finally {
        await closeRedis(watcher);
      }
    });

    it('shares one count between two gateways', async () => {
      const settings = {
        redisUrl: redisUrl ?? '',
        personPerMinute: 4,
      };
      const [one, two] = [await start(settings), await start(settings)];
      await waitUntilCounted(one);
      await waitUntilCounted(two);

      const answers = await statuses([ask(one), ask(two), ask(one), ask(two)]);
      const fifth = await ask(one);
      const sixth = await ask(two);

      expect(answers).toEqual([200, 200, 200, 200]);
      expect([fifth.status, sixth.status]).toEqual([429, 429]);
      // Counted in Redis, not each for itself.
      for (const gateway of [one, two]) {
        expect(
          gateway.memory.entries.map((entry) => entry.message),
        ).not.toContain('rate limits are counted in memory: redis is away');
      }
    });
  });
});
