import { tenantColumns, tenantIsolation } from '@hk/platform/db';
import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  index,
  integer,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type PgSchema,
} from 'drizzle-orm/pg-core';

/**
 * What is known about each stored file. The bytes are in object storage;
 * this table says what they are and where.
 *
 *   export const files = filesTable(core);
 *
 * Needs Henson's line-by-line review, like every table definition that
 * becomes a migration.
 *
 * - A business table: tenantColumns, the tenant index and the row-level
 *   security policy.
 * - object_key is unique: two records never point at the same bytes.
 * - The checks tie size and hash to the status: unknown while pending, known
 *   from then on.
 * - uploaded_at and uploaded_by are the application's own values. They are
 *   kept apart from created_at and created_by, which the database and the
 *   repository stamp.
 */
export const filesTable = (schema: PgSchema) =>
  schema.table(
    'files',
    {
      ...tenantColumns,
      /** "attachment", "image", "import" or "export". */
      purpose: text('purpose').notNull(),
      /** The cleaned file name, for display and download. */
      name: text('name').notNull(),
      contentType: text('content_type').notNull(),
      /** "pending", "stored" or "deleted". */
      status: text('status').notNull(),
      /** Bytes. Null while pending. */
      size: bigint('size', { mode: 'number' }),
      /** SHA-256 of the bytes, 64 hex characters. Null while pending. */
      sha256: text('sha256'),
      objectKey: text('object_key').notNull(),
      uploadedAt: timestamp('uploaded_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
      uploadedBy: uuid('uploaded_by'),
    },
    (table) => [
      uniqueIndex('files_object_key_uq').on(table.objectKey),
      check(
        'files_status',
        sql`${table.status} in ('pending', 'stored', 'deleted')`,
      ),
      check(
        'files_stored_facts',
        // "is not null" is spelled out on purpose. A check only rejects a
        // definite false, and `null >= 0` is null, which would let a stored
        // file with no size through.
        sql`(${table.status} = 'pending' and ${table.size} is null and ${table.sha256} is null) or (${table.status} <> 'pending' and ${table.size} is not null and ${table.size} >= 0 and ${table.sha256} is not null and ${table.sha256} ~ '^[0-9a-f]{64}$')`,
      ),
      ...tenantIsolation('files', table),
    ],
  );

export type FilesTable = ReturnType<typeof filesTable>;

/**
 * The files that may need clearing up, across every business (ADR 0074).
 *
 *   export const fileCleanups = fileCleanupsTable(core);
 *
 * Needs Henson's line-by-line review, like every table definition that
 * becomes a migration.
 *
 * THIS TABLE IS NOT TENANT-SCOPED, ON PURPOSE, like `user_businesses` (ADR
 * 0020). Row-level security hides every business's files until one is
 * chosen, so core's worker could not otherwise find the uploads that never
 * ended and the bytes left behind. It holds the least that says where to
 * look: the file's id, its business and tenant, why, and when. No name, no
 * key, no type. It is written in the same tenant transaction as the record
 * change it goes with, and only for that business. The file's own record,
 * read inside its business, decides what is done.
 */
export const fileCleanupsTable = (schema: PgSchema) =>
  schema.table(
    'file_cleanups',
    {
      fileId: uuid('file_id').primaryKey(),
      tenantId: uuid('tenant_id').notNull(),
      businessId: uuid('business_id').notNull(),
      /** "upload" or "removal". */
      reason: text('reason').notNull(),
      /** When to look at it; moved on while a worker holds it. */
      dueAt: timestamp('due_at', {
        withTimezone: true,
        precision: 3,
      }).notNull(),
      /** How many times clearing it up has failed. */
      attempts: integer('attempts').notNull().default(0),
      createdAt: timestamp('created_at', { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      index('file_cleanups_due_idx').on(table.dueAt, table.fileId),
      check(
        'file_cleanups_reason',
        sql`${table.reason} in ('upload', 'removal')`,
      ),
      check('file_cleanups_attempts', sql`${table.attempts} >= 0`),
    ],
  );

export type FileCleanupsTable = ReturnType<typeof fileCleanupsTable>;

/**
 * The files table that is global, as a "table" name for the tenancy schema
 * check's exempt list. `files` is not on it and must never be.
 */
export const FILES_GLOBAL_TABLES = ['file_cleanups'] as const;
