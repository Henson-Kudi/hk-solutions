import type { Migration, MigrationPlan } from './migrate';
import { MIGRATIONS_PENDING, createMigrationsCheck } from './migrations-check';

/**
 * The rule of the check, with the answer of the database given by the test.
 * That it really asks PostgreSQL is in apps/core's core-app.integration.spec.ts
 * and apps/core-worker's worker.integration.spec.ts.
 */
const migration = (name: string): Migration => ({ name, sql: 'select 1' });

const checkWith = (answers: (MigrationPlan | Error)[]) => {
  let asked = 0;
  const check = createMigrationsCheck({
    name: 'spec',
    url: 'postgres://unused',
    schema: 'core',
    migrations: [],
    readStatus: async () => {
      const answer = answers[Math.min(asked, answers.length - 1)];
      asked += 1;
      if (answer instanceof Error) throw answer;
      return answer as MigrationPlan;
    },
  });
  return { check, asked: () => asked };
};

describe('the readiness check on migrations', () => {
  it('is a readiness check, called "migrations"', () => {
    const { check } = checkWith([{ pending: [], ahead: [] }]);

    expect(check.name).toBe('migrations');
    // Never liveness: restarting the server applies nothing.
    expect(check.kind).toBe('readiness');
  });

  it('passes when nothing is pending', async () => {
    const { check } = checkWith([{ pending: [], ahead: [] }]);

    await expect(check.check()).resolves.toBeUndefined();
  });

  it('passes when the database is ahead: an older release still runs on it', async () => {
    const { check } = checkWith([{ pending: [], ahead: ['0009_newer'] }]);

    await expect(check.check()).resolves.toBeUndefined();
  });

  it('fails while a migration is pending, and says how many and which is next', async () => {
    const { check } = checkWith([
      {
        pending: [migration('0002_second'), migration('0003_third')],
        ahead: [],
      },
    ]);

    await expect(check.check()).rejects.toMatchObject({
      code: MIGRATIONS_PENDING,
      details: { pending: '2', next: '0002_second' },
    });
  });

  it('fails when the history could not be read', async () => {
    const { check } = checkWith([new Error('the database is not there')]);

    await expect(check.check()).rejects.toThrow('the database is not there');
  });

  it('asks again each time until the schema is up to date', async () => {
    const { check, asked } = checkWith([
      { pending: [migration('0002_second')], ahead: [] },
      new Error('the database is not there'),
      { pending: [], ahead: [] },
    ]);

    await expect(check.check()).rejects.toMatchObject({
      code: MIGRATIONS_PENDING,
    });
    await expect(check.check()).rejects.toThrow('the database is not there');
    await expect(check.check()).resolves.toBeUndefined();
    expect(asked()).toBe(3);
  });

  it('does not ask again once it is: a schema only moves forward', async () => {
    const { check, asked } = checkWith([
      { pending: [], ahead: [] },
      new Error('asked again'),
    ]);

    await check.check();
    await check.check();
    await check.check();

    expect(asked()).toBe(1);
  });
});
