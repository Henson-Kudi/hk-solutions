import 'reflect-metadata';
import { join } from 'node:path';
import { ConfigError } from '@hk/platform/config';
import { loadMigrations } from '@hk/platform/db';
import { createLogger } from '@hk/platform/logger';
import { readCoreConfig } from './app/config';
import { createCoreParts, SERVICE_NAME, settingsFrom } from './app/core-parts';
import { runStartPlatform } from './app/start-platform-command';

/**
 * The first administrator's invitation (ADR 0120), as a command run in
 * core's container, with core's configuration:
 *
 *   node start-platform.js --email <work email> --name "<full name>"
 *
 * See start-platform-command.ts. It needs the schema migrated first; it
 * never migrates (ADR 0061).
 */
const start = async (): Promise<void> => {
  let logger = createLogger({ service: SERVICE_NAME });
  try {
    const config = readCoreConfig(process.env);
    logger = createLogger({
      service: SERVICE_NAME,
      level: config.LOG_LEVEL,
      environment: config.NODE_ENV,
    });
    const migrations = await loadMigrations(
      join(__dirname, 'migrations', 'core'),
    );
    const settings = settingsFrom(config, migrations);
    process.exitCode = await runStartPlatform(
      {
        argv: process.argv.slice(2),
        out: (text) => process.stdout.write(text),
        log: {
          info: (message, fields) => logger.info(message, fields),
          error: (message, fields) => logger.error(message, fields),
        },
      },
      () => {
        const parts = createCoreParts(settings, logger);
        return {
          staff: parts.core.staff,
          staffInviteLink: settings.staffInviteLink,
          close: parts.close,
        };
      },
    );
  } catch (error) {
    if (error instanceof ConfigError) {
      // Names and reasons only: a ConfigError never holds a value.
      logger.error('configuration is invalid', { issues: error.issues });
    } else {
      logger.error('the command could not start', { err: error });
    }
    process.exitCode = 1;
  }
};

void start();
