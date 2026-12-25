import { ADMIN_GATEWAY_SERVICE } from '@hk/contracts/core-api';
import {
  createForwarder,
  createNetworkAllowlist,
  createRateLimiter,
  type Forwarder,
  type NetworkAllowlist,
  type RateLimiter,
} from '@hk/platform/edge';
import {
  createTokenSigner,
  type PrivateJwk,
  type TokenSigner,
} from '@hk/platform/internal-auth';
import type { Logger } from '@hk/platform/logger';
import {
  HealthRegistry,
  createMetrics,
  type HealthCheck,
  type Metrics,
} from '@hk/platform/observability';
import { closeRedis, createRedis } from '@hk/platform/redis';
import type { AdminLimit } from '../forward/forward.controller';
import {
  createStaffSessions,
  type StaffSessions,
} from '../forward/staff-sessions';
import type { AdminGatewayConfig } from './config';
import { createRouteTable, type RouteTable } from './route-table';

/**
 * The name the admin gateway signs its tokens as, and is known by in logs.
 * Core takes staff tokens from this issuer alone (ADR 0121).
 */
export const SERVICE_NAME = ADMIN_GATEWAY_SERVICE;

/**
 * The headers a merchant's app names its business and branch in. Core is
 * not given them from here: a staff token is of no business, and a staff
 * route names the business it is about in its path or its body.
 */
export const MERCHANT_PLACE_HEADERS: readonly string[] = [
  'x-business-id',
  'x-branch-id',
];

/** What a deployment decides, as the parts need it. */
export interface AdminGatewaySettings {
  coreUrl: string;
  coreHealthTimeoutMs: number;
  /** The admin gateway's own key. Core holds its public half. A secret. */
  signingKey: PrivateJwk;
  /** How long core may take to say whose staff session a token is. */
  admissionTimeoutMs: number;
  /** How long core may stay silent before the admin gateway gives up on it. */
  upstreamTimeoutMs: number;
  /** Where rate limits are counted. May hold a password: never logged. */
  redisUrl: string;
  trustedProxyHops: number;
  /** The networks requests are taken from. Empty, every address. */
  allowedNetworks: readonly string[];
  addressPerMinute: number;
  /** Requests a minute from one address to signing in and joining. */
  publicAddressPerMinute: number;
  staffPerMinute: number;
}

export const settingsFrom = (
  config: AdminGatewayConfig,
): AdminGatewaySettings => ({
  coreUrl: config.CORE_URL,
  coreHealthTimeoutMs: config.CORE_HEALTH_TIMEOUT,
  signingKey: config.INTERNAL_AUTH_SIGNING_KEY as PrivateJwk,
  admissionTimeoutMs: config.ADMISSION_TIMEOUT,
  upstreamTimeoutMs: config.UPSTREAM_TIMEOUT,
  redisUrl: config.REDIS_URL,
  trustedProxyHops: config.TRUSTED_PROXY_HOPS,
  allowedNetworks: config.ADMIN_ALLOWED_NETWORKS,
  addressPerMinute: config.RATE_LIMIT_ADDRESS_PER_MINUTE,
  publicAddressPerMinute: config.RATE_LIMIT_PUBLIC_ADDRESS_PER_MINUTE,
  staffPerMinute: config.RATE_LIMIT_STAFF_PER_MINUTE,
});

/**
 * Everything the admin gateway is made of, built outside Nest: in main.ts
 * for the server, by hand in a test.
 */
export interface AdminGatewayParts {
  logger: Logger;
  health: HealthRegistry;
  metrics: Metrics;
  routes: RouteTable;
  coreUrl: string;
  /** Signs as the admin gateway: the question to core, and core's token. */
  signer: TokenSigner;
  staffSessions: StaffSessions;
  forwarder: Forwarder;
  limits: RateLimiter<AdminLimit>;
  networks: NetworkAllowlist;
  trustedProxyHops: number;
  /** Closes the connection to Redis. */
  close(): Promise<void>;
}

/**
 * Not ready while core is not: nobody can be let through without asking
 * core who they are.
 */
export const createCoreCheck = (options: {
  coreUrl: string;
  timeoutMs: number;
  fetch?: typeof fetch;
}): HealthCheck => {
  const ask = options.fetch ?? fetch;
  return {
    name: 'core',
    kind: 'readiness',
    timeoutMs: options.timeoutMs + 500,
    check: async () => {
      const answer = await ask(new URL('/health/ready', options.coreUrl), {
        signal: AbortSignal.timeout(options.timeoutMs),
      });
      if (answer.status !== 200) {
        throw new Error('core is not ready');
      }
    },
  };
};

export const createAdminGatewayParts = (
  settings: AdminGatewaySettings,
  logger: Logger,
): AdminGatewayParts => {
  // First: a list that cannot be read stops the start, before anything is
  // opened.
  const networks = createNetworkAllowlist(settings.allowedNetworks);

  const health = new HealthRegistry({
    onFailure: (check, error) => {
      logger.warn('health check failed', { check: check.name, err: error });
    },
  }).register(
    createCoreCheck({
      coreUrl: settings.coreUrl,
      timeoutMs: settings.coreHealthTimeoutMs,
    }),
  );

  const signer = createTokenSigner({
    issuer: SERVICE_NAME,
    privateJwk: settings.signingKey,
  });

  // Readiness does not wait for Redis: without it, limits are counted in
  // memory and requests go through all the same.
  const redis = createRedis({
    url: settings.redisUrl,
    name: 'admin-gateway-limits',
    logger,
  });

  return {
    logger,
    health,
    metrics: createMetrics({ service: SERVICE_NAME }),
    routes: createRouteTable(),
    coreUrl: settings.coreUrl,
    signer,
    staffSessions: createStaffSessions({
      coreUrl: settings.coreUrl,
      signer,
      logger,
      timeoutMs: settings.admissionTimeoutMs,
    }),
    forwarder: createForwarder({
      timeoutMs: settings.upstreamTimeoutMs,
      alsoNotPassedOn: MERCHANT_PLACE_HEADERS,
    }),
    limits: createRateLimiter<AdminLimit>({
      redis,
      logger,
      // Apart from the merchant gateway's counts, in the same Redis or not.
      keyPrefix: 'hk:admin-gateway:limit',
      perMinute: {
        address: settings.addressPerMinute,
        'public-address': settings.publicAddressPerMinute,
        staff: settings.staffPerMinute,
      },
    }),
    networks,
    trustedProxyHops: settings.trustedProxyHops,
    close: () => closeRedis(redis),
  };
};
