import { sql, type SQL } from 'drizzle-orm';
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';

/**
 * Transaction-scoped advisory locks, named within a schema.
 *
 * Postgres advisory locks belong to the whole database, not to a schema.
 * A lock named only after what it guards ("ledger:calendar:<business>")
 * would therefore meet a lock of the same name taken for tables in another
 * schema. In production each service has one schema, so that never
 * happens; in tests, every file has its own schema and reuses the same
 * invented ids, so test files running at once blocked each other and
 * deadlocked (CI, 30 Nov to 2 Dec 2026).
 *
 * So a lock's name starts with the schema of the table it guards. Within
 * a schema it is exactly as strict as before.
 */

/** Anything that runs a statement: a transaction. */
export interface StatementRunner {
  execute(query: SQL): Promise<unknown>;
}

/** The full name of a lock on `name`, within the schema of `table`. */
export const advisoryLockKey = (table: PgTable, name: string): string =>
  `${getTableConfig(table).schema ?? 'public'}:${name}`;

/**
 * Takes the lock until the transaction ends. `shared` lets other shared
 * holders in, and keeps an exclusive one out.
 */
export const takeAdvisoryLock = async (
  transaction: StatementRunner,
  table: PgTable,
  name: string,
  mode: 'exclusive' | 'shared' = 'exclusive',
): Promise<void> => {
  const key = advisoryLockKey(table, name);
  await transaction.execute(
    mode === 'shared'
      ? sql`select pg_advisory_xact_lock_shared(hashtextextended(${key}, 0))`
      : sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`,
  );
};
