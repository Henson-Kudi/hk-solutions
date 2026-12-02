import {
  DOCUMENT_ERRORS,
  type DocumentStyle,
  type IssuedNumber,
  type LegalRule,
  type PrintRule,
  type Series,
} from '@hk/core/documents/domain';
import { DomainError } from '@hk/platform/universal';
import type {
  BusinessGate,
  BusinessScope,
  Device,
  DocumentStyleRepository,
  DocumentsAudit,
  DocumentsAuditEvent,
  DocumentsUnitOfWork,
  LayoutProfiles,
  Lease,
  NumberingProfiles,
  NumberingRepository,
} from './ports';

/**
 * Numbering in memory, FOR TESTS: it passes numberingRepositoryConformance
 * like every other storage. Numbering is the server's: devices only lease.
 */

const keyOf = (scope: BusinessScope): string =>
  `${scope.tenantId}/${scope.businessId}`;

interface Book {
  series: Series[];
  counters: Record<string, number>;
  numbers: IssuedNumber[];
  devices: Device[];
  deviceCounters: Record<string, number>;
  leases: Lease[];
  style: DocumentStyle | null;
}

export interface InMemoryDocumentsStore {
  numbering: NumberingRepository;
  styles: DocumentStyleRepository;
  unitOfWork: DocumentsUnitOfWork;
}

const bySeriesKey = (a: Series, b: Series): number => {
  const left = `${a.documentType}\u0000${a.branchId ?? ''}`;
  const right = `${b.documentType}\u0000${b.branchId ?? ''}`;
  return left < right ? -1 : left > right ? 1 : 0;
};

export const createInMemoryDocumentsStore = (): InMemoryDocumentsStore => {
  let books: Record<string, Book> = {};
  let place: BusinessScope | null = null;
  const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

  const here = (what: string): Book => {
    if (!place) {
      throw new DomainError(
        'TRANSACTION_MISSING',
        'Numbering was used outside a unit of work.',
        {
          kind: 'invariant',
          details: { what },
        },
      );
    }
    return (books[keyOf(place)] ??= {
      series: [],
      counters: {},
      numbers: [],
      devices: [],
      deviceCounters: {},
      leases: [],
      style: null,
    });
  };

  const fail = (code: string, message: string): DomainError =>
    new DomainError(code, message, { kind: 'conflict' });

  const numbering: NumberingRepository = {
    listSeries: async () =>
      copy([...here('listSeries').series].sort(bySeriesKey)),
    findSeries: async (documentType, branchId) =>
      copy(
        here('findSeries').series.find(
          (series) =>
            series.documentType === documentType &&
            series.branchId === branchId,
        ) ?? null,
      ),
    insertSeries: async (series) => {
      const book = here('insertSeries');
      if (
        book.series.some(
          (other) =>
            other.id === series.id ||
            (other.documentType === series.documentType &&
              other.branchId === series.branchId),
        )
      ) {
        throw new DomainError(
          DOCUMENT_ERRORS.FIELD_INVALID,
          'The series exists.',
          {
            kind: 'conflict',
            details: { field: 'series', reason: 'exists' },
          },
        );
      }
      book.series.push(copy(series));
    },
    updateSeries: async (series) => {
      const book = here('updateSeries');
      const index = book.series.findIndex((each) => each.id === series.id);
      if (book.series[index]?.version !== series.version) {
        throw fail(
          DOCUMENT_ERRORS.CHANGED_MEANWHILE,
          'Someone else changed it first.',
        );
      }
      const saved = { ...copy(series), version: series.version + 1 };
      book.series[index] = saved;
      return copy(saved);
    },
    seriesUsed: async (seriesId) =>
      here('seriesUsed').numbers.some((issued) => issued.seriesId === seriesId),
    nextSequence: async (seriesId, period) => {
      const book = here('nextSequence');
      const key = `${seriesId}/${period}`;
      book.counters[key] = (book.counters[key] ?? 0) + 1;
      return book.counters[key];
    },
    findNumber: async (documentType, documentId) =>
      copy(
        here('findNumber').numbers.find(
          (issued) =>
            issued.documentType === documentType &&
            issued.documentId === documentId,
        ) ?? null,
      ),
    insertNumber: async (issued) => {
      const book = here('insertNumber');
      if (
        book.numbers.some(
          (other) =>
            (other.documentType === issued.documentType &&
              (other.number === issued.number ||
                other.documentId === issued.documentId)) ||
            // One number per step of a counter.
            (other.seriesId === issued.seriesId &&
              other.period === issued.period &&
              other.sequence === issued.sequence),
        )
      ) {
        throw fail(
          DOCUMENT_ERRORS.NUMBER_TAKEN,
          'Another document has this number.',
        );
      }
      book.numbers.push(copy(issued));
    },
    updateNumber: async (issued) => {
      const book = here('updateNumber');
      const index = book.numbers.findIndex(
        (each) =>
          each.documentType === issued.documentType &&
          each.documentId === issued.documentId,
      );
      book.numbers[index] = copy(issued);
    },
    findDevice: async (deviceKey) =>
      copy(
        here('findDevice').devices.find(
          (device) => device.deviceKey === deviceKey,
        ) ?? null,
      ),
    listDevices: async () => copy(here('listDevices').devices),
    insertDevice: async (device) => {
      const book = here('insertDevice');
      if (
        book.devices.some(
          (other) =>
            other.code === device.code || other.deviceKey === device.deviceKey,
        )
      ) {
        throw fail(DOCUMENT_ERRORS.FIELD_INVALID, 'The device exists.');
      }
      book.devices.push(copy(device));
    },
    takeDeviceBlock: async (deviceId, documentType, size) => {
      const book = here('takeDeviceBlock');
      const key = `${deviceId}/${documentType}`;
      const from = (book.deviceCounters[key] ?? 0) + 1;
      book.deviceCounters[key] = from + size - 1;
      return from;
    },
    findLease: async (leaseId) =>
      copy(
        here('findLease').leases.find((lease) => lease.id === leaseId) ?? null,
      ),
    insertLease: async (lease) => {
      here('insertLease').leases.push(copy(lease));
    },
  };

  const styles: DocumentStyleRepository = {
    getStyle: async () => copy(here('getStyle').style),
    saveStyle: async (style) => {
      const book = here('saveStyle');
      if ((book.style?.version ?? 0) !== style.version) {
        throw fail(
          DOCUMENT_ERRORS.CHANGED_MEANWHILE,
          'Someone else changed it first.',
        );
      }
      book.style = { ...copy(style), version: style.version + 1 };
      return copy(book.style);
    },
  };

  const unitOfWork: DocumentsUnitOfWork = {
    tenant: async (scope, action) => {
      if (place) {
        if (keyOf(place) !== keyOf(scope)) {
          throw new DomainError(
            'TRANSACTION_KIND_MISMATCH',
            'A unit of work for another business is already open.',
            {
              kind: 'invariant',
            },
          );
        }
        return action();
      }
      const before = copy(books);
      place = scope;
      try {
        return await action();
      } catch (error) {
        books = before;
        throw error;
      } finally {
        place = null;
      }
    },
  };

  return { numbering, styles, unitOfWork };
};

/** The made-up pack's legal numbering, FOR TESTS: invoices and credit notes unbroken, never restarting. */
export const TEST_LEGAL_RULES: readonly LegalRule[] = [
  { documentType: 'sales.invoice', gapFree: true, resets: 'never' },
  { documentType: 'sales.credit_note', gapFree: true, resets: 'never' },
];

/** The pack's rules and the business's branches, FOR TESTS: `branches` maps ids to codes. */
export const createFixedNumberingProfiles = (
  branches: Readonly<Record<string, string>> = {},
  legal: readonly LegalRule[] = TEST_LEGAL_RULES,
): NumberingProfiles => ({
  legalRules: async () => legal,
  branchCode: async (branchId) => branches[branchId] ?? null,
});

/** The pack's print rules and the business's stored images, FOR TESTS. */
export const createFixedLayoutProfiles = (
  rules: readonly PrintRule[] = [],
  images: readonly string[] = [],
): LayoutProfiles => ({
  printRules: async () => rules,
  imageExists: async (fileId) => images.includes(fileId),
});

export const createFakeDocumentsGate = (): BusinessGate => ({
  enter: async () => undefined,
});

export const createRecordingDocumentsAudit = (): DocumentsAudit & {
  events: (DocumentsAuditEvent & { scope: BusinessScope })[];
} => {
  const events: (DocumentsAuditEvent & { scope: BusinessScope })[] = [];
  return {
    events,
    record: async (scope, event) => {
      events.push({ ...event, scope });
    },
  };
};
