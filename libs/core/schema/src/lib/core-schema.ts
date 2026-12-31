import { accountsTables } from '@hk/core/accounts/infra-pg';
import {
  AUDIT_GLOBAL_TABLES,
  accountAuditEventsTable,
  accountAuditWriteOnceStatements,
  auditChainsTable,
  auditChainsWriteOnceStatements,
  auditEventsTable,
  auditWriteOnceStatements,
  platformAuditEventsTable,
  platformAuditWriteOnceStatements,
} from '@hk/core/audit/infra-pg';
import {
  BILLING_GLOBAL_TABLES,
  billingTables,
  taxStandingWriteOnceStatements,
} from '@hk/core/billing/infra-pg';
import { catalogTables } from '@hk/core/catalog/infra-pg';
import { contactsTables } from '@hk/core/contacts/infra-pg';
import {
  DOCUMENTS_GLOBAL_TABLES,
  documentsTables,
} from '@hk/core/documents/infra-pg';
import {
  ENTITLEMENTS_GLOBAL_TABLES,
  entitlementsTables,
} from '@hk/core/entitlements/infra-pg';
import {
  FILES_GLOBAL_TABLES,
  fileCleanupsTable,
  filesTable,
} from '@hk/core/files/infra-pg';
import {
  ACCESS_GLOBAL_TABLES,
  IDENTITY_GLOBAL_TABLES,
  accessTables,
  identityTables,
} from '@hk/core/identity/infra-pg';
import {
  ledgerIntegrityStatements,
  ledgerTables,
} from '@hk/core/ledger/infra-pg';
import { STAFF_GLOBAL_TABLES, staffTables } from '@hk/core/staff/infra-pg';
import {
  TENANCY_GLOBAL_TABLES,
  tenancyTables,
} from '@hk/core/tenancy/infra-pg';
import { MIGRATIONS_TABLE } from '@hk/platform/db';
import { idempotencyKeysTable } from '@hk/platform/idempotency';
import { inboxTable } from '@hk/platform/inbox';
import { outboxTable } from '@hk/platform/outbox';
import {
  getTableConfig,
  type PgSchema,
  type PgTable,
} from 'drizzle-orm/pg-core';

/**
 * Everything core keeps in PostgreSQL, in one place (ADR 0062).
 *
 * Each of core's services defines its own tables, in its own lib. They all
 * live in one schema and are migrated as one history, so something has to
 * list them together. This is that list, and nothing else: no table is
 * defined here.
 */

/** The schema core's services share. */
export const CORE_SCHEMA = 'core';
/** Owns core's tables and cannot log in. The migrator works as this role. */
export const CORE_OWNER_ROLE = 'hk_core_owner';
/** The role core's services log in as. It owns nothing. */
export const CORE_APP_ROLE = 'hk_core_app';

type Tables = Record<string, PgTable>;

type Merged<Parts extends Tables[]> = Parts extends [
  infer First extends Tables,
  ...infer Rest extends Tables[],
]
  ? First & Merged<Rest>
  : unknown;

/** Puts the services' tables together, and refuses two that share a name. */
export const combineTables = <Parts extends Tables[]>(
  ...parts: Parts
): Merged<Parts> => {
  const all: Tables = {};
  const names = new Set<string>();
  for (const part of parts) {
    for (const [key, table] of Object.entries(part)) {
      const { name } = getTableConfig(table);
      if (key in all || names.has(name)) {
        throw new Error(`Two of core's tables are both called ${name}.`);
      }
      all[key] = table;
      names.add(name);
    }
  }
  return all as Merged<Parts>;
};

/** Every table of core, built in the given schema. */
export const coreTables = (schema: PgSchema) =>
  combineTables(
    {
      auditEvents: auditEventsTable(schema),
      accountAuditEvents: accountAuditEventsTable(schema),
      auditChains: auditChainsTable(schema),
      platformAuditEvents: platformAuditEventsTable(schema),
      files: filesTable(schema),
      fileCleanups: fileCleanupsTable(schema),
    },
    identityTables(schema),
    accessTables(schema),
    tenancyTables(schema),
    accountsTables(schema),
    ledgerTables(schema),
    contactsTables(schema),
    catalogTables(schema),
    documentsTables(schema),
    entitlementsTables(schema),
    billingTables(schema),
    staffTables(schema),
    // The platform's tables, which every service has in its own schema.
    {
      outbox: outboxTable(schema),
      inbox: inboxTable(schema),
      idempotencyKeys: idempotencyKeysTable(schema),
    },
  );

export type CoreTables = ReturnType<typeof coreTables>;

/**
 * The tables that belong to no business, and so are not under the tenant
 * policy. Each is explained where its own lib declares it.
 */
export const CORE_GLOBAL_TABLES: readonly string[] = [
  ...AUDIT_GLOBAL_TABLES,
  ...IDENTITY_GLOBAL_TABLES,
  ...ACCESS_GLOBAL_TABLES,
  ...TENANCY_GLOBAL_TABLES,
  ...DOCUMENTS_GLOBAL_TABLES,
  ...ENTITLEMENTS_GLOBAL_TABLES,
  ...BILLING_GLOBAL_TABLES,
  ...FILES_GLOBAL_TABLES,
  ...STAFF_GLOBAL_TABLES,
  'outbox',
  'inbox',
  'idempotency_keys',
];

/** The same, as "schema.table" names for the tenancy schema checks. */
export const coreExemptTables = (schema: string): string[] =>
  CORE_GLOBAL_TABLES.map((name) => `${schema}.${name}`);

export interface CoreRoles {
  /** The schema the tables are in. */
  schema: string;
  /** The role services log in as. */
  appRole: string;
}

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

/**
 * A service may read which migrations were applied, to know whether its
 * schema is behind its code (ADR 0061). It may not change that history.
 */
const migrationHistoryStatements = (roles: CoreRoles): string[] => {
  if (!IDENTIFIER.test(roles.schema) || !IDENTIFIER.test(roles.appRole)) {
    throw new Error('Schema and role names must be plain identifiers.');
  }
  return [
    `revoke insert, update, delete, truncate on table ${roles.schema}.${MIGRATIONS_TABLE} from ${roles.appRole}`,
  ];
};

/**
 * What core's tables need beyond their definitions: the audit trails (the
 * platform's too), the list of audit chains, the journals and HK's tax
 * standings are written once, a journal
 * balances, and the history of migrations is read-only for a service. Each
 * statement is explained in the lib it comes from. Each goes into the
 * migration that creates the table it names (see generate/snapshot.ts).
 */
export const coreIntegrityStatements = (roles: CoreRoles): string[] => [
  ...auditWriteOnceStatements(roles),
  ...accountAuditWriteOnceStatements(roles),
  ...auditChainsWriteOnceStatements(roles),
  ...platformAuditWriteOnceStatements(roles),
  ...ledgerIntegrityStatements(roles),
  ...taxStandingWriteOnceStatements(roles),
  ...migrationHistoryStatements(roles),
];
