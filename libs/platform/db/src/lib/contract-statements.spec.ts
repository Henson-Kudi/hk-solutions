import { findContractStatements } from './contract-statements';

const linesOf = (sql: string): number[] =>
  findContractStatements(sql).map(({ line }) => line);

describe('finding what a migration takes away', () => {
  it('finds nothing in a migration that only adds', () => {
    expect(
      findContractStatements(
        [
          'CREATE TABLE "core"."things" ("id" uuid PRIMARY KEY NOT NULL);',
          'ALTER TABLE "core"."things" ADD COLUMN "name" text;',
          'CREATE INDEX "things_name_idx" ON "core"."things" ("name");',
          'revoke update, delete, truncate on table core.things from hk_core_app;',
        ].join('\n'),
      ),
    ).toEqual([]);
  });

  it.each([
    'DROP TABLE "core"."things";',
    'drop table core.things;',
    'ALTER TABLE "core"."things" DROP COLUMN "name";',
    'ALTER TABLE "core"."things" DROP CONSTRAINT "things_name";',
    'DROP INDEX "core"."things_name_idx";',
    'DROP POLICY "tenant_isolation" ON "core"."things";',
    'ALTER TABLE "core"."things" RENAME TO "stuff";',
    'ALTER TABLE "core"."things" RENAME COLUMN "name" TO "label";',
    'alter table core.things rename column name to label;',
    'ALTER TABLE "core"."things" ALTER COLUMN "name" DROP NOT NULL;',
    'DrOp TABLE core.things;',
    '\tDROP\tTABLE core.things;',
  ])('finds: %s', (statement) => {
    expect(findContractStatements(statement)).toEqual([
      { line: 1, text: statement.trim() },
    ]);
  });

  it('says which lines, counting from one', () => {
    const sql = [
      'CREATE TABLE core.a (id int);',
      '',
      'ALTER TABLE core.a',
      '  DROP COLUMN id;',
      'ALTER TABLE core.a RENAME TO b;',
    ].join('\n');
    expect(findContractStatements(sql)).toEqual([
      { line: 4, text: 'DROP COLUMN id;' },
      { line: 5, text: 'ALTER TABLE core.a RENAME TO b;' },
    ]);
  });

  it('counts lines the same in a Windows checkout', () => {
    expect(linesOf('select 1;\r\n\r\nDROP TABLE core.a;\r\n')).toEqual([3]);
  });

  it('does not take part of a word for the word', () => {
    expect(
      linesOf(
        [
          'CREATE TABLE core.dropdowns (id int);',
          'ALTER TABLE core.a ADD COLUMN renamed_at timestamptz;',
          'ALTER TABLE core.a ADD COLUMN "airdrop" text;',
        ].join('\n'),
      ),
    ).toEqual([]);
  });

  it('does not look inside comments', () => {
    expect(
      linesOf(
        [
          '-- We do not drop the old column yet.',
          'ALTER TABLE core.a ADD COLUMN b text; -- rename comes later',
          '/* drop table core.a;',
          '   rename everything */',
          'select 1;',
        ].join('\n'),
      ),
    ).toEqual([]);
  });

  it('does not look inside quoted text', () => {
    expect(
      linesOf(
        [
          `ALTER TABLE core.a ADD CONSTRAINT a_kind CHECK (kind in ('keep', 'drop'));`,
          `comment on table core.a is 'It''s fine to rename later';`,
        ].join('\n'),
      ),
    ).toEqual([]);
  });

  it('still finds what follows a comment or quoted text', () => {
    expect(
      linesOf(
        [
          '/* a note */ DROP TABLE core.a;',
          `select 'text'; DROP TABLE core.b;`,
          '-- a note',
          'DROP TABLE core.c;',
          '/* a note',
          '   on two lines */',
          'ALTER TABLE core.d RENAME TO e;',
        ].join('\n'),
      ),
    ).toEqual([1, 2, 4, 7]);
  });

  it('is not fooled by a quote inside a comment, or a comment mark inside a quote', () => {
    expect(
      linesOf(
        [
          "-- it's only a note",
          'DROP TABLE core.a;',
          "select '-- not a comment'; DROP TABLE core.b;",
          "select '/* not a comment'; DROP TABLE core.c; select '*/';",
        ].join('\n'),
      ),
    ).toEqual([2, 3, 4]);
  });

  it('looks inside the body of a function', () => {
    const sql = [
      'create function core.tidy() returns void language plpgsql as $$',
      'begin',
      '  drop table core.a;',
      'end;',
      '$$;',
    ].join('\n');
    expect(linesOf(sql)).toEqual([3]);
  });

  it('reports the line as it was written, with its comment and quoted text', () => {
    const line = "DROP TABLE core.a; -- replaced by 'core.b'";
    expect(
      findContractStatements(`select 1;
  ${line}
`),
    ).toEqual([{ line: 2, text: line }]);
  });

  it('reports a line once, however many times the word is on it', () => {
    expect(linesOf('ALTER TABLE core.a DROP COLUMN b, DROP COLUMN c;')).toEqual(
      [1],
    );
  });
});
