import type { Logger } from '@hk/platform/logger';
import type { RedisClient } from '@hk/platform/redis';
import { addressKey, createRateLimiter } from '@hk/platform/edge';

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

export const createRateLimits = (options: RateLimitsOptions): RateLimits => {
  const limiter = createRateLimiter({
    redis: options.redis,
    logger: options.logger,
    keyPrefix: 'hk:gateway:limit',
    perMinute: {
      address: options.addressPerMinute,
      'public-address': options.publicAddressPerMinute,
      person: options.personPerMinute,
    },
    ...(options.redisTimeoutMs === undefined
      ? {}
      : { redisTimeoutMs: options.redisTimeoutMs }),
  });
  return {
    countAddress: (address) => limiter.count('address', addressKey(address)),
    countPublicAddress: (address) =>
      limiter.count('public-address', addressKey(address)),
    countPerson: (userId) => limiter.count('person', userId),
  };
};
