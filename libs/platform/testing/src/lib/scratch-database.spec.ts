import { Client } from 'pg';
import { postgresTestUrl } from './postgres-test-schema';
import {
  createScratchDatabase,
  type ScratchDatabase,
} from './scratch-database';

const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describe('createScratchDatabase', () => {
  it.each(['bad; drop', 'Core', 'core_', '_core', 'core__x', ''])(
    'refuses the prefix %j',
    async (prefix) => {
      await expect(
        createScratchDatabase({ adminUrl: 'postgres://unused', prefix }),
      ).rejects.toThrow(/lower-case letters and underscores/);
    },
  );
});

describeWithPostgres('createScratchDatabase against a real PostgreSQL', () => {
  const exists = async (name: string): Promise<boolean> => {
    const admin = new Client({ connectionString: adminUrl });
    await admin.connect();
    try {
      const found = await admin.query(
        'select 1 from pg_database where datname = $1',
        [name],
      );
      return found.rowCount === 1;
    } finally {
      await admin.end();
    }
  };

  it('makes a database of its own, runs the setup in it, and drops it', async () => {
    const scratch = await createScratchDatabase({
      adminUrl: adminUrl as string,
      prefix: 'scratch_one',
      setup:
        'create table made_by_setup (id int); insert into made_by_setup values (7);',
    });
    try {
      expect(scratch.name).toMatch(/^spec_scratch_one_[a-z0-9]+_[a-z0-9]+$/);
      expect(await exists(scratch.name)).toBe(true);

      const here = await scratch.client.query<{ name: string; id: number }>(
        'select current_database() as name, id from made_by_setup',
      );
      expect(here.rows).toEqual([{ name: scratch.name, id: 7 }]);

      // The URL leads to the same database, for code that connects itself.
      const other = new Client({ connectionString: scratch.url });
      await other.connect();
      try {
        const seen = await other.query('select id from made_by_setup');
        expect(seen.rowCount).toBe(1);
      } finally {
        await other.end();
      }
    } finally {
      await scratch.drop();
    }
    expect(await exists(scratch.name)).toBe(false);
  }, 60_000);

  it('drops the database even while somebody is still connected', async () => {
    const scratch = await createScratchDatabase({
      adminUrl: adminUrl as string,
      prefix: 'scratch_busy',
    });
    const lingering = new Client({ connectionString: scratch.url });
    // The server ends this connection; that must not stop the test run.
    lingering.on('error', () => undefined);
    await lingering.connect();

    await scratch.drop();

    expect(await exists(scratch.name)).toBe(false);
    await lingering.end().catch(() => undefined);
  }, 60_000);

  it('leaves no database behind when the setup fails', async () => {
    const before = Date.now();
    await expect(
      createScratchDatabase({
        adminUrl: adminUrl as string,
        prefix: 'scratch_broken',
        setup: 'select * from a_table_that_is_not_there',
      }),
    ).rejects.toThrow(/a_table_that_is_not_there/);

    const admin = new Client({ connectionString: adminUrl });
    await admin.connect();
    try {
      const left = await admin.query<{ datname: string }>(
        "select datname from pg_database where datname like 'spec\\_scratch\\_broken\\_%'",
      );
      const mine = left.rows.filter(({ datname }) => {
        const stamp = parseInt(datname.split('_')[3] ?? '', 36);
        return stamp >= before;
      });
      expect(mine).toEqual([]);
    } finally {
      await admin.end();
    }
  }, 60_000);

  it('runs one setup at a time on a server', async () => {
    // What the bootstrap file does: create a role unless it is there. Roles
    // belong to the whole server. Without turns, the second copy finds no
    // such role, waits for the first to finish, and then fails on a
    // duplicate that "unless it is there" does not expect.
    const role = `spec_scratch_turn_${Date.now().toString(36)}`;
    const setup = `
      do $$ begin
        create role ${role} nologin;
      exception when duplicate_object then null;
      end $$;
      select pg_sleep(0.5);`;
    const made: ScratchDatabase[] = [];

    try {
      const both = await Promise.allSettled(
        ['scratch_first', 'scratch_second'].map((prefix) =>
          createScratchDatabase({
            adminUrl: adminUrl as string,
            prefix,
            setup,
          }),
        ),
      );
      for (const result of both) {
        if (result.status === 'fulfilled') made.push(result.value);
      }

      expect(both.map((result) => result.status)).toEqual([
        'fulfilled',
        'fulfilled',
      ]);
    } finally {
      await Promise.all(made.map((scratch) => scratch.drop()));
      const admin = new Client({ connectionString: adminUrl });
      await admin.connect();
      try {
        await admin.query(`drop role if exists ${role}`);
      } finally {
        await admin.end();
      }
    }
  }, 60_000);
});
