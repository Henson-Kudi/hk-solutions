import { CORE_SERVICE } from '@hk/contracts/core-api';
import type { Logger } from '@hk/platform/logger';
import {
  HealthRegistry,
  createMetrics,
  type HealthCheck,
  type Metrics,
} from '@hk/platform/observability';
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
}

export const settingsFrom = (config: GatewayConfig): GatewaySettings => ({
  serviceUrls: config.HK_SERVICE_URLS,
  coreHealthTimeoutMs: config.CORE_HEALTH_TIMEOUT,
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

  return {
    logger,
    health,
    metrics: createMetrics({ service: SERVICE_NAME }),
    // No product ships a manifest to the gateway yet: each is known by its key.
    routes: createRouteTable([...coreRoutes(), ...productRoutes()]),
  };
};
