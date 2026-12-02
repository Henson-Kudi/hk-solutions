import {
  DOCUMENT_ERRORS,
  pdfFailure,
  type DocumentSend,
  type DocumentStyle,
  type IssuedNumber,
  type LegalRule,
  type PaperSize,
  type PrintRule,
  type Series,
  type ShareLink,
  type SharePointer,
} from '@hk/core/documents/domain';
import { DomainError } from '@hk/platform/universal';
import type {
  BusinessGate,
  BusinessScope,
  Device,
  DocumentSource,
  DocumentStyleRepository,
  DocumentsAudit,
  DocumentsClock,
  DocumentsAuditEvent,
  DocumentsUnitOfWork,
  LayoutProfiles,
  Lease,
  NumberingProfiles,
  NumberingRepository,
  PdfRenderer,
  SendRepository,
  SharePointers,
  ShareRepository,
  ShareTokens,
  SourcedDocument,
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
  links: ShareLink[];
  sends: DocumentSend[];
}

export interface InMemoryDocumentsStore {
  numbering: NumberingRepository;
  styles: DocumentStyleRepository;
  shares: ShareRepository;
  pointers: SharePointers;
  sends: SendRepository;
  unitOfWork: DocumentsUnitOfWork;
}

const bySeriesKey = (a: Series, b: Series): number => {
  const left = `${a.documentType}\u0000${a.branchId ?? ''}`;
  const right = `${b.documentType}\u0000${b.branchId ?? ''}`;
  return left < right ? -1 : left > right ? 1 : 0;
};

export const createInMemoryDocumentsStore = (): InMemoryDocumentsStore => {
  let books: Record<string, Book> = {};
  // Across every business, like the server's pointer table.
  let directory: SharePointer[] = [];
  let inSystem = false;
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
      links: [],
      sends: [],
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

  const linkIn = (book: Book, linkId: string): ShareLink | undefined =>
    book.links.find((link) => link.id === linkId);

  const shares: ShareRepository = {
    insertLink: async (link) => {
      const book = here('insertLink');
      if (linkIn(book, link.id)) {
        throw fail(DOCUMENT_ERRORS.FIELD_INVALID, 'The link exists.');
      }
      book.links.push(copy(link));
    },
    findLink: async (linkId) => copy(linkIn(here('findLink'), linkId) ?? null),
    listLinks: async (documentType, documentId) =>
      copy(
        here('listLinks')
          .links.filter(
            (link) =>
              link.documentType === documentType &&
              link.documentId === documentId,
          )
          // Oldest first, as the server lists them.
          .sort((a, b) =>
            a.createdAt === b.createdAt
              ? a.id < b.id
                ? -1
                : 1
              : a.createdAt < b.createdAt
                ? -1
                : 1,
          ),
      ),
    countActive: async (documentType, documentId) =>
      here('countActive').links.filter(
        (link) =>
          link.documentType === documentType &&
          link.documentId === documentId &&
          link.revokedAt === null,
      ).length,
    revoke: async (linkId, at, by) => {
      const link = linkIn(here('revoke'), linkId);
      if (link && link.revokedAt === null) {
        link.revokedAt = at;
        link.revokedBy = by;
      }
    },
    recordOpen: async (linkId, at) => {
      const link = linkIn(here('recordOpen'), linkId);
      if (link) {
        link.opens += 1;
        link.lastOpenedAt = at;
      }
    },
  };

  const sends: SendRepository = {
    insertSend: async (send) => {
      const book = here('insertSend');
      if (
        book.sends.some(
          (other) => other.id === send.id || other.requestId === send.requestId,
        )
      ) {
        throw fail(DOCUMENT_ERRORS.FIELD_INVALID, 'The sending exists.');
      }
      book.sends.push(copy(send));
    },
    findSendByRequest: async (requestId) =>
      copy(
        here('findSendByRequest').sends.find(
          (send) => send.requestId === requestId,
        ) ?? null,
      ),
    settleSend: async (send) => {
      const stored = here('settleSend').sends.find(
        (other) => other.id === send.id,
      );
      if (stored) {
        stored.status = send.status;
        stored.errorCode = send.errorCode;
        stored.providerMessageId = send.providerMessageId;
        stored.settledAt = send.settledAt;
      }
    },
    listSends: async (documentType, documentId) =>
      copy(
        here('listSends')
          .sends.filter(
            (send) =>
              send.documentType === documentType &&
              send.documentId === documentId,
          )
          .sort((a, b) =>
            a.createdAt === b.createdAt
              ? a.id < b.id
                ? -1
                : 1
              : a.createdAt < b.createdAt
                ? -1
                : 1,
          ),
      ),
  };

  const pointers: SharePointers = {
    put: async (pointer) => {
      if (
        !place ||
        pointer.tenantId !== place.tenantId ||
        pointer.businessId !== place.businessId
      ) {
        throw new DomainError(
          'DIRECTORY_SCOPE_MISMATCH',
          'A link pointer can only be written for the business this work is running for.',
          { kind: 'invariant' },
        );
      }
      if (directory.some((other) => other.tokenHash === pointer.tokenHash)) {
        throw fail(DOCUMENT_ERRORS.FIELD_INVALID, 'The token exists.');
      }
      directory.push(copy(pointer));
    },
    find: async (tokenHash) => {
      if (!inSystem) {
        throw new DomainError(
          'TRANSACTION_MISSING',
          'Link pointers are read in a system unit of work.',
          { kind: 'invariant' },
        );
      }
      return copy(
        directory.find((pointer) => pointer.tokenHash === tokenHash) ?? null,
      );
    },
  };

  const unitOfWork: DocumentsUnitOfWork = {
    system: async (action) => {
      if (place || inSystem) {
        throw new DomainError(
          'TRANSACTION_KIND_MISMATCH',
          'A system unit of work cannot run inside another.',
          { kind: 'invariant' },
        );
      }
      inSystem = true;
      try {
        return await action();
      } finally {
        inSystem = false;
      }
    },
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
      const pointed = copy(directory);
      place = scope;
      try {
        return await action();
      } catch (error) {
        books = before;
        directory = pointed;
        throw error;
      } finally {
        place = null;
      }
    },
  };

  return { numbering, styles, shares, pointers, sends, unitOfWork };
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

/**
 * Link tokens FOR TESTS: predictable, of the real shape. Their "hash" is
 * not a hash; it only has to differ from the token.
 */
export const createTestShareTokens = (): ShareTokens & { issued: string[] } => {
  const issued: string[] = [];
  return {
    issued,
    generate: () => {
      const token = `hkd_${String(issued.length + 1).padStart(43, 'A')}`;
      issued.push(token);
      return token;
    },
    hash: (token) => `test-hash:${token}`,
  };
};

/** The products' documents FOR TESTS: set and change them by type and id. */
export const createFakeDocumentSource = (): DocumentSource & {
  set(
    documentType: string,
    documentId: string,
    document: SourcedDocument | null,
  ): void;
} => {
  const documents = new Map<string, SourcedDocument | null>();
  const keyOf = (documentType: string, documentId: string) =>
    `${documentType}/${documentId}`;
  return {
    set: (documentType, documentId, document) => {
      documents.set(keyOf(documentType, documentId), document);
    },
    contentOf: async (documentType, documentId) =>
      documents.get(keyOf(documentType, documentId)) ?? null,
  };
};

/** A clock FOR TESTS that moves only when told. */
export const createFixedClock = (
  start = '2026-03-15T09:00:00.000Z',
): DocumentsClock & { set(now: string): void } => {
  let current = start;
  return {
    now: () => current,
    set: (now) => {
      current = now;
    },
  };
};

/**
 * A PDF service FOR TESTS: it answers a PDF header and keeps each page it
 * was given in `pages`, so a test can see what was printed. Tell it to
 * fail next.
 */
export const createFakePdfRenderer = (): PdfRenderer & {
  pages: string[];
  papers: PaperSize[];
  failNext(kind: 'unavailable' | 'failed'): void;
} => {
  const pages: string[] = [];
  const papers: PaperSize[] = [];
  let failure: 'unavailable' | 'failed' | null = null;
  return {
    pages,
    papers,
    failNext: (kind) => {
      failure = kind;
    },
    htmlToPdf: async (html, paper) => {
      const kind = failure;
      failure = null;
      if (kind !== null)
        throw pdfFailure(kind === 'unavailable' ? 'later' : 'never');
      pages.push(html);
      papers.push(paper);
      // Only the header: the page itself is in `pages`.
      return Uint8Array.from('%PDF-fake', (char) => char.charCodeAt(0));
    },
  };
};
