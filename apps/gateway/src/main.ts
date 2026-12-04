import 'reflect-metadata';
import { ConfigError } from '@hk/platform/config';
import { createLogger } from '@hk/platform/logger';
import { readGatewayConfig } from './app/config';
import { createGatewayApp } from './app/create-app';
import {
  createGatewayParts,
  SERVICE_NAME,
  settingsFrom,
} from './app/gateway-parts';

/** The gateway: what the outside world reaches (ADR 0063, ADR 0069). */
const start = async (): Promise<void> => {
  let logger = createLogger({ service: SERVICE_NAME });
  try {
    const config = readGatewayConfig(process.env);
    logger = createLogger({
      service: SERVICE_NAME,
      level: config.LOG_LEVEL,
      environment: config.NODE_ENV,
    });
    const parts = createGatewayParts(settingsFrom(config), logger);
    const app = await createGatewayApp(parts);
    await app.listen(config.PORT);
    const address = app.getHttpServer().address() as { port: number } | null;
    logger.info('listening', { port: address?.port ?? config.PORT });
  } catch (error) {
    if (error instanceof ConfigError) {
      // Names and reasons only: a ConfigError never holds a value.
      logger.error('configuration is invalid', { issues: error.issues });
    } else {
      logger.error('the server could not start', { err: error });
    }
    process.exitCode = 1;
  }
};

void start();
