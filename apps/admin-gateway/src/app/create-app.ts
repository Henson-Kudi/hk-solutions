import { NestLoggerAdapter, setupHttpApp } from '@hk/platform/nest';
import { createHttpServerMetrics } from '@hk/platform/observability';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { AdminGatewayParts } from './admin-gateway-parts';
import { AdminGatewayAppModule } from './app.module';

/**
 * What every request goes through first: the request id and its log line,
 * and errors as problem details. A test calls this too, so it tests the
 * app as it is served.
 */
export const setupAdminGatewayApp = (
  app: INestApplication,
  parts: Pick<AdminGatewayParts, 'logger' | 'metrics'>,
): void => {
  setupHttpApp(app, {
    logger: parts.logger,
    metrics: createHttpServerMetrics(parts.metrics),
  });
};

/** It reads no body: a body goes on to core as it comes. */
export const ADMIN_GATEWAY_APP_OPTIONS = { bodyParser: false } as const;

/** The admin gateway's HTTP server, not yet listening. */
export const createAdminGatewayApp = async (
  parts: AdminGatewayParts,
): Promise<INestApplication> => {
  const app = await NestFactory.create(AdminGatewayAppModule.register(parts), {
    ...ADMIN_GATEWAY_APP_OPTIONS,
    logger: new NestLoggerAdapter(parts.logger),
  });
  setupAdminGatewayApp(app, parts);
  return app;
};
