import { tenantColumns, tenantIsolation } from '@hk/platform/db';
import { sql } from 'drizzle-orm';
import {
  boolean,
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
 * The access tables: the roles, memberships and invites of each business,
 * the directory of who belongs to which business, and the one that says
 * which business an invite link belongs to.
 *
 *   export const access = accessTables(core);
 *
 * Needs Henson's line-by-line review, like every table definition that
 * becomes a migration.
 *
 * `roles`, `memberships`, `invites`, `member_pins` and `step_up_attempts`
 * ARE tenant-scoped: they have the tenant columns and the row-level
 * security policy, and are reached through ScopedRepository. What a person
 * may do in a business, who works there, whom it has invited, and the PINs
 * its members approve with, is that business's data.
 *
 * `user_businesses` and `invite_tokens` are NOT, on purpose, and are the
 * only two. Each answers a question that has to be asked before a business
 * is chosen, and holds the least that answers it.
 *
 * `user_businesses` answers the
 * question that has to be asked before a business is chosen: "which
 * businesses may this person enter?". Row-level security hides every
 * business's rows until one is chosen, so that question cannot be answered
 * from behind it. The table therefore holds the least that answers it: the
 * person, the business, its tenant, and whether the membership is active.
 * No role, no permission, no branch. It is written in the same transaction
 * as the membership it mirrors, and it only ever says where to look: the
 * membership itself decides.
 *
 * `invite_tokens` answers "which business does this invite link belong
 * to?": the hash of the link's token, the business, and the invite's id. No
 * phone number, no email, no role. It is written in the same transaction as
 * the invite, and it only says where to look: the invite itself, read
 * inside its business, decides.
 */
export const accessTables = (schema: PgSchema) => {
  const roles = schema.table(
    'roles',
    {
      ...tenantColumns,
      /** The built-in role this is the business's copy of. Null for a custom role. */
      key: text('key'),
      name: text('name').notNull(),
      /** "resource:action" strings from the permission registry. Ignored for the owner. */
      permissions: text('permissions').array().notNull(),
      /**
       * Whoever holds it must have a passkey or the authenticator app (ADR
       * 0094). True for the owner role, whatever is read here.
       */
      requiresStrongFactor: boolean('requires_strong_factor')
        .notNull()
        .default(false),
    },
    (table) => [
      // One copy of each built-in role in a business.
      uniqueIndex('roles_business_key_uq')
        .on(table.businessId, table.key)
        .where(sql`${table.key} is not null`),
      // No two roles of a business share a name, whatever the case.
      uniqueIndex('roles_business_name_uq').on(
        table.businessId,
        sql`lower(${table.name})`,
      ),
      check(
        'roles_key',
        sql`${table.key} is null or ${table.key} in ('owner', 'manager', 'accountant', 'cashier', 'storekeeper', 'hr_officer', 'viewer', 'external_accountant')`,
      ),
      ...tenantIsolation('roles', table),
    ],
  );

  const memberships = schema.table(
    'memberships',
    {
      ...tenantColumns,
      /**
       * The person. Not a foreign key into the users table: that table is
       * global, and a tenant-scoped row should not hold a lock on it.
       */
      userId: uuid('user_id').notNull(),
      /**
       * The role held. Not a foreign key: a removed membership keeps the id
       * of a role that may since have been deleted. A member whose role is
       * gone is refused everywhere.
       */
      roleId: uuid('role_id').notNull(),
      /** The branches the person may work in. Null means every branch. */
      branchIds: uuid('branch_ids').array(),
      /** "active", "suspended" or "removed". */
      status: text('status').notNull(),
      joinedAt: timestamp('joined_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
      /**
       * What Home is arranged around, as the person said (ADR 0140): "owner",
       * "accountant", "manager" or "other". Null until they say. It grants
       * nothing.
       */
      homeFocus: text('home_focus'),
    },
    (table) => [
      // A person has one membership in a business, whatever its status.
      uniqueIndex('memberships_business_user_uq').on(
        table.businessId,
        table.userId,
      ),
      index('memberships_business_role_idx').on(table.businessId, table.roleId),
      check(
        'memberships_status',
        sql`${table.status} in ('active', 'suspended', 'removed')`,
      ),
      check(
        'memberships_home_focus',
        sql`${table.homeFocus} is null or ${table.homeFocus} in ('owner', 'accountant', 'manager', 'other')`,
      ),
      // "No branch at all" is not a limit; that is what suspending is for.
      check(
        'memberships_branches',
        sql`${table.branchIds} is null or cardinality(${table.branchIds}) > 0`,
      ),
      ...tenantIsolation('memberships', table),
    ],
  );

  const userBusinesses = schema.table(
    'user_businesses',
    {
      userId: uuid('user_id').notNull(),
      businessId: uuid('business_id').notNull(),
      tenantId: uuid('tenant_id').notNull(),
      /** True while the membership is active. */
      active: boolean('active').notNull(),
      /**
       * The membership's role requires a passkey or the authenticator app
       * (ADR 0094). What a sign-in reads, outside any business.
       */
      strongFactorRequired: boolean('strong_factor_required')
        .notNull()
        .default(false),
      updatedAt: timestamp('updated_at', { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      primaryKey({
        name: 'user_businesses_pk',
        columns: [table.userId, table.businessId],
      }),
    ],
  );

  const invites = schema.table(
    'invites',
    {
      ...tenantColumns,
      /** Who is invited: "phone" or "email", and the number or address. */
      identifierKind: text('identifier_kind').notNull(),
      identifierValue: text('identifier_value').notNull(),
      /** The role offered. Not a foreign key, as in memberships. */
      roleId: uuid('role_id').notNull(),
      /** The branches offered. Null means every branch. */
      branchIds: uuid('branch_ids').array(),
      /** "pending", "accepted" or "cancelled". */
      status: text('status').notNull(),
      /** The member who answers for the invite: whoever sent it last. */
      invitedBy: uuid('invited_by').notNull(),
      /** SHA-256 of the token in the link, in hex. The token is never stored. */
      tokenHash: text('token_hash').notNull(),
      invitedAt: timestamp('invited_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
      expiresAt: timestamp('expires_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
      /** Null when the last send reached nobody. */
      lastSentAt: timestamp('last_sent_at', {
        withTimezone: true,
        precision: 3,
      }),
      sendCount: integer('send_count').notNull(),
      acceptedBy: uuid('accepted_by'),
      acceptedAt: timestamp('accepted_at', {
        withTimezone: true,
        precision: 3,
      }),
    },
    (table) => [
      // One waiting invite per phone number or email in a business. Settled
      // ones are kept as a record and do not block a new invite.
      uniqueIndex('invites_business_pending_uq')
        .on(table.businessId, table.identifierKind, table.identifierValue)
        .where(sql`${table.status} = 'pending'`),
      index('invites_business_invited_at_idx').on(
        table.businessId,
        table.invitedAt,
      ),
      check(
        'invites_status',
        sql`${table.status} in ('pending', 'accepted', 'cancelled')`,
      ),
      check(
        'invites_identifier_kind',
        sql`${table.identifierKind} in ('phone', 'email')`,
      ),
      check(
        'invites_branches',
        sql`${table.branchIds} is null or cardinality(${table.branchIds}) > 0`,
      ),
      check('invites_send_count', sql`${table.sendCount} >= 1`),
      // Accepted means by someone, at some time; anything else means neither.
      check(
        'invites_accepted',
        sql`(${table.status} = 'accepted') = (${table.acceptedBy} is not null) and (${table.status} = 'accepted') = (${table.acceptedAt} is not null)`,
      ),
      ...tenantIsolation('invites', table),
    ],
  );

  const inviteTokens = schema.table(
    'invite_tokens',
    {
      /** SHA-256 of the token, in hex. One token leads to one invite. */
      tokenHash: text('token_hash').primaryKey(),
      tenantId: uuid('tenant_id').notNull(),
      businessId: uuid('business_id').notNull(),
      inviteId: uuid('invite_id').notNull(),
      createdAt: timestamp('created_at', { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      // One live link per invite: sending again replaces it.
      uniqueIndex('invite_tokens_invite_uq').on(table.inviteId),
    ],
  );

  const memberPins = schema.table(
    'member_pins',
    {
      ...tenantColumns,
      /** The membership the PIN belongs to. Not a foreign key, as elsewhere here. */
      membershipId: uuid('membership_id').notNull(),
      /**
       * The slow hash of the PIN (Argon2id), with its salt and parameters.
       * The PIN itself is never stored. A six-digit PIN has only a million
       * possibilities, so this column must be treated as a secret: it is
       * not for reports, exports or logs.
       */
      pinHash: text('pin_hash').notNull(),
      /** Goes up by one each time the member sets a PIN. */
      pinVersion: integer('pin_version').notNull(),
      setAt: timestamp('set_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
    },
    (table) => [
      // One PIN per member.
      uniqueIndex('member_pins_business_membership_uq').on(
        table.businessId,
        table.membershipId,
      ),
      check('member_pins_version', sql`${table.pinVersion} >= 1`),
      ...tenantIsolation('member_pins', table),
    ],
  );

  const stepUpAttempts = schema.table(
    'step_up_attempts',
    {
      ...tenantColumns,
      /** "device" or "member": what the count is for. */
      subjectKind: text('subject_kind').notNull(),
      /** The device's own id, or the approver's membership id. */
      subjectId: text('subject_id').notNull(),
      /** PIN attempts since the last right one. */
      count: integer('count').notNull(),
      lastAttemptAt: timestamp('last_attempt_at', {
        withTimezone: true,
        precision: 3,
      }),
      /** No PIN is checked for this subject until this moment. Null when not locked. */
      lockedUntil: timestamp('locked_until', {
        withTimezone: true,
        precision: 3,
      }),
    },
    (table) => [
      uniqueIndex('step_up_attempts_subject_uq').on(
        table.businessId,
        table.subjectKind,
        table.subjectId,
      ),
      check(
        'step_up_attempts_kind',
        sql`${table.subjectKind} in ('device', 'member')`,
      ),
      check('step_up_attempts_count', sql`${table.count} >= 0`),
      check(
        'step_up_attempts_subject',
        sql`char_length(${table.subjectId}) between 1 and 64`,
      ),
      ...tenantIsolation('step_up_attempts', table),
    ],
  );

  return {
    roles,
    memberships,
    userBusinesses,
    invites,
    inviteTokens,
    memberPins,
    stepUpAttempts,
  };
};

export type AccessTables = ReturnType<typeof accessTables>;

/**
 * The two access tables that are global, as "table" names for the tenancy
 * schema check's exempt list. `roles`, `memberships`, `invites`,
 * `member_pins` and `step_up_attempts` are not on it and must never be.
 */
export const ACCESS_GLOBAL_TABLES = [
  'user_businesses',
  'invite_tokens',
] as const;
