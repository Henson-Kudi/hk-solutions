import { tooManyRequests } from '@hk/platform/errors';
import type { Logger } from '@hk/platform/logger';
import type { RedisClient } from '@hk/platform/redis';
import {
  RLWrapperTimeouts,
  RateLimiterMemory,
  RateLimiterRedis,
  RateLimiterRes,
} from 'rate-limiter-flexible';
import { addressKey } from './client-address';

/**
 * How often anyone may ask (plan section 13.1, ADR 0071). Each method
 * counts one request, and throws a 429 with Retry-After once the minute's
 * allowance is used up.
 */
export interface RateLimits {
  /** One request from this address, whoever sent it. */
  countAddress(address: string): Promise<void>;
  /**
   * One request from this address to a route that needs no session
   * (ADR 0079): a stricter count, beside countAddress.
   */
  countPublicAddress(address: string): Promise<void>;
  /** One request of this person, wherever from. */
  countPerson(userId: string): Promise<void>;
}

export interface RateLimitsOptions {
  redis: RedisClient;
  logger: Logger;
  /** Requests a minute from one address. Many people can share one. */
  addressPerMinute: number;
  /** Requests a minute from one address to the routes that need no session. */
  publicAddressPerMinute: number;
  /** Requests a minute for one signed-in person. */
  personPerMinute: number;
  /** How long Redis may take to count before this process counts itself. */
  redisTimeoutMs?: number;
}

const WINDOW_SECONDS = 60;

/**
 * One limit, counted in Redis so that every gateway shares the count.
 *
 * When Redis is away, or slow, the count is kept in this process instead:
 * each gateway then allows the full amount on its own, which is more than
 * intended and far better than no limit, or no service (Henson,
 * 2026-12-04).
 */
const limiter = (
  options: RateLimitsOptions,
  name: string,
  points: number,
): RLWrapperTimeouts =>
  new RLWrapperTimeouts({
    limiter: new RateLimiterRedis({
      storeClient: options.redis,
      keyPrefix: `hk:gateway:limit:${name}`,
      points,
      duration: WINDOW_SECONDS,
      // Not to wait for the connection's own retries: count in memory now.
      rejectIfRedisNotReady: true,
    }),
    timeoutMs: options.redisTimeoutMs ?? 250,
    insuranceLimiter: new RateLimiterMemory({
      keyPrefix: `memory:${name}`,
      points,
      duration: WINDOW_SECONDS,
    }),
  });

export const createRateLimits = (options: RateLimitsOptions): RateLimits => {
  const { logger, redis } = options;
  const byAddress = limiter(options, 'address', options.addressPerMinute);
  const byPublicAddress = limiter(
    options,
    'public-address',
    options.publicAddressPerMinute,
  );
  const byPerson = limiter(options, 'person', options.personPerMinute);

  // Said once each time it changes, not for every request.
  let inMemory = false;
  const away = (): void => {
    if (!inMemory) {
      inMemory = true;
      logger.warn('rate limits are counted in memory: redis is away');
    }
  };
  redis.on('close', away);
  redis.on('ready', () => {
    if (inMemory) {
      inMemory = false;
      logger.info('rate limits are counted in redis again');
    }
  });

  const count = async (
    counted: RLWrapperTimeouts,
    limit: string,
    key: string,
  ): Promise<void> => {
    try {
      await counted.consume(key);
    } catch (refusal) {
      if (refusal instanceof RateLimiterRes) {
        logger.info('rate limit reached', { limit });
        throw tooManyRequests(
          Math.max(1, Math.ceil(refusal.msBeforeNext / 1_000)),
        );
      }
      // Counting itself failed, in Redis and in memory. A fault of the
      // counter must not close the door on everybody.
      logger.error('rate limit could not be counted', { limit, err: refusal });
    }
  };

  return {
    countAddress: (address) => count(byAddress, 'address', addressKey(address)),
    countPublicAddress: (address) =>
      count(byPublicAddress, 'public-address', addressKey(address)),
    countPerson: (userId) => count(byPerson, 'person', userId),
  };
};
