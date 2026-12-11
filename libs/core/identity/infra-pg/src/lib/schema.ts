import { sql } from 'drizzle-orm';
import {
  bigint,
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
 * The identity tables: users, what they sign in with, one-time codes,
 * sessions, the count of wrong passwords, and passkeys.
 *
 *   export const identity = identityTables(core);
 *
 * Needs Henson's line-by-line review, like every table definition that
 * becomes a migration.
 *
 * THESE TABLES ARE NOT TENANT-SCOPED, ON PURPOSE. A user is a person, not
 * part of a business: one person can be a member of several businesses and
 * signs in once for all of them. So there are no tenant columns and no
 * row-level security policy here, and each table is listed in
 * IDENTITY_GLOBAL_TABLES for the tenancy schema check to skip. Which
 * businesses a user may enter is decided by memberships, which ARE
 * tenant-scoped.
 *
 * They hold personal data (names, phone numbers, email addresses) and
 * password hashes. Nothing but core/identity reads them.
 */
export const identityTables = (schema: PgSchema) => {
  const users = schema.table(
    'users',
    {
      id: uuid('id').primaryKey(),
      name: text('name').notNull(),
      /** "en", "fr" or "ar". */
      locale: text('locale').notNull(),
      /** "pending", "active", "suspended" or "deleted". */
      status: text('status').notNull(),
      /** An Argon2id hash in PHC form, or null for an account with no password. */
      passwordHash: text('password_hash'),
      passwordChangedAt: timestamp('password_changed_at', {
        withTimezone: true,
        precision: 3,
      }),
      createdAt: timestamp('created_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
      updatedAt: timestamp('updated_at', { withTimezone: true })
        .notNull()
        .defaultNow(),
      version: integer('version').notNull().default(1),
    },
    (table) => [
      check(
        'users_status',
        sql`${table.status} in ('pending', 'active', 'suspended', 'deleted')`,
      ),
    ],
  );

  const userIdentifiers = schema.table(
    'user_identifiers',
    {
      /** "phone" or "email". */
      kind: text('kind').notNull(),
      /** E.164 for a phone, lower case for an email. */
      value: text('value').notNull(),
      userId: uuid('user_id')
        .notNull()
        .references(() => users.id, { onDelete: 'cascade' }),
      /** When the person proved they hold it. Null until then. */
      verifiedAt: timestamp('verified_at', {
        withTimezone: true,
        precision: 3,
      }),
      createdAt: timestamp('created_at', { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      // One holder per phone number and per email, in the whole system. This
      // is the rule that makes "sign in with your phone number" mean one
      // person.
      primaryKey({
        name: 'user_identifiers_pk',
        columns: [table.kind, table.value],
      }),
      // A user has at most one phone and one email.
      uniqueIndex('user_identifiers_user_kind_uq').on(table.userId, table.kind),
      check('user_identifiers_kind', sql`${table.kind} in ('phone', 'email')`),
    ],
  );

  const otpChallenges = schema.table(
    'otp_challenges',
    {
      id: uuid('id').primaryKey(),
      /**
       * Not a foreign key: a code row outlives a discarded sign-up, so that
       * the resend limits still count it.
       */
      userId: uuid('user_id').notNull(),
      identifierKind: text('identifier_kind').notNull(),
      identifierValue: text('identifier_value').notNull(),
      /** "verify_identifier", "login", "password_reset" or "recovery". */
      purpose: text('purpose').notNull(),
      /** "sms", "whatsapp" or "email". */
      channel: text('channel').notNull(),
      /** A keyed hash (HMAC-SHA-256) of the code, in hex. Never the code. */
      codeHash: text('code_hash').notNull(),
      createdAt: timestamp('created_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
      expiresAt: timestamp('expires_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
      /** Wrong attempts so far. */
      attempts: integer('attempts').notNull().default(0),
      /** When it was used or killed. Null while live. */
      consumedAt: timestamp('consumed_at', {
        withTimezone: true,
        precision: 3,
      }),
    },
    (table) => [
      index('otp_challenges_lookup_idx').on(
        table.identifierKind,
        table.identifierValue,
        table.purpose,
        table.createdAt,
      ),
      // For the job that clears expired codes (ADR 0073).
      index('otp_challenges_expiry_idx').on(table.expiresAt),
      check('otp_challenges_attempts', sql`${table.attempts} >= 0`),
      check(
        'otp_challenges_kind',
        sql`${table.identifierKind} in ('phone', 'email')`,
      ),
      check(
        'otp_challenges_purpose',
        sql`${table.purpose} in ('verify_identifier', 'login', 'password_reset', 'recovery', 'identifier_change')`,
      ),
      check(
        'otp_challenges_channel',
        sql`${table.channel} in ('sms', 'whatsapp', 'email')`,
      ),
    ],
  );

  const sessions = schema.table(
    'sessions',
    {
      id: uuid('id').primaryKey(),
      userId: uuid('user_id')
        .notNull()
        .references(() => users.id, { onDelete: 'cascade' }),
      /** "password", "otp" or "passkey". */
      method: text('method').notNull(),
      /**
       * "authenticator" or "backup_code": the second step the sign-in
       * finished with (ADR 0088). Null when there was none.
       */
      secondStep: text('second_step'),
      /** What the device calls itself. Shown to its owner only; not trusted. */
      deviceName: text('device_name'),
      createdAt: timestamp('created_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
      lastUsedAt: timestamp('last_used_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
      revokedAt: timestamp('revoked_at', { withTimezone: true, precision: 3 }),
      /** Why it ended. Set exactly when revoked_at is. */
      revokeReason: text('revoke_reason'),
    },
    (table) => [
      index('sessions_user_idx').on(table.userId, table.lastUsedAt),
      // For the job that clears ended sessions (ADR 0073): those signed
      // out, and those nobody used for long.
      index('sessions_revoked_idx')
        .on(table.revokedAt)
        .where(sql`${table.revokedAt} is not null`),
      index('sessions_idle_idx')
        .on(table.lastUsedAt)
        .where(sql`${table.revokedAt} is null`),
      check(
        'sessions_method',
        sql`${table.method} in ('password', 'otp', 'passkey')`,
      ),
      check(
        'sessions_second_step',
        sql`${table.secondStep} is null or ${table.secondStep} in ('authenticator', 'backup_code')`,
      ),
      check(
        'sessions_revoke_reason',
        sql`${table.revokeReason} is null or ${table.revokeReason} in ('signed_out', 'signed_out_everywhere', 'password_changed', 'reuse_detected', 'recovered', 'identifier_change_cancelled', 'role_changed', 'strong_factor_required')`,
      ),
      check(
        'sessions_revoked_with_reason',
        sql`(${table.revokedAt} is null) = (${table.revokeReason} is null)`,
      ),
    ],
  );

  const sessionTokenPairs = schema.table(
    'session_token_pairs',
    {
      id: uuid('id').primaryKey(),
      sessionId: uuid('session_id')
        .notNull()
        .references(() => sessions.id, { onDelete: 'cascade' }),
      /** The pair this one replaced. Null for the pair issued at sign-in. */
      parentId: uuid('parent_id'),
      /** SHA-256 of the access token, in hex. Never the token. */
      accessHash: text('access_hash').notNull(),
      /** SHA-256 of the refresh token, in hex. Never the token. */
      refreshHash: text('refresh_hash').notNull(),
      issuedAt: timestamp('issued_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
      accessExpiresAt: timestamp('access_expires_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
      refreshExpiresAt: timestamp('refresh_expires_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
      /** When its refresh token was used, or when it was killed. Null while current. */
      rotatedAt: timestamp('rotated_at', { withTimezone: true, precision: 3 }),
    },
    (table) => [
      // Every request looks a pair up by one of these two.
      uniqueIndex('session_token_pairs_access_uq').on(table.accessHash),
      uniqueIndex('session_token_pairs_refresh_uq').on(table.refreshHash),
      index('session_token_pairs_session_idx').on(table.sessionId),
      index('session_token_pairs_parent_idx').on(table.parentId),
      // For the job that clears replaced pairs (ADR 0073).
      index('session_token_pairs_replaced_idx')
        .on(table.refreshExpiresAt)
        .where(sql`${table.rotatedAt} is not null`),
      check(
        'session_token_pairs_distinct_hashes',
        sql`${table.accessHash} <> ${table.refreshHash}`,
      ),
    ],
  );

  const passwordAttempts = schema.table(
    'password_attempts',
    {
      userId: uuid('user_id')
        .primaryKey()
        .references(() => users.id, { onDelete: 'cascade' }),
      /** Password attempts since the last right one. */
      count: integer('count').notNull(),
      lastAttemptAt: timestamp('last_attempt_at', {
        withTimezone: true,
        precision: 3,
      }),
      /** Password sign-in is refused until this moment. Null when not locked. */
      lockedUntil: timestamp('locked_until', {
        withTimezone: true,
        precision: 3,
      }),
    },
    (table) => [check('password_attempts_count', sql`${table.count} >= 0`)],
  );

  const passkeys = schema.table(
    'passkeys',
    {
      id: uuid('id').primaryKey(),
      userId: uuid('user_id')
        .notNull()
        .references(() => users.id, { onDelete: 'cascade' }),
      /** The id the device gave the credential, in URL-safe base64. */
      credentialId: text('credential_id').notNull(),
      /** The PUBLIC key, COSE-encoded, in URL-safe base64. Not a secret. */
      publicKey: text('public_key').notNull(),
      /**
       * The use count the device last reported: an unsigned 32-bit number,
       * which does not fit a PostgreSQL integer.
       */
      signCount: bigint('sign_count', { mode: 'number' }).notNull(),
      transports: text('transports').array().notNull(),
      multiDevice: boolean('multi_device').notNull(),
      backedUp: boolean('backed_up').notNull(),
      name: text('name').notNull(),
      createdAt: timestamp('created_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
      lastUsedAt: timestamp('last_used_at', {
        withTimezone: true,
        precision: 3,
      }),
    },
    (table) => [
      // One passkey, one account: this is what a sign-in looks it up by.
      uniqueIndex('passkeys_credential_uq').on(table.credentialId),
      index('passkeys_user_idx').on(table.userId, table.createdAt),
      check('passkeys_sign_count', sql`${table.signCount} >= 0`),
    ],
  );

  const passkeyChallenges = schema.table(
    'passkey_challenges',
    {
      id: uuid('id').primaryKey(),
      /** "registration" or "authentication". */
      ceremony: text('ceremony').notNull(),
      /**
       * The signed-in user registering a passkey; null for a sign-in. Not a
       * foreign key: a challenge lives five minutes and is checked against
       * the user when it is used.
       */
      userId: uuid('user_id'),
      /** The random value the device must sign, in URL-safe base64. */
      challenge: text('challenge').notNull(),
      createdAt: timestamp('created_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
      expiresAt: timestamp('expires_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
    },
    (table) => [
      // For the job that clears challenges nobody answered.
      index('passkey_challenges_expiry_idx').on(table.expiresAt),
      check(
        'passkey_challenges_ceremony',
        sql`${table.ceremony} in ('registration', 'authentication')`,
      ),
      // A registration is always some user's; a sign-in never is.
      check(
        'passkey_challenges_user',
        sql`(${table.ceremony} = 'registration') = (${table.userId} is not null)`,
      ),
    ],
  );

  /**
   * Step-ups started and not yet proved (ADR 0086). A person's, whatever
   * business the action is in, so global like the rest. The session and the
   * business are not foreign keys: a start lives five minutes and both are
   * checked when it is used.
   */
  const stepUpStarts = schema.table(
    'step_up_starts',
    {
      id: uuid('id').primaryKey(),
      userId: uuid('user_id')
        .notNull()
        .references(() => users.id, { onDelete: 'cascade' }),
      sessionId: uuid('session_id').notNull(),
      /** Null for an action on the person's own account. */
      businessId: uuid('business_id'),
      /** The registered action, such as "core.passkeys.remove". */
      action: text('action').notNull(),
      service: text('service').notNull(),
      /** The keyed fingerprint of the action's request (ADR 0089): HMAC-SHA-256, in hex. */
      requestHash: text('request_hash').notNull(),
      idempotencyKey: text('idempotency_key').notNull(),
      /** "passkey", "authenticator", "password_and_code" or "code". */
      factor: text('factor').notNull(),
      /** For a passkey: the challenge it must sign. Not a secret. */
      passkeyChallenge: text('passkey_challenge'),
      /** For a code: its hash, never the code. */
      codeHash: text('code_hash'),
      /** Wrong answers so far. */
      answers: integer('answers').notNull(),
      createdAt: timestamp('created_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
      expiresAt: timestamp('expires_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
    },
    (table) => [
      // A person's starts, oldest first: to end the oldest, and to count codes.
      index('step_up_starts_user_idx').on(table.userId, table.createdAt),
      // For the job that clears starts nobody finished.
      index('step_up_starts_expiry_idx').on(table.expiresAt),
      check(
        'step_up_starts_factor',
        sql`${table.factor} in ('passkey', 'authenticator', 'password_and_code', 'code')`,
      ),
      // A passkey start holds a challenge; a start that sends a code holds
      // its hash; an authenticator start holds neither (ADR 0087).
      check(
        'step_up_starts_proof',
        sql`(${table.factor} = 'passkey') = (${table.passkeyChallenge} is not null) and (${table.factor} in ('password_and_code', 'code')) = (${table.codeHash} is not null)`,
      ),
      check('step_up_starts_answers', sql`${table.answers} >= 0`),
    ],
  );

  /** Wrong step-up answers counted for a person (ADR 0086). */
  const stepUpLockouts = schema.table(
    'step_up_lockouts',
    {
      userId: uuid('user_id')
        .primaryKey()
        .references(() => users.id, { onDelete: 'cascade' }),
      count: integer('count').notNull(),
      lastAttemptAt: timestamp('last_attempt_at', {
        withTimezone: true,
        precision: 3,
      }),
      /** Step-ups are refused until this moment. Null when not locked. */
      lockedUntil: timestamp('locked_until', {
        withTimezone: true,
        precision: 3,
      }),
    },
    (table) => [check('step_up_lockouts_count', sql`${table.count} >= 0`)],
  );

  /**
   * People's authenticator apps (ADR 0087), one each: pending while being
   * set up, then active. The secret is sealed with a key kept outside the
   * database (IDENTITY_TOTP_KEY); the row says which key.
   */
  const authenticators = schema.table(
    'authenticators',
    {
      userId: uuid('user_id')
        .primaryKey()
        .references(() => users.id, { onDelete: 'cascade' }),
      /** "pending" or "active". */
      status: text('status').notNull(),
      secretCiphertext: text('secret_ciphertext').notNull(),
      secretKeyId: text('secret_key_id').notNull(),
      /** When a right code from the app proved it holds the secret. */
      checkedAt: timestamp('checked_at', { withTimezone: true, precision: 3 }),
      /** Wrong codes while pending. */
      checks: integer('checks').notNull(),
      /** The last time step a code was taken for: each code works once. */
      lastStep: bigint('last_step', { mode: 'number' }),
      createdAt: timestamp('created_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
      confirmedAt: timestamp('confirmed_at', {
        withTimezone: true,
        precision: 3,
      }),
      /** When a pending one is dropped. Null once active. */
      expiresAt: timestamp('expires_at', { withTimezone: true, precision: 3 }),
    },
    (table) => [
      // For the job that clears setups nobody finished.
      index('authenticators_expiry_idx').on(table.expiresAt),
      check(
        'authenticators_status',
        sql`${table.status} in ('pending', 'active')`,
      ),
      // Pending: waits until a set time. Active: has been turned on.
      check(
        'authenticators_state',
        sql`(${table.status} = 'pending') = (${table.expiresAt} is not null) and (${table.status} = 'active') = (${table.confirmedAt} is not null)`,
      ),
      check('authenticators_checks', sql`${table.checks} >= 0`),
    ],
  );

  /**
   * Backup codes (ADR 0087), as keyed hashes, never the codes. A set is
   * "pending" while shown and not yet turned on, then "active".
   */
  const backupCodes = schema.table(
    'backup_codes',
    {
      userId: uuid('user_id')
        .notNull()
        .references(() => users.id, { onDelete: 'cascade' }),
      /** "pending" or "active". */
      codeSet: text('code_set').notNull(),
      codeHash: text('code_hash').notNull(),
      createdAt: timestamp('created_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
      usedAt: timestamp('used_at', { withTimezone: true, precision: 3 }),
    },
    (table) => [
      primaryKey({ columns: [table.userId, table.codeSet, table.codeHash] }),
      // For the job that clears sets nobody turned on.
      index('backup_codes_pending_idx')
        .on(table.createdAt)
        .where(sql`${table.codeSet} = 'pending'`),
      check('backup_codes_set', sql`${table.codeSet} in ('pending', 'active')`),
      // A code is used only once it works.
      check(
        'backup_codes_used',
        sql`${table.usedAt} is null or ${table.codeSet} = 'active'`,
      ),
    ],
  );

  /**
   * Sign-ins waiting for their second step (ADR 0087, ADR 0088): the right
   * password or code was given, and a code from the authenticator app or a
   * backup code is still to come. A hash of the token, never the token.
   */
  const pendingSignIns = schema.table(
    'pending_sign_ins',
    {
      id: uuid('id').primaryKey(),
      tokenHash: text('token_hash').notNull().unique(),
      userId: uuid('user_id')
        .notNull()
        .references(() => users.id, { onDelete: 'cascade' }),
      /** How the first step was proved: "password" or "otp". */
      method: text('method').notNull(),
      deviceName: text('device_name'),
      /** Wrong codes so far. */
      checks: integer('checks').notNull(),
      createdAt: timestamp('created_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
      expiresAt: timestamp('expires_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
    },
    (table) => [
      // For the job that clears those nobody finished.
      index('pending_sign_ins_expiry_idx').on(table.expiresAt),
      index('pending_sign_ins_user_idx').on(table.userId),
      check(
        'pending_sign_ins_method',
        sql`${table.method} in ('password', 'otp')`,
      ),
      check('pending_sign_ins_checks', sql`${table.checks} >= 0`),
    ],
  );

  /**
   * Tier 2 recoveries (ADR 0087, ADR 0090): a person without their strong
   * factors asks, waits, and after the wait removes them. At most one open
   * per person. A hash of the cancel link's token, never the token. Kept a
   * year after it starts, then cleared (ADR 0073); the account's audit trail
   * keeps every step.
   */
  const recoveryRequests = schema.table(
    'recovery_requests',
    {
      id: uuid('id').primaryKey(),
      userId: uuid('user_id')
        .notNull()
        .references(() => users.id, { onDelete: 'cascade' }),
      /** The phone number or email it was started with; only it completes it. */
      identifierKind: text('identifier_kind').notNull(),
      identifierValue: text('identifier_value').notNull(),
      cancelTokenHash: text('cancel_token_hash').notNull().unique(),
      /** "open", "cancelled", "completed" or "expired". */
      status: text('status').notNull(),
      startedAt: timestamp('started_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
      /** When it can be completed. */
      readyAt: timestamp('ready_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
      /** When it can no longer be completed. */
      expiresAt: timestamp('expires_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
      /** When it was cancelled, completed or marked expired. Null while open. */
      endedAt: timestamp('ended_at', { withTimezone: true, precision: 3 }),
      /** "link", "session" or "sign_in". Set only when cancelled. */
      cancelledBy: text('cancelled_by'),
    },
    (table) => [
      // One open recovery per person.
      uniqueIndex('recovery_requests_open_uq')
        .on(table.userId)
        .where(sql`${table.status} = 'open'`),
      // The last cancel, and the count of recent starts.
      index('recovery_requests_user_started_idx').on(
        table.userId,
        table.startedAt,
      ),
      // For the job that clears old ones.
      index('recovery_requests_started_idx').on(table.startedAt),
      check(
        'recovery_requests_kind',
        sql`${table.identifierKind} in ('phone', 'email')`,
      ),
      check(
        'recovery_requests_status',
        sql`${table.status} in ('open', 'cancelled', 'completed', 'expired')`,
      ),
      check(
        'recovery_requests_cancelled_by',
        sql`${table.cancelledBy} is null or ${table.cancelledBy} in ('link', 'session', 'sign_in')`,
      ),
      check(
        'recovery_requests_ended',
        sql`(${table.status} = 'open') = (${table.endedAt} is null)`,
      ),
      check(
        'recovery_requests_canceller',
        sql`(${table.status} = 'cancelled') = (${table.cancelledBy} is not null)`,
      ),
      check(
        'recovery_requests_times',
        sql`${table.readyAt} > ${table.startedAt} and ${table.expiresAt} > ${table.readyAt}`,
      ),
    ],
  );

  /**
   * Changes of phone number or email (ADR 0087, ADR 0092). For seven days
   * one can be cancelled from the old one, holds the old one for its
   * person, keeps the new one from starting a recovery, and keeps another
   * of its kind from being made. Global, as the identifiers are.
   */
  const identifierChanges = schema.table(
    'identifier_changes',
    {
      id: uuid('id').primaryKey(),
      userId: uuid('user_id')
        .notNull()
        .references(() => users.id, { onDelete: 'cascade' }),
      /** "phone" or "email". */
      kind: text('kind').notNull(),
      /** The verified one it replaced; null for an addition. */
      oldValue: text('old_value'),
      /** The one it put in place. */
      newValue: text('new_value').notNull(),
      cancelTokenHash: text('cancel_token_hash').notNull().unique(),
      /** "made" or "cancelled". */
      status: text('status').notNull(),
      madeAt: timestamp('made_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
      /** When it can no longer be cancelled, and the holds end. */
      settlesAt: timestamp('settles_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
      cancelledAt: timestamp('cancelled_at', {
        withTimezone: true,
        precision: 3,
      }),
    },
    (table) => [
      // A person's latest change of a kind.
      index('identifier_changes_user_kind_idx').on(
        table.userId,
        table.kind,
        table.madeAt,
      ),
      // What a change put in place, and what it holds.
      index('identifier_changes_new_idx').on(table.kind, table.newValue),
      index('identifier_changes_old_idx').on(table.kind, table.oldValue),
      // For the job that clears old ones.
      index('identifier_changes_made_idx').on(table.madeAt),
      check(
        'identifier_changes_kind',
        sql`${table.kind} in ('phone', 'email')`,
      ),
      check(
        'identifier_changes_status',
        sql`${table.status} in ('made', 'cancelled')`,
      ),
      check(
        'identifier_changes_cancelled',
        sql`(${table.status} = 'cancelled') = (${table.cancelledAt} is not null)`,
      ),
      check(
        'identifier_changes_values',
        sql`${table.oldValue} is null or ${table.oldValue} <> ${table.newValue}`,
      ),
      check(
        'identifier_changes_times',
        sql`${table.settlesAt} > ${table.madeAt}`,
      ),
    ],
  );

  return {
    users,
    userIdentifiers,
    otpChallenges,
    sessions,
    sessionTokenPairs,
    passwordAttempts,
    passkeys,
    passkeyChallenges,
    stepUpStarts,
    stepUpLockouts,
    authenticators,
    backupCodes,
    pendingSignIns,
    recoveryRequests,
    identifierChanges,
  };
};

export type IdentityTables = ReturnType<typeof identityTables>;

/**
 * The identity tables, as "table" names for the tenancy schema check's
 * exempt list: `IDENTITY_GLOBAL_TABLES.map((name) => `${schema}.${name}`)`.
 * Each is global for the reason given above. Do not add a table here to make
 * the check pass; add one only when it truly belongs to no business.
 */
export const IDENTITY_GLOBAL_TABLES = [
  'users',
  'user_identifiers',
  'otp_challenges',
  'sessions',
  'session_token_pairs',
  'password_attempts',
  'passkeys',
  'passkey_challenges',
  'step_up_starts',
  'step_up_lockouts',
  'authenticators',
  'backup_codes',
  'pending_sign_ins',
  'recovery_requests',
  'identifier_changes',
] as const;
