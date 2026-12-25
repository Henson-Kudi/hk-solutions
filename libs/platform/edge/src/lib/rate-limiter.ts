import { tooManyRequests } from '@hk/platform/errors';
import type { Logger } from '@hk/platform/logger';
import type { RedisClient } from '@hk/platform/redis';
import {
  RLWrapperTimeouts,
  RateLimiterMemory,
  RateLimiterRedis,
  RateLimiterRes,
} from 'rate-limiter-flexible';

/**
 * Named limits of requests a minute, for a gateway (ADR 0071, ADR 0121).
 * Which limits there are, and what each counts by, is the gateway's.
 */
export interface RateLimiter<Name extends string> {
  /**
   * One request against a limit, for one key: an address key, a person, a
   * staff member. Throws a 429 with Retry-After once the minute's allowance
   * is used up.
   */
  count(limit: Name, key: string): Promise<void>;
}

export interface RateLimiterOptions<Name extends string> {
  redis: RedisClient;
  logger: Logger;
  /** What the counts are kept under in Redis: "hk:gateway:limit". */
  keyPrefix: string;
  /** Requests a minute, by the name of each limit. */
  perMinute: Readonly<Record<Name, number>>;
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
  options: RateLimiterOptions<string>,
  name: string,
  points: number,
): RLWrapperTimeouts =>
  new RLWrapperTimeouts({
    limiter: new RateLimiterRedis({
      storeClient: options.redis,
      keyPrefix: `${options.keyPrefix}:${name}`,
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

export const createRateLimiter = <Name extends string>(
  options: RateLimiterOptions<Name>,
): RateLimiter<Name> => {
  const { logger, redis } = options;
  const limiters = new Map<string, RLWrapperTimeouts>();
  for (const [name, points] of Object.entries(options.perMinute) as [
    string,
    number,
  ][]) {
    limiters.set(name, limiter(options, name, points));
  }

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

  return {
    count: async (limit, key) => {
      const counted = limiters.get(limit);
      if (counted === undefined) {
        throw new Error(`There is no rate limit named "${limit}".`);
      }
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
        logger.error('rate limit could not be counted', {
          limit,
          err: refusal,
        });
      }
    },
  };
};
