import { runMigrations, type MigrationReport } from '@hk/platform/db';
import type { Logger } from '@hk/platform/logger';
import type { ClientBase } from 'pg';
import type { MigratedService } from './services';

export interface ServiceReport extends MigrationReport {
  service: string;
}

export interface MigrateServicesOptions {
  /**
   * One connection, logged in as the migrator's role. That role owns
   * nothing; it is a member of each schema's owner (deploy/sql/bootstrap.sql).
   */
  client: ClientBase;
  /** In the order they are to be migrated. */
  services: readonly MigratedService[];
  logger: Logger;
}

/**
 * Brings each service's schema up to this release, one after the other.
 *
 * For each service the connection becomes the role that owns its schema,
 * and only for as long as that service's migrations run. The first failure
 * stops everything: the services after it are not tried.
 */
export const migrateServices = async (
  options: MigrateServicesOptions,
): Promise<ServiceReport[]> => {
  const { client, services, logger } = options;
  const reports: ServiceReport[] = [];
  for (const service of services) {
    const migrations = await service.load();
    // The name is letters, digits and underscores: see findServices.
    await client.query(`set role "${service.ownerRole}"`);
    try {
      const report = await runMigrations({
        client,
        schema: service.schema,
        migrations,
        logger,
      });
      // Not "service": on every line that is the app writing it, "migrator".
      logger.info('service migrated', {
        schema: service.schema,
        known: migrations.length,
        applied: report.applied.length,
        ahead: report.ahead.length,
      });
      reports.push({ service: service.name, ...report });
    } finally {
      // After a failed statement the session can still do this. If the
      // connection itself is gone, so is the role.
      await client.query('reset role').catch(() => undefined);
    }
  }
  return reports;
};
