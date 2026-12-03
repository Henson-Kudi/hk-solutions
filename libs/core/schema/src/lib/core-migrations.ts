import { join } from 'node:path';
import { loadMigrations, type Migration } from '@hk/platform/db';

/**
 * Where core's migrations are: beside this lib's code, both in the source
 * tree and in its build, which copies the .sql files.
 */
export const CORE_MIGRATIONS_DIRECTORY = join(__dirname, '..', 'migrations');

/** Core's migrations, in order, for the migrator and for a service's start-up check. */
export const loadCoreMigrations = (): Promise<Migration[]> =>
  loadMigrations(CORE_MIGRATIONS_DIRECTORY);
