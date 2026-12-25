import 'reflect-metadata';
import { ConfigError } from '@hk/platform/config';
import { createLogger } from '@hk/platform/logger';
import {
  createAdminGatewayParts,
  SERVICE_NAME,
  settingsFrom,
} from './app/admin-gateway-parts';
import { readAdminGatewayConfig } from './app/config';
import { createAdminGatewayApp } from './app/create-app';

/** The admin gateway: what HK's staff reach (ADR 0121). */
const start = async (): Promise<void> => {
  let logger = createLogger({ service: SERVICE_NAME });
  try {
    const config = readAdminGatewayConfig(process.env);
    logger = createLogger({
      service: SERVICE_NAME,
      level: config.LOG_LEVEL,
      environment: config.NODE_ENV,
    });
    const parts = createAdminGatewayParts(settingsFrom(config), logger);
    const app = await createAdminGatewayApp(parts);
    await app.listen(config.PORT);
    const address = app.getHttpServer().address() as { port: number } | null;
    logger.info('listening', {
      port: address?.port ?? config.PORT,
      // How many, never which: the networks are the deployment's.
      allowedNetworks: config.ADMIN_ALLOWED_NETWORKS.length,
    });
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
