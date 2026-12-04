import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findTenantSchemaViolations } from '@hk/platform/db';
import { getTableConfig, pgSchema, text } from 'drizzle-orm/pg-core';
import { currentSnapshot } from '../generate/snapshot';
import { loadCoreMigrations } from './core-migrations';
import {
  CORE_APP_ROLE,
  CORE_GLOBAL_TABLES,
  CORE_OWNER_ROLE,
  CORE_SCHEMA,
  combineTables,
  coreExemptTables,
  coreIntegrityStatements,
  coreTables,
} from './core-schema';

const schema = pgSchema(CORE_SCHEMA);
const tables = coreTables(schema);
const names = Object.values(tables).map((table) => getTableConfig(table).name);

describe("core's schema and roles", () => {
  it('are named after the service, which is how the migrator finds them', () => {
    // apps/migrator carries no code of core. It works out the schema and its
    // owner from the name of the folder core's migrations are copied to,
    // "core" (ADR 0004, ADR 0063).
    expect(CORE_SCHEMA).toBe('core');
    expect(CORE_OWNER_ROLE).toBe(`hk_${CORE_SCHEMA}_owner`);
    expect(CORE_APP_ROLE).toBe(`hk_${CORE_SCHEMA}_app`);
  });
});

describe("core's tables, together", () => {
  it('are all in the one schema', () => {
    expect(
      Object.values(tables)
        .map((table) => getTableConfig(table).schema)
        .filter((name) => name !== CORE_SCHEMA),
    ).toEqual([]);
  });

  it('include the tables of every service and of the platform', () => {
    // One table of each lib that defines any.
    expect(names).toEqual(
      expect.arrayContaining([
        'audit_events',
        'account_audit_events',
        'files',
        'users',
        'memberships',
        'businesses',
        'accounts',
        'journals',
        'contacts',
        'catalog_items',
        'document_series',
        'entitlement_claims',
        'billing_subscriptions',
        'outbox',
        'inbox',
        'idempotency_keys',
      ]),
    );
  });

  it('each have a name of their own', () => {
    expect(new Set(names).size).toBe(names.length);
  });

  it('are refused when two services call a table the same', () => {
    const one = pgSchema('one');
    expect(() =>
      combineTables(
        { things: one.table('things', { id: text('id') }) },
        { otherThings: one.table('things', { id: text('id') }) },
      ),
    ).toThrow('things');
  });

  it('are refused when two services use the same key', () => {
    const one = pgSchema('one');
    expect(() =>
      combineTables(
        { things: one.table('things', { id: text('id') }) },
        { things: one.table('more_things', { id: text('id') }) },
      ),
    ).toThrow('more_things');
  });

  it('are under the tenant policy, apart from those that belong to no business', () => {
    expect(
      findTenantSchemaViolations(Object.values(tables), {
        exempt: coreExemptTables(CORE_SCHEMA),
      }),
    ).toEqual([]);
  });

  it('list no table as belonging to no business that does not exist', () => {
    expect(CORE_GLOBAL_TABLES.filter((name) => !names.includes(name))).toEqual(
      [],
    );
    expect(new Set(CORE_GLOBAL_TABLES).size).toBe(CORE_GLOBAL_TABLES.length);
  });

  it('do not excuse a table that is under the tenant policy', () => {
    // A table on the list by mistake would lose the check, not the policy.
    const underPolicy = Object.values(tables)
      .map((table) => getTableConfig(table))
      .filter((config) => config.policies.length > 0)
      .map((config) => config.name);
    expect(
      CORE_GLOBAL_TABLES.filter((name) => underPolicy.includes(name)),
    ).toEqual([]);
  });
});

describe('what the tables need beyond their definitions', () => {
  const statements = coreIntegrityStatements({
    schema: 'core',
    appRole: 'hk_core_app',
  });

  it('makes the audit trails and the journals write-once for a service', () => {
    for (const table of [
      'audit_events',
      'account_audit_events',
      'journals',
      'journal_lines',
    ]) {
      expect(statements).toContain(
        `revoke update, delete, truncate on table core.${table} from hk_core_app`,
      );
    }
  });

  it('makes the history of migrations read-only for a service', () => {
    expect(statements).toContain(
      'revoke insert, update, delete, truncate on table core.__migrations from hk_core_app',
    );
  });

  it.each([
    { schema: 'core; drop table x', appRole: 'hk_core_app' },
    { schema: 'core', appRole: 'public; drop table x' },
    { schema: 'Core', appRole: 'hk_core_app' },
  ])('refuses names that are not plain identifiers: %o', (roles) => {
    expect(() => coreIntegrityStatements(roles)).toThrow();
  });
});

describe("core's migrations", () => {
  it('start with the one that creates everything', async () => {
    const migrations = await loadCoreMigrations();
    expect(migrations[0]?.name).toBe('0001_initial');
    expect(migrations[0]?.sql).toContain('CREATE TABLE "core"."journals"');
  });

  it('never create the schema or a role: the bootstrap file does', async () => {
    for (const { name, sql } of await loadCoreMigrations()) {
      expect({ name, found: /create\s+(schema|role)\b/i.test(sql) }).toEqual({
        name,
        found: false,
      });
    }
  });

  it('were written for the table definitions as they are now', () => {
    // Fails when a table definition changed and no migration was written:
    //   node tools/scripts/core-migration.mjs <name>
    const stored = JSON.parse(
      readFileSync(join(__dirname, '..', 'snapshot.json'), 'utf8'),
    );
    expect(JSON.parse(JSON.stringify(currentSnapshot()))).toEqual(stored);
  });
});
