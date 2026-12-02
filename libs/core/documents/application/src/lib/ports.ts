import type {
  DocumentStyle,
  IssuedNumber,
  LegalRule,
  PrintRule,
  Series,
} from '@hk/core/documents/domain';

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
