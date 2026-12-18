import type {
  Device,
  DocumentStyleRepository,
  DocumentsUnitOfWork,
  SendRepository,
  SharePointers,
  ShareRepository,
  ShareTokens,
  Lease,
  NumberingRepository,
} from '@hk/core/documents/application';
import {
  DOCUMENT_ERRORS,
  type DocumentSend,
  type DocumentStyle,
  type IssuedNumber,
  type ShareLink,
  type SharePointer,
  type Reset,
  type Series,
} from '@hk/core/documents/domain';
import {
  ScopedRepository,
  requireSystemTransaction,
  requireTenantContext,
  requireTenantTransaction,
  runWithTenantContext,
  withSystemTransaction,
  withTenantTransaction,
  type Database,
  type Row,
  type TenantTable,
} from '@hk/platform/db';
import { DomainError, isDomainError } from '@hk/platform/universal';
import { and, asc, count, eq, isNull, sql, type SQL } from 'drizzle-orm';
import { createHash, randomBytes } from 'node:crypto';
import type { DocumentsTables } from './schema';

/**
 * Document numbering on PostgreSQL (ADR 0040).
 *
 * Everything goes through ScopedRepository, inside a tenant transaction:
 * every query is filtered by the business in the tenant context, and
 * row-level security refuses anything else.
 *
 * A counter is one row, raised by `insert … on conflict do update`: the
 * row stays locked until the transaction ends, so two documents of a
 * series queue for their numbers, and a transaction that fails takes its
 * number back with it. That is what keeps a legal sequence unbroken.
 */

const conflict = (code: string, message: string): DomainError =>
  new DomainError(code, message, { kind: 'conflict' });

const seriesExists = (): DomainError =>
  new DomainError(DOCUMENT_ERRORS.FIELD_INVALID, 'The series exists.', {
    kind: 'conflict',
    details: { field: 'series', reason: 'exists' },
  });

const numberTaken = (): DomainError =>
  conflict(DOCUMENT_ERRORS.NUMBER_TAKEN, 'Another document has this number.');

const REFUSALS: Readonly<Record<string, () => DomainError>> = {
  document_series_pkey: seriesExists,
  document_series_business_id_uq: seriesExists,
  document_series_business_type_uq: seriesExists,
  document_series_branch_type_uq: seriesExists,
  document_numbers_document_uq: numberTaken,
  document_numbers_number_uq: numberTaken,
  document_numbers_sequence_uq: numberTaken,
  document_sends_pkey: () =>
    conflict(DOCUMENT_ERRORS.FIELD_INVALID, 'The sending exists.'),
  document_sends_request_uq: () =>
    conflict(DOCUMENT_ERRORS.FIELD_INVALID, 'The sending exists.'),
  document_shares_pkey: () =>
    conflict(DOCUMENT_ERRORS.FIELD_INVALID, 'The link exists.'),
  document_share_tokens_pkey: () =>
    conflict(DOCUMENT_ERRORS.FIELD_INVALID, 'The token exists.'),
  document_devices_pkey: () =>
    conflict(DOCUMENT_ERRORS.FIELD_INVALID, 'The device exists.'),
  document_devices_key_uq: () =>
    conflict(DOCUMENT_ERRORS.FIELD_INVALID, 'The device exists.'),
  document_devices_code_uq: () =>
    conflict(DOCUMENT_ERRORS.FIELD_INVALID, 'The device exists.'),
  // Two first saves at once: the second saw no style, and one exists now.
  document_styles_business_uq: () =>
    conflict(
      DOCUMENT_ERRORS.CHANGED_MEANWHILE,
      'Someone else changed it first.',
    ),
};

const refusedBy = (error: unknown): string | null => {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    const { code, constraint, cause } = current as {
      code?: unknown;
      constraint?: unknown;
      cause?: unknown;
    };
    if (code === '23505' && typeof constraint === 'string') return constraint;
    current = cause;
  }
  return null;
};

const writing = async <T>(action: () => Promise<T>): Promise<T> => {
  try {
    return await action();
  } catch (error) {
    if (
      isDomainError(error) &&
      (error.code === 'ROW_STALE_VERSION' || error.code === 'ROW_NOT_FOUND')
    ) {
      throw conflict(
        DOCUMENT_ERRORS.CHANGED_MEANWHILE,
        'Someone else changed it first.',
      );
    }
    const refusal = REFUSALS[refusedBy(error) ?? ''];
    if (refusal) throw refusal();
    throw error;
  }
};

class Rows<Table extends TenantTable> extends ScopedRepository<Table> {
  constructor(table: Table) {
    super(table);
  }
  get tx() {
    return this.transaction;
  }
  get it(): Table {
    return this.table;
  }
  where(condition?: SQL): SQL {
    return this.scope(condition);
  }
  all(condition?: SQL): Promise<Row<Table>[]> {
    return this.find(condition);
  }
  change(
    id: string,
    version: number,
    patch: Parameters<ScopedRepository<Table>['update']>[2],
  ) {
    return this.update(id, version, patch);
  }
  stamp() {
    const context = requireTenantContext();
    return {
      tenantId: context.tenantId,
      businessId: context.businessId,
      createdBy: context.userId ?? null,
    };
  }
}

type SeriesRow = Row<DocumentsTables['documentSeries']>;
type NumberRow = Row<DocumentsTables['documentNumbers']>;

const seriesOf = (row: SeriesRow): Series => ({
  id: row.id,
  documentType: row.documentType,
  branchId: row.branchId,
  format: row.format,
  resets: row.resets as Reset,
  version: row.version,
});

const issuedOf = (row: NumberRow): IssuedNumber => ({
  documentType: row.documentType,
  documentId: row.documentId,
  number: row.number,
  seriesId: row.seriesId,
  period: row.period,
  sequence: row.sequence,
  date: row.documentDate,
  branchId: row.branchId,
  status: row.status as IssuedNumber['status'],
  cancelReason: row.cancelReason,
});

export class PgNumberingRepository implements NumberingRepository {
  private readonly series: Rows<DocumentsTables['documentSeries']>;
  private readonly counters: Rows<DocumentsTables['documentCounters']>;
  private readonly numbers: Rows<DocumentsTables['documentNumbers']>;
  private readonly devices: Rows<DocumentsTables['documentDevices']>;
  private readonly deviceCounters: Rows<
    DocumentsTables['documentDeviceCounters']
  >;
  private readonly leases: Rows<DocumentsTables['documentLeases']>;

  /** `newId` makes row ids: a UUID v7 generator in production. */
  constructor(
    tables: DocumentsTables,
    private readonly newId: () => string,
  ) {
    this.series = new Rows(tables.documentSeries);
    this.counters = new Rows(tables.documentCounters);
    this.numbers = new Rows(tables.documentNumbers);
    this.devices = new Rows(tables.documentDevices);
    this.deviceCounters = new Rows(tables.documentDeviceCounters);
    this.leases = new Rows(tables.documentLeases);
  }

  async listSeries(): Promise<Series[]> {
    const table = this.series.it;
    const rows = await this.series.tx
      .select()
      .from(table)
      .where(this.series.where())
      .orderBy(
        sql`${table.documentType} collate "C"`,
        sql`${table.branchId} nulls first`,
      );
    return (rows as SeriesRow[]).map(seriesOf);
  }

  async findSeries(
    documentType: string,
    branchId: string | null,
  ): Promise<Series | null> {
    const table = this.series.it;
    const [row] = await this.series.all(
      and(
        eq(table.documentType, documentType),
        branchId === null
          ? isNull(table.branchId)
          : eq(table.branchId, branchId),
      ),
    );
    return row ? seriesOf(row) : null;
  }

  insertSeries(series: Series): Promise<void> {
    return writing(async () => {
      await this.series.tx.insert(this.series.it).values({
        ...this.series.stamp(),
        id: series.id,
        documentType: series.documentType,
        branchId: series.branchId,
        format: series.format,
        resets: series.resets,
      });
    });
  }

  updateSeries(series: Series): Promise<Series> {
    return writing(async () => {
      const row = await this.series.change(series.id, series.version, {
        format: series.format,
        resets: series.resets,
      });
      return seriesOf(row as SeriesRow);
    });
  }

  async seriesUsed(seriesId: string): Promise<boolean> {
    const table = this.numbers.it;
    const rows = await this.numbers.tx
      .select({ id: table.id })
      .from(table)
      .where(this.numbers.where(eq(table.seriesId, seriesId)))
      .limit(1);
    return rows.length > 0;
  }

  async nextSequence(seriesId: string, period: string): Promise<number> {
    const table = this.counters.it;
    const [row] = await this.counters.tx
      .insert(table)
      .values({
        ...this.counters.stamp(),
        id: this.newId(),
        seriesId,
        period,
        lastSequence: 1,
      })
      .onConflictDoUpdate({
        target: [table.businessId, table.seriesId, table.period],
        set: {
          lastSequence: sql`${table.lastSequence} + 1`,
          updatedAt: sql`now()`,
        },
      })
      .returning({ lastSequence: table.lastSequence });
    return row?.lastSequence ?? 1;
  }

  async findNumber(
    documentType: string,
    documentId: string,
  ): Promise<IssuedNumber | null> {
    const table = this.numbers.it;
    const [row] = await this.numbers.all(
      and(
        eq(table.documentType, documentType),
        eq(table.documentId, documentId),
      ),
    );
    return row ? issuedOf(row) : null;
  }

  insertNumber(issued: IssuedNumber): Promise<void> {
    return writing(async () => {
      await this.numbers.tx.insert(this.numbers.it).values({
        ...this.numbers.stamp(),
        id: this.newId(),
        documentType: issued.documentType,
        documentId: issued.documentId,
        number: issued.number,
        seriesId: issued.seriesId,
        period: issued.period,
        sequence: issued.sequence,
        documentDate: issued.date,
        branchId: issued.branchId,
        status: issued.status,
        cancelReason: issued.cancelReason,
      });
    });
  }

  async updateNumber(issued: IssuedNumber): Promise<void> {
    const table = this.numbers.it;
    // Only whether it was used changes: the number itself never does.
    await this.numbers.tx
      .update(table)
      .set({
        status: issued.status,
        cancelReason: issued.cancelReason,
        updatedAt: sql`now()`,
        version: sql`${table.version} + 1`,
      })
      .where(
        this.numbers.where(
          and(
            eq(table.documentType, issued.documentType),
            eq(table.documentId, issued.documentId),
          ),
        ),
      );
  }

  async findDevice(deviceKey: string): Promise<Device | null> {
    const [row] = await this.devices.all(
      eq(this.devices.it.deviceKey, deviceKey),
    );
    return row
      ? { id: row.id, deviceKey: row.deviceKey, code: row.code }
      : null;
  }

  async listDevices(): Promise<Device[]> {
    return (await this.devices.all()).map((row) => ({
      id: row.id,
      deviceKey: row.deviceKey,
      code: row.code,
    }));
  }

  insertDevice(device: Device): Promise<void> {
    return writing(async () => {
      await this.devices.tx.insert(this.devices.it).values({
        ...this.devices.stamp(),
        id: device.id,
        deviceKey: device.deviceKey,
        code: device.code,
      });
    });
  }

  async takeDeviceBlock(
    deviceId: string,
    documentType: string,
    size: number,
  ): Promise<number> {
    const table = this.deviceCounters.it;
    const [row] = await this.deviceCounters.tx
      .insert(table)
      .values({
        ...this.deviceCounters.stamp(),
        id: this.newId(),
        deviceId,
        documentType,
        lastSequence: size,
      })
      .onConflictDoUpdate({
        target: [table.businessId, table.deviceId, table.documentType],
        set: {
          lastSequence: sql`${table.lastSequence} + ${size}`,
          updatedAt: sql`now()`,
        },
      })
      .returning({ lastSequence: table.lastSequence });
    return (row?.lastSequence ?? size) - size + 1;
  }

  async findLease(leaseId: string): Promise<Lease | null> {
    const [row] = await this.leases.all(eq(this.leases.it.leaseKey, leaseId));
    return row
      ? {
          id: row.leaseKey,
          deviceId: row.deviceId,
          documentType: row.documentType,
          from: row.fromSequence,
          to: row.toSequence,
        }
      : null;
  }

  async insertLease(lease: Lease): Promise<void> {
    await this.leases.tx.insert(this.leases.it).values({
      ...this.leases.stamp(),
      id: this.newId(),
      leaseKey: lease.id,
      deviceId: lease.deviceId,
      documentType: lease.documentType,
      fromSequence: lease.from,
      toSequence: lease.to,
    });
  }
}

type StyleRow = Row<DocumentsTables['documentStyles']>;

const styleOf = (row: StyleRow): DocumentStyle => ({
  accentColour: row.accentColour,
  logoFileId: row.logoFileId,
  stampFileId: row.stampFileId,
  footer: row.footer,
  paymentInstructions: row.paymentInstructions,
  receiptPaper: row.receiptPaper as DocumentStyle['receiptPaper'],
  version: row.version,
});

/** How a business's documents look, on PostgreSQL: one row per business. */
export class PgDocumentStyleRepository implements DocumentStyleRepository {
  private readonly styles: Rows<DocumentsTables['documentStyles']>;

  /** `newId` makes row ids: a UUID v7 generator in production. */
  constructor(
    tables: DocumentsTables,
    private readonly newId: () => string,
  ) {
    this.styles = new Rows(tables.documentStyles);
  }

  async getStyle(): Promise<DocumentStyle | null> {
    const [row] = await this.styles.all();
    return row ? styleOf(row) : null;
  }

  saveStyle(style: DocumentStyle): Promise<DocumentStyle> {
    return writing(async () => {
      const table = this.styles.it;
      const columns = {
        accentColour: style.accentColour,
        logoFileId: style.logoFileId,
        stampFileId: style.stampFileId,
        footer: style.footer,
        paymentInstructions: style.paymentInstructions,
        receiptPaper: style.receiptPaper,
      };
      if (style.version === 0) {
        const [row] = await this.styles.tx
          .insert(table)
          .values({ ...this.styles.stamp(), id: this.newId(), ...columns })
          .returning();
        return styleOf(row as StyleRow);
      }
      const [row] = await this.styles.tx
        .update(table)
        .set({
          ...columns,
          updatedAt: sql`now()`,
          version: sql`${table.version} + 1`,
        })
        .where(this.styles.where(eq(table.version, style.version)))
        .returning();
      if (!row) {
        throw conflict(
          DOCUMENT_ERRORS.CHANGED_MEANWHILE,
          'Someone else changed it first.',
        );
      }
      return styleOf(row as StyleRow);
    });
  }
}

type ShareRow = Row<DocumentsTables['documentShares']>;

const iso = (value: Date | string | null): string | null =>
  value === null ? null : new Date(value).toISOString();

const linkOf = (row: ShareRow): ShareLink => ({
  id: row.id,
  documentType: row.documentType,
  documentId: row.documentId,
  createdBy: row.sharedBy,
  createdAt: iso(row.createdAt) ?? '',
  revokedAt: iso(row.revokedAt),
  revokedBy: row.revokedBy,
  opens: row.opens,
  lastOpenedAt: iso(row.lastOpenedAt),
});

/** A business's links, on PostgreSQL. */
export class PgShareRepository implements ShareRepository {
  private readonly shares: Rows<DocumentsTables['documentShares']>;

  constructor(tables: DocumentsTables) {
    this.shares = new Rows(tables.documentShares);
  }

  insertLink(link: ShareLink): Promise<void> {
    return writing(async () => {
      await this.shares.tx.insert(this.shares.it).values({
        ...this.shares.stamp(),
        id: link.id,
        documentType: link.documentType,
        documentId: link.documentId,
        sharedBy: link.createdBy,
        createdAt: new Date(link.createdAt),
        revokedAt: link.revokedAt === null ? null : new Date(link.revokedAt),
        revokedBy: link.revokedBy,
        opens: link.opens,
        lastOpenedAt:
          link.lastOpenedAt === null ? null : new Date(link.lastOpenedAt),
      });
    });
  }

  async findLink(linkId: string): Promise<ShareLink | null> {
    const [row] = await this.shares.all(eq(this.shares.it.id, linkId));
    return row ? linkOf(row) : null;
  }

  async listLinks(
    documentType: string,
    documentId: string,
  ): Promise<ShareLink[]> {
    const table = this.shares.it;
    const rows = await this.shares.tx
      .select()
      .from(table)
      .where(
        this.shares.where(
          and(
            eq(table.documentType, documentType),
            eq(table.documentId, documentId),
          ),
        ),
      )
      .orderBy(asc(table.createdAt), asc(table.id));
    return (rows as ShareRow[]).map(linkOf);
  }

  async countActive(documentType: string, documentId: string): Promise<number> {
    const table = this.shares.it;
    const [row] = await this.shares.tx
      .select({ active: count() })
      .from(table)
      .where(
        this.shares.where(
          and(
            eq(table.documentType, documentType),
            eq(table.documentId, documentId),
            isNull(table.revokedAt),
          ),
        ),
      );
    return Number(row?.active ?? 0);
  }

  async revoke(linkId: string, at: string, by: string | null): Promise<void> {
    const table = this.shares.it;
    await this.shares.tx
      .update(table)
      .set({
        revokedAt: new Date(at),
        revokedBy: by,
        updatedAt: sql`now()`,
        version: sql`${table.version} + 1`,
      })
      .where(
        this.shares.where(and(eq(table.id, linkId), isNull(table.revokedAt))),
      );
  }

  async recordOpen(linkId: string, at: string): Promise<void> {
    const table = this.shares.it;
    await this.shares.tx
      .update(table)
      .set({ opens: sql`${table.opens} + 1`, lastOpenedAt: new Date(at) })
      .where(this.shares.where(eq(table.id, linkId)));
  }
}

type SendRow = Row<DocumentsTables['documentSends']>;

const sendOf = (row: SendRow): DocumentSend => ({
  id: row.id,
  requestId: row.requestId,
  documentType: row.documentType,
  documentId: row.documentId,
  linkId: row.linkId,
  channel: row.channel as DocumentSend['channel'],
  to: row.recipient,
  status: row.status as DocumentSend['status'],
  errorCode: row.errorCode,
  providerMessageId: row.providerMessageId,
  createdBy: row.sentBy,
  createdAt: iso(row.createdAt) ?? '',
  settledAt: iso(row.settledAt),
});

/** A business's sendings, on PostgreSQL. */
export class PgSendRepository implements SendRepository {
  private readonly sends: Rows<DocumentsTables['documentSends']>;

  constructor(tables: DocumentsTables) {
    this.sends = new Rows(tables.documentSends);
  }

  insertSend(send: DocumentSend): Promise<void> {
    return writing(async () => {
      await this.sends.tx.insert(this.sends.it).values({
        ...this.sends.stamp(),
        id: send.id,
        requestId: send.requestId,
        documentType: send.documentType,
        documentId: send.documentId,
        linkId: send.linkId,
        channel: send.channel,
        recipient: send.to,
        status: send.status,
        errorCode: send.errorCode,
        providerMessageId: send.providerMessageId,
        sentBy: send.createdBy,
        createdAt: new Date(send.createdAt),
        settledAt: send.settledAt === null ? null : new Date(send.settledAt),
      });
    });
  }

  async findSendByRequest(requestId: string): Promise<DocumentSend | null> {
    const [row] = await this.sends.all(eq(this.sends.it.requestId, requestId));
    return row ? sendOf(row) : null;
  }

  async settleSend(send: DocumentSend): Promise<void> {
    const table = this.sends.it;
    // Only how it ended: a sending's document and address never change.
    await this.sends.tx
      .update(table)
      .set({
        status: send.status,
        errorCode: send.errorCode,
        providerMessageId: send.providerMessageId,
        settledAt: send.settledAt === null ? null : new Date(send.settledAt),
        updatedAt: sql`now()`,
        version: sql`${table.version} + 1`,
      })
      .where(this.sends.where(eq(table.id, send.id)));
  }

  async listSends(
    documentType: string,
    documentId: string,
  ): Promise<DocumentSend[]> {
    const table = this.sends.it;
    const rows = await this.sends.tx
      .select()
      .from(table)
      .where(
        this.sends.where(
          and(
            eq(table.documentType, documentType),
            eq(table.documentId, documentId),
          ),
        ),
      )
      .orderBy(asc(table.createdAt), asc(table.id));
    return (rows as SendRow[]).map(sendOf);
  }
}

/** Where links' tokens lead, on PostgreSQL: the one global documents table. */
export class PgSharePointers implements SharePointers {
  constructor(private readonly tables: DocumentsTables) {}

  async put(pointer: SharePointer): Promise<void> {
    const { documentShareTokens } = this.tables;
    // Written in the tenant transaction that stores the link, and only for
    // that business: a pointer can never lead into another one.
    const transaction = requireTenantTransaction();
    const context = requireTenantContext();
    if (
      pointer.tenantId !== context.tenantId ||
      pointer.businessId !== context.businessId
    ) {
      throw new DomainError(
        'DIRECTORY_SCOPE_MISMATCH',
        'A link pointer can only be written for the business this work is running for.',
        { kind: 'invariant' },
      );
    }
    await writing(() =>
      transaction.insert(documentShareTokens).values({
        tokenHash: pointer.tokenHash,
        tenantId: pointer.tenantId,
        businessId: pointer.businessId,
        linkId: pointer.linkId,
      }),
    );
  }

  async find(tokenHash: string): Promise<SharePointer | null> {
    const { documentShareTokens } = this.tables;
    const [row] = await requireSystemTransaction()
      .select()
      .from(documentShareTokens)
      .where(eq(documentShareTokens.tokenHash, tokenHash))
      .limit(1);
    return row
      ? {
          tokenHash: row.tokenHash,
          tenantId: row.tenantId,
          businessId: row.businessId,
          linkId: row.linkId,
        }
      : null;
  }
}

/**
 * Link tokens for production: 256 random bits from the operating system,
 * in URL-safe base64 after `hkd_`, stored as SHA-256. A plain hash is
 * enough: there are 2^256 tokens, so it cannot be reversed by trying them.
 */
export const createNodeShareTokens = (): ShareTokens => ({
  generate: () => `hkd_${randomBytes(32).toString('base64url')}`,
  hash: (token) => createHash('sha256').update(token, 'utf8').digest('hex'),
});

/**
 * The documents unit of work on PostgreSQL. `tenant` sets the tenant
 * context and opens a tenant transaction (or joins the one open for the
 * same business); `system` opens a transaction with no tenant.
 */
export const createPgDocumentsUnitOfWork = (
  database: Database,
): DocumentsUnitOfWork => ({
  tenant: (scope, action) =>
    runWithTenantContext(
      { tenantId: scope.tenantId, businessId: scope.businessId },
      () => withTenantTransaction(database, action),
    ),
  system: (action) => withSystemTransaction(database, action),
});
