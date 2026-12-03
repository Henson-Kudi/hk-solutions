import { createMemoryLogger } from '@hk/platform/logger';
import { isDomainError } from '@hk/platform/universal';
import { Client } from 'pg';
import {
  MIGRATIONS_TABLE,
  migrationChecksum,
  readMigrationStatus,
  runMigrations,
  type Migration,
} from './migrate';

/**
 * These tests need a real PostgreSQL. They run when HK_TEST_DATABASE_URL is
 * set (see database.integration.spec.ts). Each test has its own schema.
 */
const adminUrl = process.env['HK_TEST_DATABASE_URL'];
const describeWithPostgres = adminUrl ? describe : describe.skip;

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres('running migrations on PostgreSQL', () => {
  let client: Client;
  let other: Client;
  let schema: string;
  let serial = 0;

  const connect = async (): Promise<Client> => {
    const connection = new Client({ connectionString: adminUrl });
    await connection.connect();
    return connection;
  };

  /** The migrations of a first release: two tables. */
  const firstRelease = (): Migration[] => [
    {
      name: '0001_customers',
      sql: `create table ${schema}.customers (id int primary key, name text not null);`,
    },
    {
      name: '0002_orders',
      sql: `create table ${schema}.orders (id int primary key);
            create index orders_id on ${schema}.orders (id);`,
    },
  ];

  const tablesIn = async (): Promise<string[]> =>
    (
      await client.query(
        `select table_name from information_schema.tables
          where table_schema = $1 order by table_name`,
        [schema],
      )
    ).rows.map((row) => row.table_name as string);

  const history = async (): Promise<string[]> =>
    (
      await client.query(
        `select name from ${schema}.${MIGRATIONS_TABLE} order by name`,
      )
    ).rows.map((row) => row.name as string);

  const failure = async (
    run: () => Promise<unknown>,
  ): Promise<{ code: string; migration: unknown; cause: unknown }> => {
    try {
      await run();
    } catch (error) {
      if (!isDomainError(error)) throw error;
      return {
        code: error.code,
        migration: error.details['migration'],
        cause: error.cause,
      };
    }
    throw new Error('was not refused');
  };

  beforeAll(async () => {
    client = await connect();
    other = await connect();
  });

  beforeEach(async () => {
    serial += 1;
    schema = `spec_migrate_${Date.now().toString(36)}_${serial}`;
    await client.query(`create schema ${schema}`);
  });

  afterEach(async () => {
    await client.query(`drop schema if exists ${schema} cascade`);
  });

  afterAll(async () => {
    await client.end();
    await other.end();
  });

  it('applies every migration to a new schema, in order, and records each', async () => {
    const migrations = firstRelease();
    const report = await runMigrations({ client, schema, migrations });

    expect(report).toEqual({
      applied: ['0001_customers', '0002_orders'],
      ahead: [],
    });
    expect(await tablesIn()).toEqual([MIGRATIONS_TABLE, 'customers', 'orders']);
    const rows = await client.query(
      `select name, checksum, applied_at from ${schema}.${MIGRATIONS_TABLE} order by name`,
    );
    expect(rows.rows.map(({ name, checksum }) => ({ name, checksum }))).toEqual(
      migrations.map(({ name, sql }) => ({
        name,
        checksum: migrationChecksum(sql),
      })),
    );
    expect(rows.rows[0].applied_at).toBeInstanceOf(Date);
  });

  it('applies nothing the second time', async () => {
    await runMigrations({ client, schema, migrations: firstRelease() });
    await client.query(`insert into ${schema}.customers values (1, 'kept')`);

    expect(
      await runMigrations({ client, schema, migrations: firstRelease() }),
    ).toEqual({ applied: [], ahead: [] });
    expect(await history()).toEqual(['0001_customers', '0002_orders']);
    expect(
      (await client.query(`select name from ${schema}.customers`)).rows,
    ).toEqual([{ name: 'kept' }]);
  });

  it('applies only what a later release adds', async () => {
    await runMigrations({ client, schema, migrations: firstRelease() });
    const later: Migration[] = [
      ...firstRelease(),
      {
        name: '0003_customer_phone',
        sql: `alter table ${schema}.customers add column phone text;`,
      },
    ];

    expect(await runMigrations({ client, schema, migrations: later })).toEqual({
      applied: ['0003_customer_phone'],
      ahead: [],
    });
    await client.query(
      `insert into ${schema}.customers (id, name, phone) values (1, 'a', 'b')`,
    );
  });

  it('treats a checkout with other line endings as the same migration', async () => {
    const unix: Migration[] = [
      {
        name: '0001_customers',
        sql: `create table ${schema}.customers (\n  id int primary key\n);\n`,
      },
    ];
    const windows = unix.map(({ name, sql }) => ({
      name,
      sql: sql.replace(/\n/g, '\r\n'),
    }));
    await runMigrations({ client, schema, migrations: windows });

    expect(await runMigrations({ client, schema, migrations: unix })).toEqual({
      applied: [],
      ahead: [],
    });
  });

  it('rolls a failing migration back whole, keeps the ones before and tries none after', async () => {
    const migrations: Migration[] = [
      ...firstRelease(),
      {
        name: '0003_broken',
        sql: `create table ${schema}.half_made (id int primary key);
              alter table ${schema}.no_such_table add column x int;`,
      },
      {
        name: '0004_never_tried',
        sql: `create table ${schema}.never_made (id int primary key);`,
      },
    ];

    const refused = await failure(() =>
      runMigrations({ client, schema, migrations }),
    );
    expect(refused.code).toBe('MIGRATION_FAILED');
    expect(refused.migration).toBe('0003_broken');
    expect(String(refused.cause)).toContain('no_such_table');
    expect(await tablesIn()).toEqual([MIGRATIONS_TABLE, 'customers', 'orders']);
    expect(await history()).toEqual(['0001_customers', '0002_orders']);
  });

  it('keeps nothing of a migration whose history row cannot be written', async () => {
    await runMigrations({ client, schema, migrations: firstRelease() });
    // Its own statements all work, but it leaves the history table unable
    // to take its row.
    const migrations: Migration[] = [
      ...firstRelease(),
      {
        name: '0003_things',
        sql: `create table ${schema}.things (id int primary key);
              alter table ${schema}.${MIGRATIONS_TABLE} add column note text not null default 'x';
              alter table ${schema}.${MIGRATIONS_TABLE} alter column note drop default;`,
      },
    ];

    const refused = await failure(() =>
      runMigrations({ client, schema, migrations }),
    );
    expect(refused.code).toBe('MIGRATION_FAILED');
    expect(refused.migration).toBe('0003_things');
    expect(await tablesIn()).toEqual([MIGRATIONS_TABLE, 'customers', 'orders']);
    expect(await history()).toEqual(['0001_customers', '0002_orders']);
  });

  it('carries on from where it stopped once the failing migration is put right', async () => {
    const broken: Migration = {
      name: '0003_things',
      sql: `create table ${schema}.things (id int primary key);
            select no_such_function();`,
    };
    await failure(() =>
      runMigrations({
        client,
        schema,
        migrations: [...firstRelease(), broken],
      }),
    );
    // It was never applied, so it may still be changed.
    const fixed: Migration = {
      name: '0003_things',
      sql: `create table ${schema}.things (id int primary key);`,
    };

    expect(
      await runMigrations({
        client,
        schema,
        migrations: [...firstRelease(), fixed],
      }),
    ).toEqual({ applied: ['0003_things'], ahead: [] });
    expect(await tablesIn()).toContain('things');
  });

  it('refuses a migration changed after it was applied, and applies nothing new', async () => {
    await runMigrations({ client, schema, migrations: firstRelease() });
    const [first, second] = firstRelease() as [Migration, Migration];
    const edited: Migration[] = [
      { name: first.name, sql: `${first.sql} -- edited` },
      second,
      {
        name: '0003_more',
        sql: `create table ${schema}.more (id int primary key);`,
      },
    ];

    const refused = await failure(() =>
      runMigrations({ client, schema, migrations: edited }),
    );
    expect(refused.code).toBe('MIGRATION_CHANGED');
    expect(refused.migration).toBe('0001_customers');
    expect(await tablesIn()).not.toContain('more');
    expect(await history()).toEqual(['0001_customers', '0002_orders']);
  });

  it('refuses a database migrated with another history', async () => {
    await runMigrations({ client, schema, migrations: firstRelease() });
    const [first] = firstRelease() as [Migration];
    const another: Migration[] = [
      first,
      {
        name: '0002_invoices',
        sql: `create table ${schema}.invoices (id int primary key);`,
      },
    ];

    const refused = await failure(() =>
      runMigrations({ client, schema, migrations: another }),
    );
    expect(refused.code).toBe('MIGRATION_HISTORY_MISMATCH');
    expect(await tablesIn()).not.toContain('invoices');
  });

  it('changes nothing in a database a newer release has migrated', async () => {
    await runMigrations({ client, schema, migrations: firstRelease() });
    const memory = createMemoryLogger();
    const older = firstRelease().slice(0, 1);

    expect(
      await runMigrations({
        client,
        schema,
        migrations: older,
        logger: memory.logger,
      }),
    ).toEqual({ applied: [], ahead: ['0002_orders'] });
    expect(await tablesIn()).toEqual([MIGRATIONS_TABLE, 'customers', 'orders']);
    expect(memory.entries.map((entry) => entry.message)).toEqual([
      'database is ahead of this release',
    ]);
  });

  it('refuses a list that is out of order before touching the database', async () => {
    const refused = await failure(() =>
      runMigrations({
        client,
        schema,
        migrations: [...firstRelease()].reverse(),
      }),
    );
    expect(refused.code).toBe('MIGRATION_ORDER_INVALID');
    expect(await tablesIn()).toEqual([]);
  });

  it.each(['Core', 'core; drop schema public', 'co"re', '', '1core'])(
    'refuses the schema name "%s"',
    async (name) => {
      const refused = await failure(() =>
        runMigrations({ client, schema: name, migrations: firstRelease() }),
      );
      expect(refused.code).toBe('MIGRATION_SCHEMA_INVALID');
    },
  );

  it('lets one runner work on a schema at a time: the second waits, then has nothing to do', async () => {
    // Slow enough for the second runner to arrive while the first works.
    const migrations: Migration[] = [
      {
        name: '0001_customers',
        sql: `select pg_sleep(0.4);
              create table ${schema}.customers (id int primary key);`,
      },
      {
        name: '0002_orders',
        sql: `create table ${schema}.orders (id int primary key);`,
      },
    ];

    const [first, second] = await Promise.all([
      runMigrations({ client, schema, migrations }),
      runMigrations({ client: other, schema, migrations }),
    ]);

    expect([...first.applied, ...second.applied].sort()).toEqual([
      '0001_customers',
      '0002_orders',
    ]);
    expect([first.applied.length, second.applied.length].sort()).toEqual([
      0, 2,
    ]);
    expect(await history()).toEqual(['0001_customers', '0002_orders']);
  });

  it('gives its turn up when it fails, so the next runner is not left waiting', async () => {
    await failure(() =>
      runMigrations({
        client,
        schema,
        migrations: [
          { name: '0001_broken', sql: 'select no_such_function();' },
        ],
      }),
    );

    expect(
      await runMigrations({
        client: other,
        schema,
        migrations: firstRelease(),
      }),
    ).toEqual({ applied: ['0001_customers', '0002_orders'], ahead: [] });
  });

  it('gives a migration up when it would wait too long for a lock, and applies it later', async () => {
    await runMigrations({ client, schema, migrations: firstRelease() });
    const later: Migration[] = [
      ...firstRelease(),
      {
        name: '0003_customer_phone',
        sql: `alter table ${schema}.customers add column phone text;`,
      },
    ];
    // Someone is in the middle of using the table.
    await other.query('begin');
    await other.query(
      `lock table ${schema}.customers in access exclusive mode`,
    );
    try {
      const refused = await failure(() =>
        runMigrations({
          client,
          schema,
          migrations: later,
          lockTimeoutMs: 200,
        }),
      );
      expect(refused.code).toBe('MIGRATION_FAILED');
      expect(refused.migration).toBe('0003_customer_phone');
      expect(String(refused.cause)).toContain('lock timeout');
    } finally {
      await other.query('rollback');
    }
    expect(await history()).toEqual(['0001_customers', '0002_orders']);

    expect(
      await runMigrations({
        client,
        schema,
        migrations: later,
        lockTimeoutMs: 200,
      }),
    ).toEqual({ applied: ['0003_customer_phone'], ahead: [] });
  });

  it('does not keep the lock wait limit on the connection afterwards', async () => {
    await runMigrations({
      client,
      schema,
      migrations: firstRelease(),
      lockTimeoutMs: 200,
    });
    expect((await client.query('show lock_timeout')).rows[0].lock_timeout).toBe(
      '0',
    );
  });

  it('logs each migration it applies, by name', async () => {
    const memory = createMemoryLogger();
    await runMigrations({
      client,
      schema,
      migrations: firstRelease(),
      logger: memory.logger,
    });
    expect(
      memory.entries.map((entry) => [entry.message, entry['migration']]),
    ).toEqual([
      ['migration applied', '0001_customers'],
      ['migration applied', '0002_orders'],
    ]);
  });

  describe('reading the status', () => {
    it('says everything is pending for a schema never migrated, and creates nothing', async () => {
      const migrations = firstRelease();
      expect(await readMigrationStatus({ client, schema, migrations })).toEqual(
        { pending: migrations, ahead: [] },
      );
      expect(await tablesIn()).toEqual([]);
    });

    it('says what is still to apply', async () => {
      await runMigrations({ client, schema, migrations: firstRelease() });
      const extra: Migration = {
        name: '0003_more',
        sql: `create table ${schema}.more (id int primary key);`,
      };

      expect(
        await readMigrationStatus({
          client,
          schema,
          migrations: [...firstRelease(), extra],
        }),
      ).toEqual({ pending: [extra], ahead: [] });
      expect(await tablesIn()).not.toContain('more');
    });

    it('says nothing is pending once the schema is up to date', async () => {
      await runMigrations({ client, schema, migrations: firstRelease() });
      expect(
        await readMigrationStatus({
          client,
          schema,
          migrations: firstRelease(),
        }),
      ).toEqual({ pending: [], ahead: [] });
    });

    it('says when the database is ahead', async () => {
      await runMigrations({ client, schema, migrations: firstRelease() });
      expect(
        await readMigrationStatus({
          client,
          schema,
          migrations: firstRelease().slice(0, 1),
        }),
      ).toEqual({ pending: [], ahead: ['0002_orders'] });
    });

    it('refuses a changed migration as running would', async () => {
      await runMigrations({ client, schema, migrations: firstRelease() });
      const [first, second] = firstRelease() as [Migration, Migration];
      const refused = await failure(() =>
        readMigrationStatus({
          client,
          schema,
          migrations: [first, { name: second.name, sql: '-- edited' }],
        }),
      );
      expect(refused.code).toBe('MIGRATION_CHANGED');
    });

    it('does not wait for a runner that is at work', async () => {
      const slow: Migration[] = [
        {
          name: '0001_customers',
          sql: `select pg_sleep(0.5);
                create table ${schema}.customers (id int primary key);`,
        },
      ];
      const running = runMigrations({ client, schema, migrations: slow });
      const startedAt = Date.now();
      const status = await readMigrationStatus({
        client: other,
        schema,
        migrations: slow,
      });
      const waited = Date.now() - startedAt;
      await running;

      expect(status.pending.map(({ name }) => name)).toEqual([
        '0001_customers',
      ]);
      expect(waited).toBeLessThan(400);
    });
  });
});
