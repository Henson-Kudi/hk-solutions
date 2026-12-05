import { DomainError } from '@hk/platform/universal';
import { Client } from 'pg';
import {
  readMigrationStatus,
  type Migration,
  type MigrationPlan,
} from './migrate';

export interface MigrationsCheckOptions {
  /**
   * Who asks: "core", "core-worker". The connection is named after it, so
   * that it can be told apart in the database's list of connections.
   */
  name: string;
  /** The service's own database URL. Reading the history needs no more. */
  url: string;
  schema: string;
  /** The migrations this release was built with. */
  migrations: readonly Migration[];
  /** For tests. Defaults to asking PostgreSQL. */
  readStatus?: () => Promise<MigrationPlan>;
}

export const MIGRATIONS_PENDING = 'MIGRATIONS_PENDING';

/**
 * Not ready while the schema is older than this code (ADR 0061, ADR 0065).
 * Each server of a service uses it: the one that answers requests and the
 * worker (ADR 0072).
 *
 * A service never migrates itself. It waits: until the migrator has run,
 * /health/ready answers 503, so no request is sent to a server whose code
 * expects tables or columns that are not there yet.
 *
 * A database that is ahead is fine: that is what a roll-back of the code
 * looks like. A history that disagrees with this release is not, and stays
 * not ready.
 *
 * Once the schema is seen to be up to date it is not asked again: a schema
 * only moves forward.
 */
/**
 * A readiness check, in the shape @hk/platform/observability's health
 * registry takes. It is written out here so that this lib does not depend
 * on that one.
 */
export interface MigrationsCheck {
  name: 'migrations';
  kind: 'readiness';
  /** Resolves when the schema has every migration; throws when it has not. */
  check(): Promise<void>;
}

export const createMigrationsCheck = (
  options: MigrationsCheckOptions,
): MigrationsCheck => {
  const readStatus =
    options.readStatus ??
    (async (): Promise<MigrationPlan> => {
      const client = new Client({
        connectionString: options.url,
        application_name: `hk-${options.name}-migrations-check`,
        connectionTimeoutMillis: 1_500,
      });
      // Without a listener, an error on the connection stops the process.
      client.on('error', () => undefined);
      await client.connect();
      try {
        return await readMigrationStatus({
          client,
          schema: options.schema,
          migrations: options.migrations,
        });
      } finally {
        await client.end().catch(() => undefined);
      }
    });

  let upToDate = false;
  return {
    name: 'migrations',
    kind: 'readiness',
    check: async () => {
      if (upToDate) {
        return;
      }
      const plan = await readStatus();
      if (plan.pending.length > 0) {
        throw new DomainError(
          MIGRATIONS_PENDING,
          'The schema is older than this release. Run the migrator.',
          {
            kind: 'invariant',
            details: {
              pending: String(plan.pending.length),
              next: plan.pending[0]?.name ?? '',
            },
          },
        );
      }
      upToDate = true;
    },
  };
};
