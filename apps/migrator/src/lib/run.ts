import { ConfigError, type Environment } from '@hk/platform/config';
import { createLogger, type Logger, type LogLevel } from '@hk/platform/logger';
import { Client } from 'pg';
import { readMigratorConfig } from './config';
import { migrateServices } from './migrate-services';
import { findServices, selectServices } from './services';

export interface RunOptions {
  environment: Environment;
  /** The command line after the program's name. */
  args: readonly string[];
  /** The folder with one folder of migrations per service. */
  migrationsRoot: string;
  /** For tests. Defaults to JSON lines on stdout. */
  createLogger?: (level?: LogLevel) => Logger;
}

export const EXIT_OK = 0;
export const EXIT_FAILED = 1;

/**
 * One run of the migrator, from reading its configuration to closing its
 * connection. Returns the exit code: 0 when every service asked for is up
 * to date, 1 otherwise.
 *
 * It never throws, so what went wrong is always in the log as one line, and
 * the URL of the database is in none of them.
 */
export const run = async (options: RunOptions): Promise<number> => {
  const loggerAt =
    options.createLogger ??
    ((level?: LogLevel): Logger =>
      createLogger({
        service: 'migrator',
        ...(level === undefined ? {} : { level }),
      }));

  let logger = loggerAt();
  try {
    const config = readMigratorConfig(options.environment, options.args);
    logger = loggerAt(config.LOG_LEVEL);
    const services = selectServices(
      await findServices(options.migrationsRoot),
      config.HK_SERVICES,
    );

    const client = new Client({
      connectionString: config.DATABASE_URL,
      application_name: 'hk-migrator',
      connectionTimeoutMillis: 10_000,
    });
    // Without a listener, an error on the idle connection stops the process.
    client.on('error', () => undefined);
    await client.connect();
    try {
      await migrateServices({ client, services, logger });
    } finally {
      await client.end().catch(() => undefined);
    }
    logger.info('migrations done', {
      services: services.map((service) => service.name),
    });
    return EXIT_OK;
  } catch (error) {
    if (error instanceof ConfigError) {
      // Names and reasons only: a ConfigError never holds a value.
      logger.error('configuration is invalid', { issues: error.issues });
    } else {
      logger.error('migrations failed', { err: error });
    }
    return EXIT_FAILED;
  }
};
