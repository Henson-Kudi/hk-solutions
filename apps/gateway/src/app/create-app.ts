import { NestLoggerAdapter, setupHttpApp } from '@hk/platform/nest';
import { createHttpServerMetrics } from '@hk/platform/observability';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { GatewayAppModule } from './app.module';
import type { GatewayParts } from './gateway-parts';

/**
 * What every request goes through first: the request id and its log line,
 * and errors as problem details. A test that makes the app from a testing
 * module calls this too, so it tests the app as it is served.
 */
export const setupGatewayApp = (
  app: INestApplication,
  parts: Pick<GatewayParts, 'logger' | 'metrics'>,
): void => {
  setupHttpApp(app, {
    logger: parts.logger,
    metrics: createHttpServerMetrics(parts.metrics),
  });
};

/**
 * How the app is made, for the server and for a test alike. The gateway
 * reads no body: a request's body goes on to the service as it comes, and
 * a parser here would swallow it first.
 */
export const GATEWAY_APP_OPTIONS = { bodyParser: false } as const;

/** The gateway's HTTP server, not yet listening. */
export const createGatewayApp = async (
  parts: GatewayParts,
): Promise<INestApplication> => {
  const app = await NestFactory.create(GatewayAppModule.register(parts), {
    ...GATEWAY_APP_OPTIONS,
    logger: new NestLoggerAdapter(parts.logger),
  });
  setupGatewayApp(app, parts);
  return app;
};
