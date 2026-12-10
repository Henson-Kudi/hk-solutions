import {
  CORE_SERVICE,
  GATEWAY_SERVICE,
  type CorePublicRoute,
} from '@hk/contracts/core-api';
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
import { createAdmissions, type Admissions } from '../forward/admissions';
import { createForwarder, type Forwarder } from '../forward/forwarder';
import { createRateLimits, type RateLimits } from '../limits/rate-limits';
import type { GatewayConfig } from './config';
import {
  coreRoutes,
  createRouteTable,
  productRoutes,
  type RouteTable,
} from './route-table';

/** The name the gateway signs its tokens as, and is known by in logs. */
export const SERVICE_NAME = 'gateway';

/** What a deployment decides, as the parts need it. */
export interface GatewaySettings {
  /** Where each service is, by its name. Core is among them. */
  serviceUrls: Readonly<Record<string, string>>;
  coreHealthTimeoutMs: number;
  /** The gateway's own key. The services hold its public half. A secret. */
  signingKey: PrivateJwk;
  /** How long core may take to say whether a request may go through. */
  admissionTimeoutMs: number;
  /** How long a service may stay silent before the gateway gives up on it. */
  upstreamTimeoutMs: number;
  /** Where rate limits are counted. May hold a password: never logged. */
  redisUrl: string;
  /** How many proxies of ours stand in front of the gateway. */
  trustedProxyHops: number;
  addressPerMinute: number;
  /** Requests a minute from one address to the routes that need no session (ADR 0079). */
  publicAddressPerMinute: number;
  personPerMinute: number;
  /**
   * Core's public routes. Left out, the contract's: a test gives its own
   * until core has routes of each kind.
   */
  coreRoutes?: readonly CorePublicRoute[];
}

export const settingsFrom = (config: GatewayConfig): GatewaySettings => ({
  serviceUrls: config.HK_SERVICE_URLS,
  coreHealthTimeoutMs: config.CORE_HEALTH_TIMEOUT,
  signingKey: config.INTERNAL_AUTH_SIGNING_KEY as PrivateJwk,
  admissionTimeoutMs: config.ADMISSION_TIMEOUT,
  upstreamTimeoutMs: config.UPSTREAM_TIMEOUT,
  redisUrl: config.REDIS_URL,
  trustedProxyHops: config.TRUSTED_PROXY_HOPS,
  addressPerMinute: config.RATE_LIMIT_ADDRESS_PER_MINUTE,
  publicAddressPerMinute: config.RATE_LIMIT_PUBLIC_ADDRESS_PER_MINUTE,
  personPerMinute: config.RATE_LIMIT_PERSON_PER_MINUTE,
});

/**
 * Everything the gateway is made of, built outside Nest: in main.ts for the
 * server, by hand in a test.
 */
export interface GatewayParts {
  logger: Logger;
  health: HealthRegistry;
  metrics: Metrics;
  routes: RouteTable;
  serviceUrls: Readonly<Record<string, string>>;
  /** Signs as the gateway: the question to core, and the token for a service. */
  signer: TokenSigner;
  admissions: Admissions;
  forwarder: Forwarder;
  limits: RateLimits;
  trustedProxyHops: number;
  /** Closes the connection to Redis. */
  close(): Promise<void>;
}

/**
 * Not ready while core is not: the gateway can let nobody through without
 * asking core who they are. It asks core's own readiness, so it is also not
 * ready while core waits for its migrations.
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

export const createGatewayParts = (
  settings: GatewaySettings,
  logger: Logger,
): GatewayParts => {
  const coreUrl = settings.serviceUrls[CORE_SERVICE];
  if (coreUrl === undefined) {
    throw new Error('The gateway must be told where core is.');
  }
  const health = new HealthRegistry({
    // The report itself says only "failed". Why is here.
    onFailure: (check, error) => {
      logger.warn('health check failed', { check: check.name, err: error });
    },
  }).register(
    createCoreCheck({ coreUrl, timeoutMs: settings.coreHealthTimeoutMs }),
  );

  const signer = createTokenSigner({
    issuer: GATEWAY_SERVICE,
    privateJwk: settings.signingKey,
  });

  // Readiness does not wait for Redis: without it, limits are counted in
  // memory and requests go through all the same.
  const redis = createRedis({
    url: settings.redisUrl,
    name: 'gateway-limits',
    logger,
  });

  return {
    logger,
    health,
    limits: createRateLimits({
      redis,
      logger,
      addressPerMinute: settings.addressPerMinute,
      publicAddressPerMinute: settings.publicAddressPerMinute,
      personPerMinute: settings.personPerMinute,
    }),
    trustedProxyHops: settings.trustedProxyHops,
    close: () => closeRedis(redis),
    serviceUrls: settings.serviceUrls,
    signer,
    admissions: createAdmissions({
      coreUrl,
      signer,
      logger,
      timeoutMs: settings.admissionTimeoutMs,
    }),
    forwarder: createForwarder({ timeoutMs: settings.upstreamTimeoutMs }),
    metrics: createMetrics({ service: SERVICE_NAME }),
    // No product ships a manifest to the gateway yet: each is known by its key.
    routes: createRouteTable([
      ...coreRoutes(settings.coreRoutes),
      ...productRoutes(),
    ]),
  };
};
