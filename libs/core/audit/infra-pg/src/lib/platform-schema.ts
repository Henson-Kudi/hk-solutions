import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  jsonb,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type PgSchema,
} from 'drizzle-orm/pg-core';

/**
 * The platform trail (ADR 0120): what HK's staff do, one row per event,
 * never changed. One chain, PLATFORM_AUDIT_SCOPE.
 *
 *   export const platformAuditEvents = platformAuditEventsTable(core);
 *
 * Needs Henson's line-by-line review, like every table definition that
 * becomes a migration.
 *
 * - It is NOT a business table, on purpose: staff act for the platform, not
 *   inside a business. It has no tenant columns and no row-level security
 *   policy, and is listed in AUDIT_GLOBAL_TABLES for the tenancy check.
 * - `sequence` is unique. Two events can never claim the same place in the
 *   chain, whatever the application does.
 * - Only a staff member or the system acts here: the first administrator's
 *   invitation is the system's, made by a command on the server.
 * - `actor_id` is not a foreign key: the trail outlives the staff member.
 * - The app role is refused UPDATE and DELETE on it (see write-once.ts).
 *
 * `id` is the event's id, made by the caller and covered by the hash.
 */
export const platformAuditEventsTable = (schema: PgSchema) =>
  schema.table(
    'platform_audit_events',
    {
      id: uuid('id').primaryKey(),
      /** Position in the chain, from 1. */
      sequence: bigint('sequence', { mode: 'number' }).notNull(),
      occurredAt: timestamp('occurred_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
      /** "staff" or "system". */
      actorType: text('actor_type').notNull(),
      /** A staff id, or null for the system. */
      actorId: text('actor_id'),
      action: text('action').notNull(),
      /** "platform.staff", "platform.staff_role", "platform.staff_session". */
      entityType: text('entity_type').notNull(),
      entityId: text('entity_id'),
      details: jsonb('details').notNull(),
      requestId: text('request_id'),
      /** 64 hex characters: the hash of the event before, or zeros for the first. */
      previousHash: text('previous_hash').notNull(),
      /** 64 hex characters: SHA-256 over this event's content and previous_hash. */
      hash: text('hash').notNull(),
      createdAt: timestamp('created_at', { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      uniqueIndex('platform_audit_events_sequence_uq').on(table.sequence),
      check(
        'platform_audit_events_sequence_positive',
        sql`${table.sequence} > 0`,
      ),
      check(
        'platform_audit_events_hash_format',
        sql`${table.hash} ~ '^[0-9a-f]{64}$' and ${table.previousHash} ~ '^[0-9a-f]{64}$'`,
      ),
      check(
        'platform_audit_events_actor',
        sql`(${table.actorType} = 'staff' and ${table.actorId} is not null) or (${table.actorType} = 'system' and ${table.actorId} is null)`,
      ),
    ],
  );

export type PlatformAuditEventsTable = ReturnType<
  typeof platformAuditEventsTable
>;
