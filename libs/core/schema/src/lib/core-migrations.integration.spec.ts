import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  MIGRATIONS_TABLE,
  findTenantCatalogViolations,
  runMigrations,
} from '@hk/platform/db';
import {
  createScratchDatabase,
  type ScratchDatabase,
} from '@hk/platform/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client } from 'pg';
import { nextMigrationStatements } from '../generate/snapshot';
import { describeSchema } from '../testing/describe-schema';
import { loadCoreMigrations } from './core-migrations';
import {
  CORE_APP_ROLE,
  CORE_OWNER_ROLE,
  CORE_SCHEMA,
  coreExemptTables,
} from './core-schema';

/**
 * These tests need a real PostgreSQL and a superuser URL. They run when
 * HK_TEST_DATABASE_URL is set.
 *
 * The migrations name the schema and the roles as they are in production
 * ("core", "hk_core_app"), so a test schema with another name will not do.
 * Each database here is a scratch one, made for this file and dropped after
 * it. The roles belong to the whole server: the bootstrap file makes them
 * when they are missing, and they are left behind.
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

const BOOTSTRAP = readFileSync(
  join(__dirname, '../../../../../deploy/sql/bootstrap.sql'),
  'utf8',
);

describeWithPostgres("core's migrations on PostgreSQL", () => {
  /** A database built by running the migrations. */
  let migrated: Client;
  /** A database built straight from the table definitions as they are now. */
  let defined: Client;
  const scratches: ScratchDatabase[] = [];
  let firstRun: { applied: string[]; ahead: string[] };

  const scratchDatabase = async (label: string): Promise<Client> => {
    const scratch = await createScratchDatabase({
      adminUrl: adminUrl as string,
      prefix: `core_${label}`,
      setup: BOOTSTRAP,
    });
    scratches.push(scratch);
    return scratch.client;
  };

  /** Runs as the given role, the way the migrator and a service do. */
  const as = async <Result>(
    client: Client,
    role: string,
    run: () => Promise<Result>,
  ): Promise<Result> => {
    await client.query(`set role ${role}`);
    try {
      return await run();
    } finally {
      await client.query('reset role');
    }
  };

  const refusal = async (
    client: Client,
    statement: string,
  ): Promise<string> => {
    try {
      await as(client, CORE_APP_ROLE, () => client.query(statement));
    } catch (error) {
      return String((error as { code?: string }).code);
    }
    return 'allowed';
  };
  const DENIED = '42501';

  beforeAll(async () => {
    migrated = await scratchDatabase('migrated');
    const migrations = await loadCoreMigrations();
    firstRun = await as(migrated, CORE_OWNER_ROLE, () =>
      runMigrations({ client: migrated, schema: CORE_SCHEMA, migrations }),
    );

    defined = await scratchDatabase('defined');
    await as(defined, CORE_OWNER_ROLE, async () => {
      // The history table, which the first migration's grants mention.
      await runMigrations({
        client: defined,
        schema: CORE_SCHEMA,
        migrations: [],
      });
      for (const statement of await nextMigrationStatements(undefined)) {
        await defined.query(statement);
      }
    });
  }, 120_000);

  afterAll(async () => {
    for (const scratch of scratches) {
      await scratch.drop();
    }
    // Dropping a database is slow when the server is busy with other suites.
  }, 120_000);

  it('apply to a database that has only the roles and the empty schema', () => {
    expect(firstRun.applied[0]).toBe('0001_initial');
    expect(firstRun.ahead).toEqual([]);
  });

  it('build exactly what the table definitions describe', async () => {
    // Fails when a table definition and the migrations disagree.
    const fromMigrations = await describeSchema(migrated, CORE_SCHEMA);
    const fromDefinitions = await describeSchema(defined, CORE_SCHEMA);

    expect(fromMigrations.tables.length).toBeGreaterThan(60);
    expect(fromMigrations).toEqual(fromDefinitions);
  });

  it('have nothing left to do the second time', async () => {
    const migrations = await loadCoreMigrations();
    expect(
      await as(migrated, CORE_OWNER_ROLE, () =>
        runMigrations({ client: migrated, schema: CORE_SCHEMA, migrations }),
      ),
    ).toEqual({ applied: [], ahead: [] });
  });

  it('leave every table owned by the owner role, none by the service', async () => {
    const { tables } = await describeSchema(migrated, CORE_SCHEMA);
    expect(
      tables.filter((line) => !line.includes(`: owner ${CORE_OWNER_ROLE},`)),
    ).toEqual([]);
  });

  it('put every table of a business under the tenant policy', async () => {
    const violations = await drizzle(migrated).transaction((transaction) =>
      findTenantCatalogViolations(transaction, CORE_SCHEMA, {
        exempt: coreExemptTables(CORE_SCHEMA),
      }),
    );
    expect(violations).toEqual([]);
  });

  it('install the check that a journal balances', async () => {
    const { triggers, functions } = await describeSchema(migrated, CORE_SCHEMA);
    expect(triggers.map((line) => line.split(':')[0])).toEqual([
      'journal_lines.journal_lines_balanced',
      'journals.journals_balanced',
    ]);
    expect(functions.map((line) => line.split(':')[0])).toEqual([
      'ledger_journal_balanced',
    ]);
  });

  describe('what a service may do, logged in as its own role', () => {
    it('reads and writes rows', async () => {
      const id = '0190a000-0000-7000-8000-000000000001';
      await as(migrated, CORE_APP_ROLE, async () => {
        await migrated.query(
          `insert into core.inbox (consumer, event_id) values ('spec', $1)`,
          [id],
        );
        await migrated.query(
          `update core.inbox set received_at = now() where event_id = $1`,
          [id],
        );
        expect(
          (await migrated.query('select consumer from core.inbox')).rows,
        ).toEqual([{ consumer: 'spec' }]);
        await migrated.query(`delete from core.inbox where event_id = $1`, [
          id,
        ]);
      });
    });

    it.each([
      'create table core.mine (id int)',
      'alter table core.inbox add column extra text',
      'drop table core.inbox',
      'truncate core.inbox',
      'create schema mine',
      'create table public.mine (id int)',
      'alter table core.businesses disable row level security',
      'drop policy tenant_isolation on core.businesses',
    ])('may not change the tables: %s', async (statement) => {
      expect(await refusal(migrated, statement)).toBe(DENIED);
    });

    it.each([
      'audit_events',
      'account_audit_events',
      'journals',
      'journal_lines',
      // HK's tax standings: how past charges were taxed (ADR 0127).
      'billing_tax_standings',
    ])('may not change or remove a row of %s', async (table) => {
      expect(await refusal(migrated, `update core.${table} set id = id`)).toBe(
        DENIED,
      );
      expect(await refusal(migrated, `delete from core.${table}`)).toBe(DENIED);
      expect(await refusal(migrated, `truncate core.${table}`)).toBe(DENIED);
      expect(
        await refusal(migrated, `select count(*) from core.${table}`),
      ).toBe('allowed');
    });

    it('may add to the list of audit chains, and not change or empty it', async () => {
      const table = 'core.audit_chains';
      expect(
        await refusal(
          migrated,
          `insert into ${table} (tenant_id, business_id) values (gen_random_uuid(), gen_random_uuid())`,
        ),
      ).toBe('allowed');
      expect(
        await refusal(migrated, `update ${table} set created_at = now()`),
      ).toBe(DENIED);
      expect(await refusal(migrated, `delete from ${table}`)).toBe(DENIED);
      expect(await refusal(migrated, `truncate ${table}`)).toBe(DENIED);
    });

    it('may read which migrations were applied, and not change that', async () => {
      const history = `core.${MIGRATIONS_TABLE}`;
      expect(await refusal(migrated, `select name from ${history}`)).toBe(
        'allowed',
      );
      expect(
        await refusal(
          migrated,
          `insert into ${history} (name, checksum) values ('9999_x', 'x')`,
        ),
      ).toBe(DENIED);
      expect(
        await refusal(migrated, `update ${history} set checksum = 'x'`),
      ).toBe(DENIED);
      expect(await refusal(migrated, `delete from ${history}`)).toBe(DENIED);
      expect(await refusal(migrated, `truncate ${history}`)).toBe(DENIED);
    });

    it('sees no row of a business without saying which business it works for', async () => {
      const ids = [1, 2, 3].map(
        (n) => `0190a000-0000-7000-8000-00000000010${n}`,
      );
      // As the owner, to whom the policy does not apply.
      await as(migrated, CORE_OWNER_ROLE, () =>
        migrated.query(
          `insert into core.entitlement_claims
             (id, tenant_id, business_id, product, source, included, starts_at, ends_at)
           values ($1, $2, $3, 'sales', 'TRIAL', '{}'::jsonb, now(), now() + interval '1 day')`,
          ids,
        ),
      );
      const count = async (): Promise<number> =>
        Number(
          (
            await migrated.query(
              'select count(*) as n from core.entitlement_claims',
            )
          ).rows[0].n,
        );

      await as(migrated, CORE_APP_ROLE, async () => {
        expect(await count()).toBe(0);
        await migrated.query('begin');
        try {
          await migrated.query(`select set_config('app.tenant_id', $1, true)`, [
            ids[1],
          ]);
          await migrated.query(
            `select set_config('app.business_id', $1, true)`,
            [ids[2]],
          );
          expect(await count()).toBe(1);
        } finally {
          await migrated.query('rollback');
        }
      });
    });
  });

  it("give a contact saved before 0013 its business's country, and keep its address and city", async () => {
    // Every name and id here is invented.
    const before = await scratchDatabase('before_contact_country');
    const migrations = await loadCoreMigrations();
    const upTo = migrations.findIndex((one) => one.name.startsWith('0013_'));
    expect(upTo).toBeGreaterThan(0);
    await as(before, CORE_OWNER_ROLE, () =>
      runMigrations({
        client: before,
        schema: CORE_SCHEMA,
        migrations: migrations.slice(0, upTo),
      }),
    );
    const business = '0190a000-0000-7000-8000-0000000000b1';
    const contact = '0190a000-0000-7000-8000-0000000000c1';
    await before.query(
      `insert into core.businesses (id, tenant_id, business_id, name, country, legal_form, currency, time_zone, fiscal_year_start_month, accounting_basis, registration, status, setup_steps_done, registered_at)
       values ($1, $1, $1, 'Example Shop', 'AE', 'llc', 'AED', 'Asia/Dubai', 1, 'accrual', '{}', 'ACTIVE', '{}', now())`,
      [business],
    );
    await before.query(
      `insert into core.contacts (id, tenant_id, business_id, kind, name, name_key, roles, phones, phone_numbers, emails, address, city, tax_ids, tax_id_keys, status, field_times)
       values ($1, $2, $2, 'person', 'Ada Example', 'ada example', '{customer}', '[]', '{}', '{}', 'Street 1', 'Example City', '[]', '{}', 'ACTIVE', '{}')`,
      [contact, business],
    );

    await as(before, CORE_OWNER_ROLE, () =>
      runMigrations({ client: before, schema: CORE_SCHEMA, migrations }),
    );

    const { rows } = await before.query(
      'select country, address, city, address_line2, attention from core.contacts where id = $1',
      [contact],
    );
    expect(rows).toEqual([
      {
        country: 'AE',
        address: 'Street 1',
        city: 'Example City',
        address_line2: null,
        attention: null,
      },
    ]);
  }, 120_000);
});
