import { Client } from 'pg';

export interface ScratchDatabaseOptions {
  /** A superuser URL: the helper creates and drops a database. */
  adminUrl: string;
  /** Lower-case letters and underscores. Shows in the database's name, to tell suites apart. */
  prefix: string;
  /**
   * SQL to run in the new database before it is handed over, for example
   * deploy/sql/bootstrap.sql. Only one caller on a server runs its setup at a
   * time, because such a file also creates roles, and roles belong to the
   * whole server: two suites creating the same role at the same moment
   * would fail each other.
   */
  setup?: string;
}

export interface ScratchDatabase {
  /** The generated name, for example "spec_core_m1x2_8f3". */
  name: string;
  /** The superuser's URL of the new database. */
  url: string;
  /** A superuser connection to it. */
  client: Client;
  /** Closes the connection and drops the database, whoever is still connected. */
  drop(): Promise<void>;
}

const SETUP_LOCK = 'hk:scratch-database:setup';

/**
 * Creates a throwaway database on the test server.
 *
 * Most suites want createTestSchema, which is quicker. This is for what
 * names things as they are in production (the schema "core", the role
 * "hk_core_app"), so cannot be given a schema of another name.
 */
export const createScratchDatabase = async (
  options: ScratchDatabaseOptions,
): Promise<ScratchDatabase> => {
  if (!/^[a-z]+(_[a-z]+)*$/.test(options.prefix)) {
    throw new Error(
      'Scratch database prefix must be lower-case letters and underscores.',
    );
  }
  const unique = `${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`;
  // Generated here from [a-z0-9_], never from input.
  const name = `spec_${options.prefix}_${unique}`;
  const url = new URL(options.adminUrl);
  url.pathname = `/${name}`;

  const admin = new Client({ connectionString: options.adminUrl });
  await admin.connect();
  let client: Client | undefined;
  try {
    await admin.query(`create database ${name}`);
    client = new Client({ connectionString: url.toString() });
    await client.connect();
    if (options.setup !== undefined) {
      // Advisory locks belong to a database, so the lock is taken in the one
      // every suite shares: the admin's.
      await admin.query('select pg_advisory_lock(hashtextextended($1, 0))', [
        SETUP_LOCK,
      ]);
      await client.query(options.setup);
    }
  } catch (error) {
    await client?.end().catch(() => undefined);
    await admin
      .query(`drop database if exists ${name} with (force)`)
      .catch(() => undefined);
    throw error;
  } finally {
    // Ending the session gives the lock back.
    await admin.end();
  }

  const connected = client;
  return {
    name,
    url: url.toString(),
    client: connected,
    drop: async () => {
      await connected.end().catch(() => undefined);
      const dropper = new Client({ connectionString: options.adminUrl });
      await dropper.connect();
      try {
        await dropper.query(`drop database if exists ${name} with (force)`);
      } finally {
        await dropper.end();
      }
    },
  };
};
