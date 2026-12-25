import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  index,
  integer,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type PgSchema,
} from 'drizzle-orm/pg-core';

/**
 * HK's staff (ADR 0120), on PostgreSQL.
 *
 * Needs Henson's line-by-line review, like every table definition that
 * becomes a migration.
 *
 * - None of these is a business table, on purpose: staff work for the
 *   platform, not inside a business. They have no tenant columns and no
 *   row-level security policy, and are listed in STAFF_GLOBAL_TABLES for
 *   the tenancy check. Only core/staff reads them, and only in a system
 *   transaction.
 * - They hold work emails, names, password hashes and sealed authenticator
 *   secrets. Tokens and backup codes are kept as hashes only.
 * - A staff member is never deleted: "removed" keeps the row for the trail.
 *   So their role is kept too: a role that anyone holds, removed or not, is
 *   not deleted (the foreign key refuses it).
 */

const at = (name: string) =>
  timestamp(name, { withTimezone: true, precision: 3 });

export const staffTables = (schema: PgSchema) => {
  const staffRoles = schema.table(
    'staff_roles',
    {
      id: uuid('id').primaryKey(),
      /** `hk_admin` for the seeded administrator's role; null otherwise. */
      key: text('key'),
      name: text('name').notNull(),
      /** The name as compared: trimmed and in lower case. */
      nameKey: text('name_key').notNull(),
      /** Platform permissions, in the registry's order. Empty for the administrator's. */
      permissions: text('permissions').array().notNull(),
      createdAt: at('created_at').notNull(),
    },
    (table) => [
      uniqueIndex('staff_roles_key_uq')
        .on(table.key)
        .where(sql`${table.key} is not null`),
      uniqueIndex('staff_roles_name_key_uq').on(table.nameKey),
      check(
        'staff_roles_key',
        sql`${table.key} is null or ${table.key} = 'hk_admin'`,
      ),
    ],
  );

  const staffMembers = schema.table(
    'staff_members',
    {
      id: uuid('id').primaryKey(),
      /** Lower case. */
      email: text('email').notNull(),
      name: text('name').notNull(),
      roleId: uuid('role_id')
        .notNull()
        .references(() => staffRoles.id),
      status: text('status').notNull(),
      passwordHash: text('password_hash').notNull(),
      createdAt: at('created_at').notNull(),
      /** Who invited them; null for the first administrator. Not a foreign key. */
      invitedBy: uuid('invited_by'),
    },
    (table) => [
      // One staff member per email among those not removed.
      uniqueIndex('staff_members_email_uq')
        .on(table.email)
        .where(sql`${table.status} <> 'removed'`),
      index('staff_members_role_idx').on(table.roleId),
      check(
        'staff_members_status',
        sql`${table.status} in ('active', 'suspended', 'removed')`,
      ),
      check(
        'staff_members_email_lower',
        sql`${table.email} = lower(${table.email})`,
      ),
    ],
  );

  const staffInvites = schema.table(
    'staff_invites',
    {
      id: uuid('id').primaryKey(),
      email: text('email').notNull(),
      name: text('name').notNull(),
      roleId: uuid('role_id')
        .notNull()
        .references(() => staffRoles.id),
      tokenHash: text('token_hash').notNull(),
      invitedBy: uuid('invited_by'),
      createdAt: at('created_at').notNull(),
      expiresAt: at('expires_at').notNull(),
      acceptedAt: at('accepted_at'),
      revokedAt: at('revoked_at'),
      /** The authenticator secret chosen while taking it, sealed. */
      setupSecretCiphertext: text('setup_secret_ciphertext'),
      setupSecretKeyId: text('setup_secret_key_id'),
    },
    (table) => [
      uniqueIndex('staff_invites_token_hash_uq').on(table.tokenHash),
      index('staff_invites_email_idx').on(table.email),
      index('staff_invites_role_idx').on(table.roleId),
      check(
        'staff_invites_setup_secret',
        sql`(${table.setupSecretCiphertext} is null) = (${table.setupSecretKeyId} is null)`,
      ),
    ],
  );

  const staffAuthenticators = schema.table('staff_authenticators', {
    staffId: uuid('staff_id')
      .primaryKey()
      .references(() => staffMembers.id),
    secretCiphertext: text('secret_ciphertext').notNull(),
    secretKeyId: text('secret_key_id').notNull(),
    /** The last time step a code was taken for. */
    lastStep: bigint('last_step', { mode: 'number' }),
  });

  const staffBackupCodes = schema.table(
    'staff_backup_codes',
    {
      staffId: uuid('staff_id')
        .notNull()
        .references(() => staffMembers.id),
      codeHash: text('code_hash').notNull(),
      createdAt: at('created_at').notNull(),
      usedAt: at('used_at'),
    },
    (table) => [primaryKey({ columns: [table.staffId, table.codeHash] })],
  );

  const staffAttempts = schema.table(
    'staff_attempts',
    {
      staffId: uuid('staff_id')
        .notNull()
        .references(() => staffMembers.id),
      /** Wrong passwords and wrong codes are counted apart. */
      kind: text('kind').notNull(),
      count: integer('count').notNull(),
      lastAttemptAt: at('last_attempt_at'),
      lockedUntil: at('locked_until'),
    },
    (table) => [
      primaryKey({ columns: [table.staffId, table.kind] }),
      check('staff_attempts_kind', sql`${table.kind} in ('password', 'code')`),
      check('staff_attempts_count', sql`${table.count} >= 0`),
    ],
  );

  const staffPendingSignIns = schema.table(
    'staff_pending_sign_ins',
    {
      id: uuid('id').primaryKey(),
      staffId: uuid('staff_id')
        .notNull()
        .references(() => staffMembers.id),
      tokenHash: text('token_hash').notNull(),
      expiresAt: at('expires_at').notNull(),
      usedAt: at('used_at'),
    },
    (table) => [
      uniqueIndex('staff_pending_sign_ins_token_hash_uq').on(table.tokenHash),
    ],
  );

  const staffSessions = schema.table(
    'staff_sessions',
    {
      id: uuid('id').primaryKey(),
      staffId: uuid('staff_id')
        .notNull()
        .references(() => staffMembers.id),
      startedAt: at('started_at').notNull(),
      endsAt: at('ends_at').notNull(),
      secondStep: text('second_step').notNull(),
      accessHash: text('access_hash').notNull(),
      accessExpiresAt: at('access_expires_at').notNull(),
      refreshHash: text('refresh_hash').notNull(),
      previousRefreshHash: text('previous_refresh_hash'),
      rotatedAt: at('rotated_at'),
      endedAt: at('ended_at'),
      endReason: text('end_reason'),
    },
    (table) => [
      uniqueIndex('staff_sessions_access_hash_uq').on(table.accessHash),
      uniqueIndex('staff_sessions_refresh_hash_uq').on(table.refreshHash),
      uniqueIndex('staff_sessions_previous_refresh_hash_uq')
        .on(table.previousRefreshHash)
        .where(sql`${table.previousRefreshHash} is not null`),
      index('staff_sessions_staff_idx').on(table.staffId),
      check(
        'staff_sessions_second_step',
        sql`${table.secondStep} in ('authenticator', 'backup_code')`,
      ),
      check(
        'staff_sessions_end_reason',
        sql`(${table.endedAt} is null and ${table.endReason} is null) or (${table.endedAt} is not null and ${table.endReason} in ('signed_out', 'suspended', 'removed', 'role_changed', 'reuse_detected'))`,
      ),
      check(
        'staff_sessions_ends_after_start',
        sql`${table.endsAt} > ${table.startedAt}`,
      ),
    ],
  );

  return {
    staffRoles,
    staffMembers,
    staffInvites,
    staffAuthenticators,
    staffBackupCodes,
    staffAttempts,
    staffPendingSignIns,
    staffSessions,
  };
};

export type StaffTables = ReturnType<typeof staffTables>;

/**
 * Staff tables are global, for the reasons above. Do not add a table here
 * to make the tenancy check pass; add one only when it truly belongs to no
 * business.
 */
export const STAFF_GLOBAL_TABLES = [
  'staff_roles',
  'staff_members',
  'staff_invites',
  'staff_authenticators',
  'staff_backup_codes',
  'staff_attempts',
  'staff_pending_sign_ins',
  'staff_sessions',
] as const;
