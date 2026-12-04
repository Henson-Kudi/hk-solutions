import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { ConfigError } from '@hk/platform/config';
import { loadMigrations, type Migration } from '@hk/platform/db';

/**
 * The services this migrator can migrate.
 *
 * The migrator carries no code of any service. Its build copies each
 * service's migrations into `migrations/<service>/`, and that folder is all
 * it knows of a service. The rest follows from the name (ADR 0004):
 * the schema is called as the service, and its tables are owned by
 * `hk_<service>_owner`.
 */
export interface MigratedService {
  /** As in HK_SERVICES: "core". */
  name: string;
  schema: string;
  /** The role that owns the schema. Migrations run as it. */
  ownerRole: string;
  load(): Promise<Migration[]>;
}

/** Also what makes a name safe to put in a statement. */
const SERVICE_NAME = /^[a-z][a-z0-9_]*$/;

/** Products keep their own data but refer to core's, so core goes first. */
const FIRST = 'core';

/** Service names in the order they are migrated: core, then the rest by name. */
export const inMigrationOrder = (names: readonly string[]): string[] =>
  [...names].sort((a, b) => {
    if (a === b) return 0;
    if (a === FIRST) return -1;
    if (b === FIRST) return 1;
    return a < b ? -1 : 1;
  });

export const serviceAt = (
  name: string,
  directory: string,
): MigratedService => ({
  name,
  schema: name,
  ownerRole: `hk_${name}_owner`,
  load: () => loadMigrations(directory),
});

/** Every service with a folder of migrations under `root`, in the order they are migrated. */
export const findServices = async (
  root: string,
): Promise<MigratedService[]> => {
  const entries = await readdir(root, { withFileTypes: true });
  return inMigrationOrder(
    entries
      .filter((entry) => entry.isDirectory() && SERVICE_NAME.test(entry.name))
      .map((entry) => entry.name),
  ).map((name) => serviceAt(name, join(root, name)));
};

/**
 * The services asked for, in the order they are migrated whatever the order
 * they were named in. A name this migrator has no migrations for is refused
 * before anything is touched.
 */
export const selectServices = (
  available: readonly MigratedService[],
  names: readonly string[],
): MigratedService[] => {
  const wanted = new Set(names);
  for (const name of wanted) {
    if (!available.some((service) => service.name === name)) {
      throw new ConfigError([
        {
          key: 'HK_SERVICES',
          message: `names a service this migrator has no migrations for; it has: ${available.map((service) => service.name).join(', ')}`,
        },
      ]);
    }
  }
  return available.filter((service) => wanted.has(service.name));
};
