import { NestLoggerAdapter, setupHttpApp } from '@hk/platform/nest';
import { createHttpServerMetrics } from '@hk/platform/observability';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WorkerAppModule } from './app.module';
import type { WorkerParts } from './worker-parts';

/**
 * What every request goes through: the request id and its log line, and
 * errors as problem details. A test that makes the app from a testing
 * module calls this too.
 */
export const setupWorkerApp = (
  app: INestApplication,
  parts: Pick<WorkerParts, 'logger' | 'metrics'>,
): void => {
  setupHttpApp(app, {
    logger: parts.logger,
    metrics: createHttpServerMetrics(parts.metrics),
  });
};

/** The worker's HTTP server, for its health and metrics, not yet listening. */
export const createWorkerApp = async (
  parts: WorkerParts,
): Promise<INestApplication> => {
  const app = await NestFactory.create(WorkerAppModule.register(parts), {
    logger: new NestLoggerAdapter(parts.logger),
  });
  setupWorkerApp(app, parts);
  return app;
};
