import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDomainError } from '@hk/platform/universal';
import {
  assertMigrationList,
  loadMigrations,
  migrationChecksum,
  planMigrations,
  type AppliedMigration,
  type Migration,
} from './migrate';

const codeOf = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    return isDomainError(error) ? error.code : `not a domain error: ${error}`;
  }
  return 'no error';
};

const migration = (name: string, sql = `-- ${name}`): Migration => ({
  name,
  sql,
});

const appliedFrom = (migrations: Migration[]): AppliedMigration[] =>
  migrations.map(({ name, sql }) => ({
    name,
    checksum: migrationChecksum(sql),
  }));

describe('a migration checksum', () => {
  it('is the same for the same text', () => {
    expect(migrationChecksum('create table a ();')).toBe(
      migrationChecksum('create table a ();'),
    );
    expect(migrationChecksum('create table a ();')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('changes when the text changes', () => {
    expect(migrationChecksum('create table a ();')).not.toBe(
      migrationChecksum('create table b ();'),
    );
  });

  it('does not depend on the line endings of the checkout', () => {
    expect(migrationChecksum('create table a ();\r\nselect 1;\r\n')).toBe(
      migrationChecksum('create table a ();\nselect 1;\n'),
    );
  });

  it('still tells other white space apart', () => {
    expect(migrationChecksum('select 1;\n')).not.toBe(
      migrationChecksum('select  1;\n'),
    );
  });
});

describe('a list of migrations', () => {
  it('is accepted in order, with gaps in the numbers', () => {
    expect(
      codeOf(() =>
        assertMigrationList([
          migration('0001_initial'),
          migration('0002_add_due_date'),
          migration('0010_later'),
        ]),
      ),
    ).toBe('no error');
    expect(codeOf(() => assertMigrationList([]))).toBe('no error');
  });

  it.each([
    '1_initial',
    '00001_initial',
    '0001-initial',
    '0001_Initial',
    '0001_',
    '0001',
    'initial',
    '0001_initial.sql',
    '0001_two__underscores',
    ' 0001_initial',
  ])('refuses the name "%s"', (name) => {
    expect(codeOf(() => assertMigrationList([migration(name)]))).toBe(
      'MIGRATION_NAME_INVALID',
    );
  });

  it('refuses a number used twice', () => {
    expect(
      codeOf(() =>
        assertMigrationList([migration('0001_one'), migration('0001_other')]),
      ),
    ).toBe('MIGRATION_ORDER_INVALID');
  });

  it('refuses a list that is out of order', () => {
    expect(
      codeOf(() =>
        assertMigrationList([migration('0002_two'), migration('0001_one')]),
      ),
    ).toBe('MIGRATION_ORDER_INVALID');
  });
});

describe('planning what to apply', () => {
  const one = migration('0001_one');
  const two = migration('0002_two');
  const three = migration('0003_three');

  it('applies everything to a database that has had nothing', () => {
    expect(planMigrations([one, two], [])).toEqual({
      pending: [one, two],
      ahead: [],
    });
  });

  it('applies only what the database has not had', () => {
    expect(planMigrations([one, two, three], appliedFrom([one]))).toEqual({
      pending: [two, three],
      ahead: [],
    });
  });

  it('has nothing to do when the database is up to date', () => {
    expect(planMigrations([one, two], appliedFrom([one, two]))).toEqual({
      pending: [],
      ahead: [],
    });
  });

  it('leaves alone what a newer release applied', () => {
    expect(planMigrations([one], appliedFrom([one, two, three]))).toEqual({
      pending: [],
      ahead: ['0002_two', '0003_three'],
    });
  });

  it('refuses a migration changed after it was applied', () => {
    const changed = migration('0001_one', '-- 0001_one, edited');
    expect(
      codeOf(() => planMigrations([changed, two], appliedFrom([one]))),
    ).toBe('MIGRATION_CHANGED');
  });

  it('refuses a changed migration even when it is the last one applied', () => {
    const changed = migration('0002_two', '-- edited');
    expect(
      codeOf(() => planMigrations([one, changed], appliedFrom([one, two]))),
    ).toBe('MIGRATION_CHANGED');
  });

  it('refuses a database migrated with another history', () => {
    const other = migration('0002_other');
    expect(
      codeOf(() => planMigrations([one, other], appliedFrom([one, two]))),
    ).toBe('MIGRATION_HISTORY_MISMATCH');
  });

  it('refuses a release that slips a migration in before applied ones', () => {
    expect(
      codeOf(() =>
        planMigrations([one, two, three], appliedFrom([one, three])),
      ),
    ).toBe('MIGRATION_HISTORY_MISMATCH');
  });

  it('refuses a release that lost a migration the database has had', () => {
    expect(
      codeOf(() =>
        planMigrations([one, three], appliedFrom([one, two, three])),
      ),
    ).toBe('MIGRATION_HISTORY_MISMATCH');
  });

  it('names the migration it refuses, and nothing of its content', () => {
    const changed = migration('0001_one', 'create table secret_thing ();');
    try {
      planMigrations([changed], appliedFrom([one]));
      throw new Error('was not refused');
    } catch (error) {
      if (!isDomainError(error)) throw error;
      expect(error.details).toEqual({ migration: '0001_one' });
      expect(error.message).not.toContain('secret_thing');
    }
  });

  it('checks the list before comparing it', () => {
    expect(codeOf(() => planMigrations([two, one], []))).toBe(
      'MIGRATION_ORDER_INVALID',
    );
  });
});

describe('reading a folder of migrations', () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'hk-migrations-'));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('reads every .sql file, in order of its number', async () => {
    await writeFile(join(directory, '0002_two.sql'), 'select 2;\n');
    await writeFile(join(directory, '0001_one.sql'), 'select 1;\n');
    await writeFile(join(directory, '0010_ten.sql'), 'select 10;\n');
    expect(await loadMigrations(directory)).toEqual([
      { name: '0001_one', sql: 'select 1;\n' },
      { name: '0002_two', sql: 'select 2;\n' },
      { name: '0010_ten', sql: 'select 10;\n' },
    ]);
  });

  it('leaves alone what is not a .sql file', async () => {
    await writeFile(join(directory, '0001_one.sql'), 'select 1;\n');
    await writeFile(join(directory, 'README.md'), 'notes');
    await writeFile(join(directory, '0002_two.sql.orig'), 'select 2;\n');
    await mkdir(join(directory, 'meta.sql'));
    expect((await loadMigrations(directory)).map(({ name }) => name)).toEqual([
      '0001_one',
    ]);
  });

  it('reads an empty folder as no migrations', async () => {
    expect(await loadMigrations(directory)).toEqual([]);
  });

  it('refuses a .sql file whose name is not a migration name', async () => {
    await writeFile(join(directory, 'initial.sql'), 'select 1;\n');
    await expect(loadMigrations(directory)).rejects.toMatchObject({
      code: 'MIGRATION_NAME_INVALID',
    });
  });

  it('refuses two files with the same number', async () => {
    await writeFile(join(directory, '0001_one.sql'), 'select 1;\n');
    await writeFile(join(directory, '0001_other.sql'), 'select 1;\n');
    await expect(loadMigrations(directory)).rejects.toMatchObject({
      code: 'MIGRATION_ORDER_INVALID',
    });
  });

  it('fails when the folder does not exist', async () => {
    await expect(loadMigrations(join(directory, 'missing'))).rejects.toThrow();
  });
});
