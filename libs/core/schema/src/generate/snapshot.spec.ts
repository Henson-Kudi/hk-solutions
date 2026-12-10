import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  nextMigrationStatements,
  statementsNaming,
  type Snapshot,
} from './snapshot';

/**
 * Writing the next migration (ADR 0062): what the integrity statements of
 * core's tables (write-once, a balanced journal, a read-only history) go
 * into. Each goes into the migration that creates the table it names, and
 * into no other.
 */
const stored = (): Snapshot =>
  JSON.parse(
    readFileSync(join(__dirname, '../snapshot.json'), 'utf8'),
  ) as Snapshot;

/** The stored snapshot as it would be had `tables` never been made. */
const without = (...tables: string[]): Snapshot => {
  const snapshot = stored();
  for (const table of tables) {
    delete (snapshot.tables as Record<string, unknown>)[table];
  }
  return snapshot;
};

const revokes = (statements: string[]): string[] =>
  statements.filter((statement) => /^revoke\b/i.test(statement));

describe('the next migration', () => {
  jest.setTimeout(60_000);

  it('is nothing when the definitions are as the last migration left them', async () => {
    expect(await nextMigrationStatements(stored())).toEqual([]);
  });

  it('has, with a new table, that table’s integrity statement and no other', async () => {
    const statements = await nextMigrationStatements(
      without('core.audit_chains'),
    );

    expect(statements[0]).toMatch(/^CREATE TABLE "core"\."audit_chains"/);
    expect(revokes(statements)).toEqual([
      'revoke update, delete, truncate on table core.audit_chains from hk_core_app;',
    ]);
  });

  it('has every integrity statement when it is the first', async () => {
    const all = revokes(await nextMigrationStatements(undefined));

    expect(all).toEqual(
      expect.arrayContaining([
        'revoke update, delete, truncate on table core.audit_events from hk_core_app;',
        'revoke update, delete, truncate on table core.account_audit_events from hk_core_app;',
        'revoke update, delete, truncate on table core.audit_chains from hk_core_app;',
        'revoke update, delete, truncate on table core.journals from hk_core_app;',
      ]),
    );
  });
});

describe('statementsNaming', () => {
  const statements = [
    'revoke update on table core.journal_lines from hk_core_app',
    'revoke update on table core.journals from hk_core_app',
    'revoke update on table xcore.journals from hk_core_app',
  ];

  it('takes a statement that names the table', () => {
    expect(statementsNaming(statements, ['core.journals'])).toEqual([
      'revoke update on table core.journals from hk_core_app',
    ]);
  });

  it('does not take a table whose name is the start of another’s', () => {
    expect(statementsNaming(statements, ['core.journal'])).toEqual([]);
  });

  it('does not take a name that is the end of another', () => {
    expect(
      statementsNaming(
        ['grant select on mycore.journals to x'],
        ['core.journals'],
      ),
    ).toEqual([]);
  });

  it('reads the dot as a dot', () => {
    expect(
      statementsNaming(
        ['revoke update on table corexjournals from x'],
        ['core.journals'],
      ),
    ).toEqual([]);
  });
});
