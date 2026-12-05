import 'reflect-metadata';
import { join } from 'node:path';
import { ConfigError } from '@hk/platform/config';
import { loadMigrations } from '@hk/platform/db';
import { createLogger } from '@hk/platform/logger';
import { readWorkerConfig } from './app/config';
import { createWorkerApp } from './app/create-app';
import {
  createWorkerParts,
  SERVICE_NAME,
  settingsFrom,
} from './app/worker-parts';

/**
 * Core's worker (ADR 0072): what core does that no request waits for.
 *
 * This file only runs as the built app, where the build has put core's
 * migrations in `migrations/core/` beside it. It never applies them: it
 * reads them to know whether the schema is up to date (ADR 0061), and does
 * no work until it is.
 */
const start = async (): Promise<void> => {
  let logger = createLogger({ service: SERVICE_NAME });
  try {
    const config = readWorkerConfig(process.env);
    logger = createLogger({
      service: SERVICE_NAME,
      level: config.LOG_LEVEL,
      environment: config.NODE_ENV,
    });
    const migrations = await loadMigrations(
      join(__dirname, 'migrations', 'core'),
    );
    const parts = createWorkerParts(settingsFrom(config, migrations), logger);
    const app = await createWorkerApp(parts);
    await app.listen(config.PORT);
    const address = app.getHttpServer().address() as { port: number } | null;
    logger.info('listening', { port: address?.port ?? config.PORT });
  } catch (error) {
    if (error instanceof ConfigError) {
      // Names and reasons only: a ConfigError never holds a value.
      logger.error('configuration is invalid', { issues: error.issues });
    } else {
      logger.error('the worker could not start', { err: error });
    }
    process.exitCode = 1;
  }
};

void start();
