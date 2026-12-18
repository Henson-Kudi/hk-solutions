import { tenantColumns, tenantIsolation } from '@hk/platform/db';
import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type PgSchema,
} from 'drizzle-orm/pg-core';

/**
 * The document numbering tables (ADR 0040).
 *
 *   export const documents = documentsTables(core);
 *
 * Needs Henson's line-by-line review, like every table definition that
 * becomes a migration.
 *
 * Every table is tenant-scoped: it has the tenant columns and the
 * row-level security policy, and is reached through ScopedRepository.
 *
 * The database itself keeps a number from being given twice: one per
 * document, one document per number, and one per sequence of a counter.
 */
export const documentsTables = (schema: PgSchema) => {
  const documentSeries = schema.table(
    'document_series',
    {
      ...tenantColumns,
      /** "sales.invoice". */
      documentType: text('document_type').notNull(),
      /** Null for the business-wide series. Not a foreign key: branches are core/tenancy's. */
      branchId: uuid('branch_id'),
      /** "INV-{BR}-{YYYY}-{#####}". */
      format: text('format').notNull(),
      /** "never" or "yearly". */
      resets: text('resets').notNull(),
    },
    (table) => [
      unique('document_series_business_id_uq').on(table.businessId, table.id),
      uniqueIndex('document_series_business_type_uq')
        .on(table.businessId, table.documentType)
        .where(sql`${table.branchId} is null`),
      uniqueIndex('document_series_branch_type_uq')
        .on(table.businessId, table.branchId, table.documentType)
        .where(sql`${table.branchId} is not null`),
      check(
        'document_series_type',
        sql`${table.documentType} ~ '^[a-z][a-z_]*(\\.[a-z][a-z_]*)+$'`,
      ),
      check(
        'document_series_format',
        sql`char_length(${table.format}) between 1 and 40 and ${table.format} ~ '\\{#{3,10}\\}'`,
      ),
      check(
        'document_series_resets',
        sql`${table.resets} in ('never', 'yearly')`,
      ),
      ...tenantIsolation('document_series', table),
    ],
  );

  const documentCounters = schema.table(
    'document_counters',
    {
      ...tenantColumns,
      seriesId: uuid('series_id').notNull(),
      /** "" for a series that never restarts, else the year. */
      period: text('period').notNull(),
      /** The last sequence given. */
      lastSequence: integer('last_sequence').notNull(),
    },
    (table) => [
      uniqueIndex('document_counters_series_period_uq').on(
        table.businessId,
        table.seriesId,
        table.period,
      ),
      foreignKey({
        name: 'document_counters_series_fk',
        columns: [table.businessId, table.seriesId],
        foreignColumns: [documentSeries.businessId, documentSeries.id],
      }),
      check(
        'document_counters_period',
        sql`${table.period} = '' or ${table.period} ~ '^[0-9]{4}$'`,
      ),
      check('document_counters_last', sql`${table.lastSequence} >= 1`),
      ...tenantIsolation('document_counters', table),
    ],
  );

  const documentNumbers = schema.table(
    'document_numbers',
    {
      ...tenantColumns,
      documentType: text('document_type').notNull(),
      /** The product's document id. */
      documentId: text('document_id').notNull(),
      number: text('number').notNull(),
      seriesId: uuid('series_id').notNull(),
      period: text('period').notNull(),
      sequence: integer('sequence').notNull(),
      /** The document's date it was given for. */
      documentDate: date('document_date', { mode: 'string' }).notNull(),
      branchId: uuid('branch_id'),
      /** "ASSIGNED" or "CANCELLED": a number is never deleted. */
      status: text('status').notNull(),
      cancelReason: text('cancel_reason'),
    },
    (table) => [
      uniqueIndex('document_numbers_document_uq').on(
        table.businessId,
        table.documentType,
        table.documentId,
      ),
      uniqueIndex('document_numbers_number_uq').on(
        table.businessId,
        table.documentType,
        table.number,
      ),
      uniqueIndex('document_numbers_sequence_uq').on(
        table.businessId,
        table.seriesId,
        table.period,
        table.sequence,
      ),
      foreignKey({
        name: 'document_numbers_series_fk',
        columns: [table.businessId, table.seriesId],
        foreignColumns: [documentSeries.businessId, documentSeries.id],
      }),
      check(
        'document_numbers_document',
        sql`char_length(${table.documentId}) between 1 and 64`,
      ),
      check('document_numbers_sequence', sql`${table.sequence} >= 1`),
      check(
        'document_numbers_status',
        sql`(${table.status} = 'ASSIGNED' and ${table.cancelReason} is null) or (${table.status} = 'CANCELLED' and ${table.cancelReason} is not null and char_length(${table.cancelReason}) between 1 and 200)`,
      ),
      ...tenantIsolation('document_numbers', table),
    ],
  );

  const documentDevices = schema.table(
    'document_devices',
    {
      ...tenantColumns,
      /** What the device calls itself: its install id. */
      deviceKey: text('device_key').notNull(),
      /** D01, D02 …. */
      code: text('code').notNull(),
    },
    (table) => [
      unique('document_devices_business_id_uq').on(table.businessId, table.id),
      uniqueIndex('document_devices_key_uq').on(
        table.businessId,
        table.deviceKey,
      ),
      uniqueIndex('document_devices_code_uq').on(table.businessId, table.code),
      check('document_devices_code', sql`${table.code} ~ '^D[0-9]{2,}$'`),
      check(
        'document_devices_key',
        sql`char_length(${table.deviceKey}) between 1 and 100`,
      ),
      ...tenantIsolation('document_devices', table),
    ],
  );

  const documentDeviceCounters = schema.table(
    'document_device_counters',
    {
      ...tenantColumns,
      deviceId: uuid('device_id').notNull(),
      documentType: text('document_type').notNull(),
      /** The last sequence leased. */
      lastSequence: integer('last_sequence').notNull(),
    },
    (table) => [
      uniqueIndex('document_device_counters_device_type_uq').on(
        table.businessId,
        table.deviceId,
        table.documentType,
      ),
      foreignKey({
        name: 'document_device_counters_device_fk',
        columns: [table.businessId, table.deviceId],
        foreignColumns: [documentDevices.businessId, documentDevices.id],
      }),
      check('document_device_counters_last', sql`${table.lastSequence} >= 1`),
      ...tenantIsolation('document_device_counters', table),
    ],
  );

  const documentLeases = schema.table(
    'document_leases',
    {
      ...tenantColumns,
      /** The lease id the device made: asked again, the same block. */
      leaseKey: text('lease_key').notNull(),
      deviceId: uuid('device_id').notNull(),
      documentType: text('document_type').notNull(),
      fromSequence: integer('from_sequence').notNull(),
      toSequence: integer('to_sequence').notNull(),
    },
    (table) => [
      uniqueIndex('document_leases_key_uq').on(
        table.businessId,
        table.leaseKey,
      ),
      foreignKey({
        name: 'document_leases_device_fk',
        columns: [table.businessId, table.deviceId],
        foreignColumns: [documentDevices.businessId, documentDevices.id],
      }),
      check(
        'document_leases_block',
        sql`${table.fromSequence} >= 1 and ${table.toSequence} >= ${table.fromSequence}`,
      ),
      ...tenantIsolation('document_leases', table),
    ],
  );

  const documentStyles = schema.table(
    'document_styles',
    {
      ...tenantColumns,
      /** "#1F6FEB". */
      accentColour: text('accent_colour').notNull(),
      /** A stored image of core/files. Not a foreign key: files are core/files'. */
      logoFileId: text('logo_file_id'),
      /** The company stamp: a stored image of core/files, like the logo. */
      stampFileId: text('stamp_file_id'),
      footer: text('footer'),
      paymentInstructions: text('payment_instructions'),
      /** "80mm" or "58mm". */
      receiptPaper: text('receipt_paper').notNull(),
    },
    (table) => [
      uniqueIndex('document_styles_business_uq').on(table.businessId),
      check(
        'document_styles_colour',
        sql`${table.accentColour} ~ '^#[0-9A-F]{6}$'`,
      ),
      check(
        'document_styles_paper',
        sql`${table.receiptPaper} in ('80mm', '58mm')`,
      ),
      check(
        'document_styles_texts',
        sql`(${table.footer} is null or char_length(${table.footer}) between 1 and 500) and (${table.paymentInstructions} is null or char_length(${table.paymentInstructions}) between 1 and 500) and (${table.logoFileId} is null or char_length(${table.logoFileId}) between 1 and 64)`,
      ),
      check(
        'document_styles_stamp',
        sql`${table.stampFileId} is null or char_length(${table.stampFileId}) between 1 and 64`,
      ),
      ...tenantIsolation('document_styles', table),
    ],
  );

  const documentShares = schema.table(
    'document_shares',
    {
      ...tenantColumns,
      documentType: text('document_type').notNull(),
      documentId: text('document_id').notNull(),
      /** Who made it; null when a product made it on its own. */
      sharedBy: uuid('shared_by'),
      revokedAt: timestamp('revoked_at', { withTimezone: true }),
      revokedBy: uuid('revoked_by'),
      /** How many times it was opened. Who opened it is not recorded. */
      opens: integer('opens').notNull().default(0),
      lastOpenedAt: timestamp('last_opened_at', { withTimezone: true }),
    },
    (table) => [
      index('document_shares_document_idx').on(
        table.businessId,
        table.documentType,
        table.documentId,
      ),
      check('document_shares_opens', sql`${table.opens} >= 0`),
      check(
        'document_shares_document',
        sql`char_length(${table.documentId}) between 1 and 64`,
      ),
      check(
        'document_shares_revoked',
        sql`${table.revokedAt} is not null or ${table.revokedBy} is null`,
      ),
      ...tenantIsolation('document_shares', table),
    ],
  );

  const documentSends = schema.table(
    'document_sends',
    {
      ...tenantColumns,
      /** The caller's id for the sending: asked again, the same sending. */
      requestId: text('request_id').notNull(),
      documentType: text('document_type').notNull(),
      documentId: text('document_id').notNull(),
      /** The link made for it. Not a foreign key: a sending outlives nothing, and a link is never deleted. */
      linkId: uuid('link_id').notNull(),
      /** "own_whatsapp", "own_email", "whatsapp" or "email". */
      channel: text('channel').notNull(),
      /**
       * The address MASKED ("+237•••••001"), never the address: it is
       * shown to staff, and a full phone number or email address is not
       * needed to say what was sent where.
       */
      recipient: text('recipient'),
      /** "PREPARED", "PENDING", "ACCEPTED", "FAILED" or "UNKNOWN". */
      status: text('status').notNull(),
      errorCode: text('error_code'),
      providerMessageId: text('provider_message_id'),
      sentBy: uuid('sent_by'),
      settledAt: timestamp('settled_at', { withTimezone: true }),
    },
    (table) => [
      uniqueIndex('document_sends_request_uq').on(
        table.businessId,
        table.requestId,
      ),
      index('document_sends_document_idx').on(
        table.businessId,
        table.documentType,
        table.documentId,
      ),
      check(
        'document_sends_channel',
        sql`${table.channel} in ('own_whatsapp', 'own_email', 'whatsapp', 'email')`,
      ),
      check(
        'document_sends_status',
        sql`${table.status} in ('PREPARED', 'PENDING', 'ACCEPTED', 'FAILED', 'UNKNOWN')`,
      ),
      // Not yet answered means not yet settled, and the reverse.
      check(
        'document_sends_settled',
        sql`(${table.status} = 'PENDING') = (${table.settledAt} is null)`,
      ),
      check(
        'document_sends_request',
        sql`char_length(${table.requestId}) between 1 and 64 and char_length(${table.documentId}) between 1 and 64`,
      ),
      // A masked address has no run of digits long enough to be a phone
      // number, and never a full mailbox name.
      check(
        'document_sends_recipient',
        sql`${table.recipient} is null or (${table.recipient} like '%•%' and char_length(${table.recipient}) <= 320)`,
      ),
      ...tenantIsolation('document_sends', table),
    ],
  );

  /**
   * Where each link's token leads. NOT tenant-scoped, on purpose, like
   * core/identity's invite_tokens: it answers "which business does this
   * link belong to?", which is asked before anyone knows. It holds the least
   * that answers it: the token's hash, the business, the link's id. No
   * document, no customer. The link itself, read inside its business,
   * decides whether it opens.
   */
  const documentShareTokens = schema.table('document_share_tokens', {
    /** SHA-256 of the token, in hex. One token leads to one link. */
    tokenHash: text('token_hash').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    businessId: uuid('business_id').notNull(),
    linkId: uuid('link_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  });

  return {
    documentSeries,
    documentCounters,
    documentNumbers,
    documentDevices,
    documentDeviceCounters,
    documentLeases,
    documentStyles,
    documentShares,
    documentShareTokens,
    documentSends,
  };
};

/** The documents table outside row-level security, on purpose, and the only one. */
export const DOCUMENTS_GLOBAL_TABLES = ['document_share_tokens'] as const;

export type DocumentsTables = ReturnType<typeof documentsTables>;
