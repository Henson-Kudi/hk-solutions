import { internalAuth } from '@hk/platform/internal-auth';
import { NestLoggerAdapter, setupHttpApp } from '@hk/platform/nest';
import { createHttpServerMetrics } from '@hk/platform/observability';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { staffBusinessContext } from '../staff/staff-business-context';
import { CoreAppModule, type CoreAppParts } from './app.module';

/**
 * What every request goes through before it reaches a route, in order:
 * the request id and its log line, errors as problem details, then who is
 * calling. A test that makes the app from a testing module calls this too,
 * so it tests the app as it is served.
 */
export const setupCoreApp = (
  app: INestApplication,
  parts: Pick<CoreAppParts, 'logger' | 'metrics' | 'verifier' | 'stepUp'>,
): void => {
  setupHttpApp(app, {
    logger: parts.logger,
    metrics: createHttpServerMetrics(parts.metrics),
  });
  // After the request id, so that a refused token is logged with it.
  app.use(
    internalAuth({
      verifier: parts.verifier,
      logger: parts.logger,
      stepUp: parts.stepUp,
    }),
  );
  // After who is calling: a staff member working on one business works in
  // that business's tenant context (ADR 0124).
  app.use(staffBusinessContext());
};

/** Core's HTTP server, not yet listening. */
export const createCoreApp = async (
  parts: CoreAppParts,
): Promise<INestApplication> => {
  const app = await NestFactory.create(CoreAppModule.register(parts), {
    logger: new NestLoggerAdapter(parts.logger),
  });
  setupCoreApp(app, parts);
  return app;
};
