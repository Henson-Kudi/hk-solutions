import { type SQL } from 'drizzle-orm';
import { PgDialect, pgSchema, pgTable, text } from 'drizzle-orm/pg-core';
import { Client } from 'pg';
import { advisoryLockKey, takeAdvisoryLock } from './advisory-lock';

/**
 * Advisory locks named within a schema. The second part needs a real
 * PostgreSQL (HK_TEST_DATABASE_URL), like database.integration.spec.ts.
 */

const ledgerA = pgSchema('spec_a').table('periods', { id: text('id') });
const ledgerB = pgSchema('spec_b').table('periods', { id: text('id') });
const inPublic = pgTable('periods', { id: text('id') });

describe('a lock’s name', () => {
  it('starts with the schema of the table it guards', () => {
    expect(advisoryLockKey(ledgerA, 'ledger:calendar:b1')).toBe(
      'spec_a:ledger:calendar:b1',
    );
    expect(advisoryLockKey(ledgerB, 'ledger:calendar:b1')).toBe(
      'spec_b:ledger:calendar:b1',
    );
    expect(advisoryLockKey(inPublic, 'ledger:calendar:b1')).toBe(
      'public:ledger:calendar:b1',
    );
  });

  it('is taken exclusive by default, or shared', async () => {
    const statements: string[] = [];
    const dialect = new PgDialect();
    const recorder = {
      execute: async (query: SQL) => {
        statements.push(dialect.sqlToQuery(query).sql);
      },
    };
    await takeAdvisoryLock(recorder, ledgerA, 'x');
    await takeAdvisoryLock(recorder, ledgerA, 'x', 'shared');
    expect(statements).toEqual([
      'select pg_advisory_xact_lock(hashtextextended($1, 0))',
      'select pg_advisory_xact_lock_shared(hashtextextended($1, 0))',
    ]);
  });
});

const adminUrl = process.env['HK_TEST_DATABASE_URL'];
const describeWithPostgres = adminUrl ? describe : describe.skip;

describeWithPostgres('locks on PostgreSQL', () => {
  let holder: Client;
  let other: Client;

  /** Runs a statement through a pg client, as a transaction would. */
  const runner = (client: Client) => ({
    execute: async (query: SQL) => {
      const { drizzle } = await import('drizzle-orm/node-postgres');
      await drizzle(client).execute(query);
    },
  });

  /** Whether `client` could take the lock now, without waiting. */
  const free = async (client: Client, key: string): Promise<boolean> => {
    const result = await client.query<{ taken: boolean }>(
      'select pg_try_advisory_xact_lock(hashtextextended($1, 0)) as taken',
      [key],
    );
    return result.rows[0]?.taken === true;
  };

  beforeAll(async () => {
    holder = new Client({ connectionString: adminUrl });
    other = new Client({ connectionString: adminUrl });
    await holder.connect();
    await other.connect();
  });

  afterAll(async () => {
    await holder?.end();
    await other?.end();
  });

  it('keeps out the same name in the same schema, never in another, until the transaction ends', async () => {
    const name = `ledger:calendar:${Date.now()}`;
    await holder.query('begin');
    await takeAdvisoryLock(runner(holder), ledgerA, name);
    await other.query('begin');
    expect(await free(other, advisoryLockKey(ledgerA, name))).toBe(false);
    expect(await free(other, advisoryLockKey(ledgerB, name))).toBe(true);
    await other.query('rollback');
    await holder.query('commit');
    await other.query('begin');
    expect(await free(other, advisoryLockKey(ledgerA, name))).toBe(true);
    await other.query('rollback');
  });

  it('lets shared holders in together, and keeps an exclusive one out', async () => {
    const name = `ledger:calendar:${Date.now()}:shared`;
    await holder.query('begin');
    await takeAdvisoryLock(runner(holder), ledgerA, name, 'shared');
    await other.query('begin');
    const key = advisoryLockKey(ledgerA, name);
    const shared = await other.query<{ taken: boolean }>(
      'select pg_try_advisory_xact_lock_shared(hashtextextended($1, 0)) as taken',
      [key],
    );
    expect(shared.rows[0]?.taken).toBe(true);
    expect(await free(other, key)).toBe(false);
    await other.query('rollback');
    await holder.query('rollback');
  });
});
