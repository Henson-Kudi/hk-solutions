import {
  DOCUMENT_ERRORS,
  defaultSeriesOf,
  deviceCodeOf,
  judgeReset,
  nextDeviceNumber,
  parseCancelReason,
  parseDeviceKey,
  parseDocumentDate,
  parseDocumentType,
  parseFormat,
  parseLeaseSize,
  periodOf,
  provisionalNumber,
  renderNumber,
  RESETS,
  type IssuedNumber,
  type LegalRule,
  type Reset,
  type Series,
} from '@hk/core/documents/domain';
import {
  DomainError,
  type DomainErrorKind,
  type Result,
} from '@hk/platform/universal';
import type {
  Actor,
  BusinessGate,
  BusinessScope,
  DocumentsAudit,
  DocumentsUnitOfWork,
  NumberingProfiles,
  NumberingRepository,
} from './ports';

/**
 * Document numbering (ADR 0040).
 *
 * People set series; products ask for numbers. A product's document is
 * numbered by `assignNumber` with the document's id, so asked again it
 * gets the same number; one it never used is cancelled with a reason, and
 * kept. Devices lease blocks of provisional numbers to number offline.
 */
export const NUMBERING_USE_CASES = {
  listSeries: { name: 'core.documents.list_series', offline: true },
  setSeries: { name: 'core.documents.set_series', offline: false },
  // Asked by products, through the internal API, never by a person.
  assignNumber: { name: 'core.documents.assign_number', offline: false },
  cancelNumber: { name: 'core.documents.cancel_number', offline: false },
  leaseNumbers: { name: 'core.documents.lease_numbers', offline: false },
} as const;

/** The permissions of documents (@hk/contracts/permissions). The owner needs none. */
export const DOCUMENT_PERMISSIONS = {
  view: 'documents:view',
  configure: 'documents:configure',
} as const;

type DocumentPermission =
  (typeof DOCUMENT_PERMISSIONS)[keyof typeof DOCUMENT_PERMISSIONS];

export interface NumberingOptions {
  numbering: NumberingRepository;
  profiles: NumberingProfiles;
  gate: BusinessGate;
  unitOfWork: DocumentsUnitOfWork;
  /** Makes ids for series, devices and leases: a UUID v7 generator in production. */
  newId: () => string;
  audit?: DocumentsAudit;
}

interface InBusiness {
  scope: BusinessScope;
  actor: Actor;
}

/** A call from another service: the business, no person. */
interface InScope {
  scope: BusinessScope;
}

export interface AssignedNumber {
  number: string;
  /** True when the document had its number already. */
  replayed: boolean;
}

export interface LeasedNumbers {
  leaseId: string;
  deviceCode: string;
  documentType: string;
  from: number;
  to: number;
  /** The first and last provisional numbers of the block: POS-D07-000001. */
  first: string;
  last: string;
}

export interface NumberingService {
  /** The series the business set, by document type then branch. */
  listSeries(input: InBusiness): Promise<Series[]>;
  /**
   * Sets the series of a document type, business-wide or for a branch: its
   * format applies from the next number. `version` is the one the person
   * saw, for a series already set.
   */
  setSeries(
    input: InBusiness & {
      documentType: string;
      branchId: string | null;
      format: unknown;
      resets: unknown;
      version?: number;
    },
  ): Promise<Series>;
  /**
   * Numbers a document: from the branch's series if it has one, else the
   * business's, else the default. The same document asked again gets the
   * same number.
   */
  assignNumber(
    input: InScope & {
      documentType: string;
      documentId: string;
      date: string;
      branchId: string | null;
    },
  ): Promise<AssignedNumber>;
  /** A number given but never used: kept, cancelled, with why. */
  cancelNumber(
    input: InScope & {
      documentType: string;
      documentId: string;
      reason: unknown;
    },
  ): Promise<IssuedNumber>;
  /**
   * A block of provisional numbers for a device, by `leaseId` made on the
   * device: asked again, the same block. The device gets its code the
   * first time.
   */
  leaseNumbers(
    input: InScope & {
      leaseId: string;
      deviceKey: string;
      documentType: string;
      size: unknown;
    },
  ): Promise<LeasedNumbers>;
}

const failure = (
  code: string,
  message: string,
  kind: DomainErrorKind,
  details?: Record<string, string | number | boolean | null>,
): DomainError => new DomainError(code, message, { kind, details });

const valueOf = <T>(result: Result<T>): T => {
  if (!result.ok) throw result.error;
  return result.value;
};

const idOf = (field: string, value: unknown): string => {
  if (typeof value !== 'string' || value === '' || value.length > 64) {
    throw failure(
      DOCUMENT_ERRORS.FIELD_INVALID,
      'A field is not valid.',
      'validation',
      {
        field,
        reason: 'required',
      },
    );
  }
  return value;
};

export const createNumbering = (
  options: NumberingOptions,
): NumberingService => {
  const { numbering, profiles, gate, unitOfWork, newId, audit } = options;

  const may = (actor: Actor, needed: DocumentPermission): boolean =>
    actor.isOwner || actor.permissions.includes(needed);

  const within = <T>(
    input: InBusiness,
    needed: DocumentPermission,
    action: () => Promise<T>,
  ): Promise<T> =>
    unitOfWork.tenant(input.scope, async () => {
      await gate.enter(input.actor);
      if (!may(input.actor, needed)) {
        throw failure(
          DOCUMENT_ERRORS.ACCESS_DENIED,
          'You do not have access to do this.',
          'forbidden',
        );
      }
      return action();
    });

  const legalOf = async (documentType: string): Promise<LegalRule | null> =>
    (await profiles.legalRules()).find(
      (rule) => rule.documentType === documentType,
    ) ?? null;

  const parseReset = (value: unknown): Reset => {
    if (!RESETS.includes(value as Reset)) {
      throw failure(
        DOCUMENT_ERRORS.FIELD_INVALID,
        'A field is not valid.',
        'validation',
        {
          field: 'resets',
          reason: 'invalid',
        },
      );
    }
    return value as Reset;
  };

  const branchCodeOf = async (branchId: string): Promise<string> => {
    const code = await profiles.branchCode(branchId);
    if (code === null) {
      throw failure(
        DOCUMENT_ERRORS.FIELD_INVALID,
        'A field is not valid.',
        'validation',
        {
          field: 'branchId',
          reason: 'not_found',
        },
      );
    }
    return code;
  };

  /** The series a document is numbered from, made from the default the first time. */
  const seriesFor = async (
    documentType: string,
    branchId: string | null,
  ): Promise<Series> => {
    if (branchId !== null) {
      const own = await numbering.findSeries(documentType, branchId);
      if (own) return own;
    }
    const business = await numbering.findSeries(documentType, null);
    if (business) return business;
    const made: Series = {
      id: newId(),
      documentType,
      branchId: null,
      ...defaultSeriesOf(documentType, await legalOf(documentType)),
      version: 1,
    };
    await numbering.insertSeries(made);
    return made;
  };

  return {
    listSeries: (input) =>
      within(input, DOCUMENT_PERMISSIONS.view, () => numbering.listSeries()),

    setSeries: (input) =>
      within(input, DOCUMENT_PERMISSIONS.configure, async () => {
        const documentType = valueOf(parseDocumentType(input.documentType));
        const branchId =
          input.branchId === null ? null : idOf('branchId', input.branchId);
        if (branchId !== null) await branchCodeOf(branchId);
        const resets = parseReset(input.resets);
        valueOf(judgeReset(resets, await legalOf(documentType)));
        const format = valueOf(
          parseFormat(input.format, {
            resets,
            branchSeries: branchId !== null,
          }),
        );
        const current = await numbering.findSeries(documentType, branchId);
        if (!current) {
          const series: Series = {
            id: newId(),
            documentType,
            branchId,
            format,
            resets,
            version: 1,
          };
          await numbering.insertSeries(series);
          await audit?.record(input.scope, {
            actorUserId: input.actor.userId,
            action: 'create',
            entityType: 'core.document_series',
            entityId: series.id,
            details: { documentType, branchId, format, resets },
          });
          return series;
        }
        if (current.version !== input.version) {
          throw failure(
            DOCUMENT_ERRORS.CHANGED_MEANWHILE,
            'Someone else changed it first. Read it again and retry.',
            'conflict',
          );
        }
        if (current.format === format && current.resets === resets)
          return current;
        // A series that restarted, or not, keeps doing so: otherwise a
        // counter would start again and give numbers already given.
        if (
          current.resets !== resets &&
          (await numbering.seriesUsed(current.id))
        ) {
          throw failure(
            DOCUMENT_ERRORS.SERIES_IN_USE,
            'The series has numbered documents: whether it restarts each year stays.',
            'conflict',
          );
        }
        const saved = await numbering.updateSeries({
          ...current,
          format,
          resets,
        });
        await audit?.record(input.scope, {
          actorUserId: input.actor.userId,
          action: 'update',
          entityType: 'core.document_series',
          entityId: current.id,
          details: {
            documentType,
            branchId,
            from: current.format,
            to: format,
            resets,
          },
        });
        return saved;
      }),

    assignNumber: (input) =>
      unitOfWork.tenant(input.scope, async () => {
        const documentType = valueOf(parseDocumentType(input.documentType));
        const documentId = idOf('documentId', input.documentId);
        const date = valueOf(parseDocumentDate(input.date));
        const branchId =
          input.branchId === null ? null : idOf('branchId', input.branchId);
        const existing = await numbering.findNumber(documentType, documentId);
        if (existing) {
          if (existing.status === 'CANCELLED') {
            throw failure(
              DOCUMENT_ERRORS.NUMBER_CANCELLED,
              'The number was cancelled: it is not given again.',
              'conflict',
            );
          }
          // The same document again: the number it had.
          return { number: existing.number, replayed: true };
        }
        const series = await seriesFor(documentType, branchId);
        const branchCode =
          branchId === null ? '' : await branchCodeOf(branchId);
        const period = periodOf(series.resets, date);
        const sequence = await numbering.nextSequence(series.id, period);
        const number = renderNumber(series.format, {
          date,
          branchCode,
          sequence,
        });
        await numbering.insertNumber({
          documentType,
          documentId,
          number,
          seriesId: series.id,
          period,
          sequence,
          date,
          branchId,
          status: 'ASSIGNED',
          cancelReason: null,
        });
        return { number, replayed: false };
      }),

    cancelNumber: (input) =>
      unitOfWork.tenant(input.scope, async () => {
        const documentType = valueOf(parseDocumentType(input.documentType));
        const reason = valueOf(parseCancelReason(input.reason));
        const issued = await numbering.findNumber(
          documentType,
          idOf('documentId', input.documentId),
        );
        if (!issued) {
          throw failure(
            DOCUMENT_ERRORS.NUMBER_NOT_FOUND,
            'The document has no number.',
            'not-found',
          );
        }
        if (issued.status === 'CANCELLED') return issued;
        const cancelled: IssuedNumber = {
          ...issued,
          status: 'CANCELLED',
          cancelReason: reason,
        };
        await numbering.updateNumber(cancelled);
        await audit?.record(input.scope, {
          actorUserId: null,
          action: 'update',
          entityType: 'core.document_number',
          entityId: issued.documentId,
          details: { documentType, number: issued.number, status: 'CANCELLED' },
        });
        return cancelled;
      }),

    leaseNumbers: (input) =>
      unitOfWork.tenant(input.scope, async () => {
        const leaseId = idOf('leaseId', input.leaseId);
        const deviceKey = valueOf(parseDeviceKey(input.deviceKey));
        const documentType = valueOf(parseDocumentType(input.documentType));
        const size = valueOf(parseLeaseSize(input.size));
        let device = await numbering.findDevice(deviceKey);
        if (!device) {
          const codes = (await numbering.listDevices()).map(
            (each) => each.code,
          );
          device = {
            id: newId(),
            deviceKey,
            code: deviceCodeOf(nextDeviceNumber(codes)),
          };
          await numbering.insertDevice(device);
        }
        const shown = (lease: { from: number; to: number }): LeasedNumbers => ({
          leaseId,
          deviceCode: device.code,
          documentType,
          from: lease.from,
          to: lease.to,
          first: provisionalNumber(documentType, device.code, lease.from),
          last: provisionalNumber(documentType, device.code, lease.to),
        });
        const existing = await numbering.findLease(leaseId);
        if (existing) {
          // The same lease asked again: the same block.
          if (
            existing.deviceId !== device.id ||
            existing.documentType !== documentType
          ) {
            throw failure(
              DOCUMENT_ERRORS.LEASE_MISMATCH,
              'This lease is another device’s or another document type’s.',
              'conflict',
            );
          }
          return shown(existing);
        }
        const from = await numbering.takeDeviceBlock(
          device.id,
          documentType,
          size,
        );
        const lease = {
          id: leaseId,
          deviceId: device.id,
          documentType,
          from,
          to: from + size - 1,
        };
        await numbering.insertLease(lease);
        return shown(lease);
      }),
  };
};
