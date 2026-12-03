import { pgSchema } from 'drizzle-orm/pg-core';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';
import {
  CORE_APP_ROLE,
  CORE_SCHEMA,
  coreIntegrityStatements,
  coreTables,
} from '../lib/core-schema';

/**
 * Writing the next migration (ADR 0062). Used by
 * tools/scripts/core-migration.mjs and by this lib's tests, never by a
 * running service: it needs drizzle-kit, which is a development tool.
 *
 * drizzle-kit works out a migration by comparing two descriptions of the
 * tables, which it calls snapshots: the one stored when the last migration
 * was written, and the one of the definitions as they are now.
 */

/** drizzle-kit's description of a set of tables. */
export type Snapshot = ReturnType<typeof generateDrizzleJson>;

const FIXED_ID = '00000000-0000-0000-0000-000000000000';

/**
 * The definitions as they are now. drizzle-kit gives each snapshot a random
 * id, which we do not use: it is fixed, so the stored file only changes
 * when a table does.
 */
export const currentSnapshot = (): Snapshot => {
  const schema = pgSchema(CORE_SCHEMA);
  return {
    ...generateDrizzleJson({ schema, ...coreTables(schema) }),
    id: FIXED_ID,
    prevId: FIXED_ID,
  };
};

const terminated = (statement: string): string => {
  const trimmed = statement.trim();
  return trimmed.endsWith(';') ? trimmed : `${trimmed};`;
};

/**
 * The SQL that takes a database from `previous` to the definitions as they
 * are now, one statement per entry. Empty when nothing changed.
 *
 * With no `previous` it is the first migration: every table, then what the
 * tables need beyond their definitions. The schema itself is not created:
 * deploy/sql/bootstrap.sql does that, with the roles.
 */
export const nextMigrationStatements = async (
  previous: Snapshot | undefined,
): Promise<string[]> => {
  const statements = (
    await generateMigration(
      previous ?? generateDrizzleJson({}),
      currentSnapshot(),
    )
  ).filter((statement) => !/^\s*create\s+schema\b/i.test(statement));
  const beyond =
    previous === undefined
      ? coreIntegrityStatements({ schema: CORE_SCHEMA, appRole: CORE_APP_ROLE })
      : [];
  return [...statements, ...beyond].map(terminated);
};
