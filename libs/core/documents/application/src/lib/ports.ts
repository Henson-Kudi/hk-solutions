import type {
  DocumentContent,
  DocumentSend,
  DocumentStyle,
  IssuedNumber,
  LegalRule,
  PaperSize,
  PrintRule,
  Series,
  ShareLink,
  SharePointer,
} from '@hk/core/documents/domain';
import type { Locale } from '@hk/platform/universal';

/** One business of one account. */
export interface BusinessScope {
  tenantId: string;
  businessId: string;
}

/** Who is acting, as the gateway established it. */
export interface Actor {
  userId: string;
  isOwner: boolean;
  permissions: readonly string[];
}

/**
 * Runs work on documents as one unit, inside one business: a tenant
 * transaction on the server. Called inside an open unit of work for the
 * same business, it joins it.
 */
export interface DocumentsUnitOfWork {
  tenant<T>(scope: BusinessScope, action: () => Promise<T>): Promise<T>;
  /**
   * Runs work that belongs to no business yet: finding where a shared
   * link leads, before anyone knows which business it is.
   */
  system<T>(action: () => Promise<T>): Promise<T>;
}

/** A device of the business that numbers documents offline. */
export interface Device {
  id: string;
  /** What the device calls itself: its install id. */
  deviceKey: string;
  /** D01, D02 …: in its provisional numbers. */
  code: string;
}

/** A block of provisional numbers a device leased. */
export interface Lease {
  id: string;
  deviceId: string;
  documentType: string;
  /** The first and last sequence of the block, both included. */
  from: number;
  to: number;
}

/**
 * The numbering of the current business. Every implementation passes
 * numberingRepositoryConformance. Calls run inside DocumentsUnitOfWork.tenant.
 */
export interface NumberingRepository {
  listSeries(): Promise<Series[]>;
  findSeries(
    documentType: string,
    branchId: string | null,
  ): Promise<Series | null>;
  /** Rejects with DOCUMENTS_FIELD_INVALID when the type and branch already have one. */
  insertSeries(series: Series): Promise<void>;
  /** At its next version, or DOCUMENTS_CHANGED_MEANWHILE. */
  updateSeries(series: Series): Promise<Series>;
  /** Whether the series has given any number. */
  seriesUsed(seriesId: string): Promise<boolean>;
  /**
   * The next sequence of a series' counter for a period, starting at 1.
   * Taken inside the unit of work: two callers queue, and one that fails
   * gives its number back.
   */
  nextSequence(seriesId: string, period: string): Promise<number>;

  findNumber(
    documentType: string,
    documentId: string,
  ): Promise<IssuedNumber | null>;
  /** Rejects with DOCUMENTS_NUMBER_TAKEN when another document has the number. */
  insertNumber(issued: IssuedNumber): Promise<void>;
  updateNumber(issued: IssuedNumber): Promise<void>;

  findDevice(deviceKey: string): Promise<Device | null>;
  listDevices(): Promise<Device[]>;
  insertDevice(device: Device): Promise<void>;
  /**
   * Takes the next `size` sequences of a device for a document type, and
   * gives the first: the block runs from it to it + size - 1.
   */
  takeDeviceBlock(
    deviceId: string,
    documentType: string,
    size: number,
  ): Promise<number>;
  findLease(leaseId: string): Promise<Lease | null>;
  insertLease(lease: Lease): Promise<void>;
}

/**
 * What the country pack and the business say about numbering. On the
 * server: the pack's legal numbering and core/tenancy's branches. Called
 * inside DocumentsUnitOfWork.tenant.
 */
export interface NumberingProfiles {
  /** The document types the law numbers in one unbroken sequence. */
  legalRules(): Promise<readonly LegalRule[]>;
  /** The branch's code, or null when the business has no such branch. */
  branchCode(branchId: string): Promise<string | null>;
}

/**
 * How the current business's documents look. Every implementation passes
 * documentStyleConformance. Calls run inside DocumentsUnitOfWork.tenant.
 */
export interface DocumentStyleRepository {
  /** Null until the business sets its style. */
  getStyle(): Promise<DocumentStyle | null>;
  /**
   * Saves the style at its next version: version 0 is a first save. Rejects
   * with DOCUMENTS_CHANGED_MEANWHILE when the stored version is another.
   */
  saveStyle(style: DocumentStyle): Promise<DocumentStyle>;
}

/**
 * What the country pack and the business's files say about laying
 * documents out. On the server: the pack's documents rules with the
 * registration fields' labels, and core/files. Called inside
 * DocumentsUnitOfWork.tenant.
 */
export interface LayoutProfiles {
  printRules(): Promise<readonly PrintRule[]>;
  /** Whether the business has a stored image with this id. */
  imageExists(fileId: string): Promise<boolean>;
}

/**
 * The links of the current business. Every implementation passes
 * shareRepositoryConformance. Calls run inside DocumentsUnitOfWork.tenant.
 */
export interface ShareRepository {
  insertLink(link: ShareLink): Promise<void>;
  findLink(linkId: string): Promise<ShareLink | null>;
  /** A document's links, oldest first. */
  listLinks(documentType: string, documentId: string): Promise<ShareLink[]>;
  /** How many of a document's links are not revoked. */
  countActive(documentType: string, documentId: string): Promise<number>;
  revoke(linkId: string, at: string, by: string | null): Promise<void>;
  /** Counts one more opening, at this time. */
  recordOpen(linkId: string, at: string): Promise<void>;
}

/**
 * Where each link's token leads, across every business: the least that
 * answers it, and nothing to read a document with. Outside row-level
 * security on purpose, like core/identity's invite tokens.
 */
export interface SharePointers {
  /** Inside the tenant unit of work of the pointer's own business, and only for it. */
  put(pointer: SharePointer): Promise<void>;
  /** Inside DocumentsUnitOfWork.system. */
  find(tokenHash: string): Promise<SharePointer | null>;
}

/** Makes link tokens and their stored form. On the server, Node's crypto. */
export interface ShareTokens {
  /** A new token: `hkd_` and 256 random bits in URL-safe base64. */
  generate(): string;
  /** The stored form: SHA-256, in hex. */
  hash(token: string): string;
}

/** A document as its product shows it now. */
export interface SourcedDocument {
  content: DocumentContent;
  /** The language to show it in: the customer's, else the business's. */
  locale: Locale;
  /** The business's logo as an image data URL, or null. */
  logoSrc: string | null;
  /** The business's company stamp, the same way; left out for none. */
  stampSrc?: string | null;
}

/**
 * The products' documents, asked by type and id. On the server, each
 * product answers for its own types through its internal API. Called
 * inside DocumentsUnitOfWork.tenant.
 */
export interface DocumentSource {
  /** Null when there is no such document. */
  contentOf(
    documentType: string,
    documentId: string,
  ): Promise<SourcedDocument | null>;
}

/**
 * The sendings of the current business. Every implementation passes
 * sendRepositoryConformance. Calls run inside DocumentsUnitOfWork.tenant.
 */
export interface SendRepository {
  /** Rejects with DOCUMENTS_FIELD_INVALID when the request id was used. */
  insertSend(send: DocumentSend): Promise<void>;
  findSendByRequest(requestId: string): Promise<DocumentSend | null>;
  /** Saves how a sending ended: its status, error, provider id and time. */
  settleSend(send: DocumentSend): Promise<void>;
  /** A document's sendings, oldest first. */
  listSends(documentType: string, documentId: string): Promise<DocumentSend[]>;
}

/**
 * Turns a document's HTML page into a PDF. On the server, Gotenberg in its
 * own container. Rejects with DOCUMENTS_PDF_UNAVAILABLE (retry later) or
 * DOCUMENTS_PDF_FAILED (retrying will not help). Making a PDF changes
 * nothing, so a retry after a timeout is safe.
 */
export interface PdfRenderer {
  /**
   * `paper` is the page's paper: A4 takes the page's own size; a receipt
   * is one page of the roll's width, as long as the receipt.
   */
  htmlToPdf(html: string, paper: PaperSize): Promise<Uint8Array>;
}

export interface DocumentsClock {
  /** The time now, ISO 8601. */
  now(): string;
}

/** The business the documents belong to. On the server this is core/tenancy. */
export interface BusinessGate {
  enter(actor: Actor): Promise<void>;
}

/** A change to numbering, for the business's audit trail. */
export interface DocumentsAuditEvent {
  /** Null when another service asked, not a person. */
  actorUserId: string | null;
  action: 'create' | 'update';
  entityType: string;
  entityId: string;
  details: Record<string, string | number | boolean | null | string[]>;
}

export interface DocumentsAudit {
  record(scope: BusinessScope, event: DocumentsAuditEvent): Promise<void>;
}
