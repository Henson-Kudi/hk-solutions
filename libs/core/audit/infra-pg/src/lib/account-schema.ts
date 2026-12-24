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
 * The audit trail of every account: one row per event, never changed.
 *
 *   export const accountAuditEvents = accountAuditEventsTable(core);
 *
 * Needs Henson's line-by-line review, like every table definition that
 * becomes a migration.
 *
 * - It is NOT a business table, on purpose: it records what happens to an
 *   account before any business is chosen (signing in, changing a password,
 *   adding a passkey), and a person can belong to several businesses or to
 *   none. It has no tenant columns and no row-level security policy, and is
 *   listed in AUDIT_GLOBAL_TABLES for the tenancy check. A business's own
 *   events never go here: they go to `audit_events`.
 * - (user_id, sequence) is unique. Two events can never claim the same place
 *   in an account's chain, whatever the application does.
 * - `user_id` is not a foreign key: the trail outlives the account.
 * - The checks keep out rows this code could never have written.
 * - The app role is refused UPDATE and DELETE on it (see write-once.ts).
 *
 * `id` is the event's id, made by the caller and covered by the hash.
 */
export const accountAuditEventsTable = (schema: PgSchema) =>
  schema.table(
    'account_audit_events',
    {
      id: uuid('id').primaryKey(),
      /** The account whose chain this event is in. */
      userId: uuid('user_id').notNull(),
      /** Position in the account's chain, from 1. */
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
      /** "core.user", "core.session", "core.passkey". */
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
      uniqueIndex('account_audit_events_user_sequence_uq').on(
        table.userId,
        table.sequence,
      ),
      check(
        'account_audit_events_sequence_positive',
        sql`${table.sequence} > 0`,
      ),
      check(
        'account_audit_events_hash_format',
        sql`${table.hash} ~ '^[0-9a-f]{64}$' and ${table.previousHash} ~ '^[0-9a-f]{64}$'`,
      ),
      check(
        'account_audit_events_actor_type',
        sql`${table.actorType} in ('user', 'service', 'system')`,
      ),
    ],
  );

export type AccountAuditEventsTable = ReturnType<
  typeof accountAuditEventsTable
>;

/**
 * The audit tables that are global, as "table" names for the tenancy schema
 * check's exempt list. `audit_events` is not on it and must never be.
 */
export const AUDIT_GLOBAL_TABLES = [
  'account_audit_events',
  'audit_chains',
  'platform_audit_events',
] as const;
