import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Logger } from '@hk/platform/logger';
import { DomainError } from '@hk/platform/universal';
import type { ClientBase } from 'pg';

/**
 * Applying a service's migrations (ADR 0061).
 *
 * A migration is one SQL file. The runner applies the ones a database has
 * not had yet, in order, each in its own transaction together with the row
 * that says it was applied. It only goes forward: there is no "down".
 *
 * It is run by apps/migrator, connected as the role that owns the schema.
 * A service never runs it on start.
 */

/** One step of a service's schema history. */
export interface Migration {
  /** Four digits, an underscore and a short name: "0007_add_due_date". */
  name: string;
  sql: string;
}

export const MIGRATION_ERRORS = {
  SCHEMA_INVALID: 'MIGRATION_SCHEMA_INVALID',
  NAME_INVALID: 'MIGRATION_NAME_INVALID',
  ORDER_INVALID: 'MIGRATION_ORDER_INVALID',
  CHANGED: 'MIGRATION_CHANGED',
  HISTORY_MISMATCH: 'MIGRATION_HISTORY_MISMATCH',
  FAILED: 'MIGRATION_FAILED',
} as const;

const refuse = (
  code: string,
  message: string,
  details: Record<string, string> = {},
  cause?: unknown,
): DomainError =>
  new DomainError(code, message, {
    kind: 'invariant',
    details,
    ...(cause === undefined ? {} : { cause }),
  });

const SCHEMA_NAME = /^[a-z][a-z0-9_]*$/;
const MIGRATION_NAME = /^(\d{4})_[a-z0-9]+(_[a-z0-9]+)*$/;

/** The table that records what was applied, in the service's own schema. */
export const MIGRATIONS_TABLE = '__migrations';

/**
 * What identifies a migration's content. Line endings do not count, so a
 * file checked out on Windows is the same migration as on Linux.
 */
export const migrationChecksum = (sql: string): string =>
  createHash('sha256').update(sql.replace(/\r\n/g, '\n'), 'utf8').digest('hex');

/**
 * Refuses a list that could not be a history: a name of the wrong shape, a
 * number used twice, or a list that is not in order.
 */
export const assertMigrationList = (migrations: readonly Migration[]): void => {
  let previous = '';
  for (const { name } of migrations) {
    const number = MIGRATION_NAME.exec(name)?.[1];
    if (number === undefined) {
      throw refuse(
        MIGRATION_ERRORS.NAME_INVALID,
        'A migration is named with four digits, an underscore and lower-case words.',
        { migration: name },
      );
    }
    if (number <= previous) {
      throw refuse(
        MIGRATION_ERRORS.ORDER_INVALID,
        'Migrations must be listed in order, and each number used once.',
        { migration: name },
      );
    }
    previous = number;
  }
};

/** A row of the history table. */
export interface AppliedMigration {
  name: string;
  checksum: string;
}

export interface MigrationPlan {
  /** Not applied yet, in the order they will be. */
  pending: Migration[];
  /**
   * Applied by a newer release than this one. The database is ahead, which
   * is what a roll-back of the code looks like: nothing is done about them.
   */
  ahead: string[];
}

/**
 * Compares what this release knows with what the database has had.
 *
 * The two must tell the same story as far as both go. One may then be
 * longer than the other, never both.
 */
export const planMigrations = (
  known: readonly Migration[],
  applied: readonly AppliedMigration[],
): MigrationPlan => {
  assertMigrationList(known);
  const shared = Math.min(known.length, applied.length);
  for (let index = 0; index < shared; index += 1) {
    const mine = known[index] as Migration;
    const theirs = applied[index] as AppliedMigration;
    if (mine.name !== theirs.name) {
      throw refuse(
        MIGRATION_ERRORS.HISTORY_MISMATCH,
        'The database was migrated with a different history than this release has.',
        { expected: mine.name, found: theirs.name },
      );
    }
    if (migrationChecksum(mine.sql) !== theirs.checksum) {
      throw refuse(
        MIGRATION_ERRORS.CHANGED,
        'A migration was changed after it was applied. Add a new migration instead.',
        { migration: mine.name },
      );
    }
  }
  return {
    pending: known.slice(shared),
    ahead: applied.slice(shared).map((row) => row.name),
  };
};

/**
 * Reads a folder of migrations: every `<name>.sql` file in it, in order.
 * Anything else in the folder is left alone.
 */
export const loadMigrations = async (
  directory: string,
): Promise<Migration[]> => {
  const entries = await readdir(directory, { withFileTypes: true });
  const names = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
    .map((entry) => entry.name.slice(0, -'.sql'.length))
    .sort();
  const migrations: Migration[] = [];
  for (const name of names) {
    migrations.push({
      name,
      sql: await readFile(join(directory, `${name}.sql`), 'utf8'),
    });
  }
  assertMigrationList(migrations);
  return migrations;
};

export interface MigrationsTarget {
  /**
   * One connection, not a pool: the lock and each transaction belong to a
   * session. To migrate, it is connected as the role that owns the schema.
   */
  client: ClientBase;
  /** The service's schema, which must exist: "core". */
  schema: string;
  migrations: readonly Migration[];
}

export interface MigrateOptions extends MigrationsTarget {
  /**
   * How long one statement may wait for a lock before the migration is
   * given up. Waiting longer would queue every query behind it. Defaults
   * to 10000.
   */
  lockTimeoutMs?: number;
  logger?: Logger;
}

export interface MigrationReport {
  /** Applied by this run, in order. */
  applied: string[];
  /** Applied by a newer release; left alone. */
  ahead: string[];
}

const historyTable = (schema: string): string => {
  if (!SCHEMA_NAME.test(schema)) {
    throw refuse(
      MIGRATION_ERRORS.SCHEMA_INVALID,
      'A schema name is lower-case letters, digits and underscores.',
    );
  }
  // Checked just above: only [a-z0-9_].
  return `"${schema}"."${MIGRATIONS_TABLE}"`;
};

const readApplied = async (
  client: ClientBase,
  table: string,
): Promise<AppliedMigration[]> =>
  (
    await client.query<AppliedMigration>(
      `select name, checksum from ${table} order by name`,
    )
  ).rows;

/**
 * What a database still lacks, without changing anything. A service asks
 * this when it starts, so it does not serve on a schema older than its code.
 */
export const readMigrationStatus = async (
  target: MigrationsTarget,
): Promise<MigrationPlan> => {
  const table = historyTable(target.schema);
  const exists = await target.client.query<{ found: string | null }>(
    'select to_regclass($1) as found',
    [table],
  );
  const applied =
    exists.rows[0]?.found == null
      ? []
      : await readApplied(target.client, table);
  return planMigrations(target.migrations, applied);
};

/**
 * Brings the schema up to this release.
 *
 * - Only one runner works on a schema at a time. A second one waits, then
 *   finds nothing left to do.
 * - Each migration commits together with its history row, or not at all.
 *   The first failure stops the run; what was applied before it stays.
 * - Nothing is applied when the history disagrees with this release.
 */
export const runMigrations = async (
  options: MigrateOptions,
): Promise<MigrationReport> => {
  const { client, schema, migrations, logger } = options;
  const table = historyTable(schema);
  assertMigrationList(migrations);
  const lockTimeoutMs = Math.max(
    1,
    Math.floor(options.lockTimeoutMs ?? 10_000),
  );
  const lockName = `${schema}:${MIGRATIONS_TABLE}`;

  await client.query('select pg_advisory_lock(hashtextextended($1, 0))', [
    lockName,
  ]);
  try {
    await client.query(
      `create table if not exists ${table} (
         name text primary key,
         checksum text not null,
         applied_at timestamptz not null default now()
       )`,
    );
    const plan = planMigrations(migrations, await readApplied(client, table));
    if (plan.ahead.length > 0) {
      logger?.warn('database is ahead of this release', {
        schema,
        ahead: plan.ahead.length,
      });
    }

    const applied: string[] = [];
    for (const migration of plan.pending) {
      const startedAt = Date.now();
      await client.query('begin');
      try {
        // A whole number worked out above, never input.
        await client.query(`set local lock_timeout = ${lockTimeoutMs}`);
        await client.query(migration.sql);
        await client.query(
          `insert into ${table} (name, checksum) values ($1, $2)`,
          [migration.name, migrationChecksum(migration.sql)],
        );
        await client.query('commit');
      } catch (error) {
        // If the connection is gone the server has rolled back already.
        await client.query('rollback').catch(() => undefined);
        throw refuse(
          MIGRATION_ERRORS.FAILED,
          'A migration failed and was rolled back. Later ones were not tried.',
          { migration: migration.name },
          error,
        );
      }
      applied.push(migration.name);
      logger?.info('migration applied', {
        schema,
        migration: migration.name,
        durationMs: Date.now() - startedAt,
      });
    }
    return { applied, ahead: plan.ahead };
  } finally {
    // The lock also goes when the session ends, so a failure here is not
    // allowed to hide the error that brought us here.
    await client
      .query('select pg_advisory_unlock(hashtextextended($1, 0))', [lockName])
      .catch(() => undefined);
  }
};
