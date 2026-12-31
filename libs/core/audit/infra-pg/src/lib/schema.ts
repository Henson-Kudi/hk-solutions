import { tenantColumns, tenantIsolation } from '@hk/platform/db';
import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  jsonb,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type PgSchema,
} from 'drizzle-orm/pg-core';

/**
 * The audit trail of every business: one row per event, never changed.
 *
 *   export const auditEvents = auditEventsTable(core);
 *
 * Needs Henson's line-by-line review, like every table definition that
 * becomes a migration.
 *
 * - It is a business table: tenantColumns, the tenant index and the
 *   row-level security policy. A business sees and writes only its own
 *   events.
 * - (business_id, sequence) is unique. Two events can never claim the same
 *   place in a chain, whatever the application does.
 * - The checks keep out rows this code could never have written.
 * - `updated_at` and `version` come with tenantColumns and never change
 *   here: the application has no update, and the app role is refused UPDATE
 *   and DELETE on this table (see write-once.ts).
 *
 * `id` is the event's id, made by the caller and covered by the hash.
 */
export const auditEventsTable = (schema: PgSchema) =>
  schema.table(
    'audit_events',
    {
      ...tenantColumns,
      /** Position in the business's chain, from 1. */
      sequence: bigint('sequence', { mode: 'number' }).notNull(),
      occurredAt: timestamp('occurred_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
      /** "user", "service" or "system". */
      actorType: text('actor_type').notNull(),
      /** A user id, a service name, or null for the system. */
      actorId: text('actor_id'),
      action: text('action').notNull(),
      /** "sales.invoice". */
      entityType: text('entity_type').notNull(),
      entityId: text('entity_id'),
      details: jsonb('details').notNull(),
      requestId: text('request_id'),
      /** 64 hex characters: the hash of the event before, or zeros for the first. */
      previousHash: text('previous_hash').notNull(),
      /** 64 hex characters: SHA-256 over this event's content and previous_hash. */
      hash: text('hash').notNull(),
    },
    (table) => [
      uniqueIndex('audit_events_business_sequence_uq').on(
        table.businessId,
        table.sequence,
      ),
      check('audit_events_sequence_positive', sql`${table.sequence} > 0`),
      check(
        'audit_events_hash_format',
        sql`${table.hash} ~ '^[0-9a-f]{64}$' and ${table.previousHash} ~ '^[0-9a-f]{64}$'`,
      ),
      check(
        'audit_events_actor_type',
        sql`${table.actorType} in ('user', 'service', 'system', 'staff')`,
      ),
      ...tenantIsolation('audit_events', table),
    ],
  );

export type AuditEventsTable = ReturnType<typeof auditEventsTable>;

/**
 * Every business that has an audit chain, so that core's worker can find
 * the chains to check (ADR 0075).
 *
 *   export const auditChains = auditChainsTable(core);
 *
 * Needs Henson's line-by-line review, like every table definition that
 * becomes a migration.
 *
 * THIS TABLE IS NOT TENANT-SCOPED, ON PURPOSE, like `user_businesses` (ADR
 * 0020) and `file_cleanups` (ADR 0074). `audit_events` is behind row-level
 * security, so nothing outside a business can list the businesses that
 * have a chain. This holds the least that does: the tenant and the
 * business. It is written in the same transaction as the business's first
 * audit event, and the app role may only add to it, never change or remove
 * a row (see write-once.ts).
 */
export const auditChainsTable = (schema: PgSchema) =>
  schema.table(
    'audit_chains',
    {
      tenantId: uuid('tenant_id').notNull(),
      businessId: uuid('business_id').notNull(),
      createdAt: timestamp('created_at', { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      primaryKey({
        name: 'audit_chains_pk',
        columns: [table.tenantId, table.businessId],
      }),
    ],
  );

export type AuditChainsTable = ReturnType<typeof auditChainsTable>;
