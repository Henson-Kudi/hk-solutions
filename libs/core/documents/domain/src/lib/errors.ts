import { DomainError } from '@hk/platform/universal';

/**
 * Error codes of documents. Each is a stable identifier clients branch on
 * and translate.
 */
export const DOCUMENT_ERRORS = {
  /** The person may not do this to documents. */
  ACCESS_DENIED: 'DOCUMENTS_ACCESS_DENIED',
  /** A field is not valid. Details name the field and the reason. */
  FIELD_INVALID: 'DOCUMENTS_FIELD_INVALID',
  /** Someone else changed it first. Read it again and retry. */
  CHANGED_MEANWHILE: 'DOCUMENTS_CHANGED_MEANWHILE',
  SERIES_NOT_FOUND: 'DOCUMENTS_SERIES_NOT_FOUND',
  /** What the law requires of this series cannot change. Details say what. */
  SERIES_LEGAL: 'DOCUMENTS_SERIES_LEGAL',
  /** Once a series has numbered a document, whether it restarts each year stays. */
  SERIES_IN_USE: 'DOCUMENTS_SERIES_IN_USE',
  /** The number would be another document's: the format must change. */
  NUMBER_TAKEN: 'DOCUMENTS_NUMBER_TAKEN',
  NUMBER_NOT_FOUND: 'DOCUMENTS_NUMBER_NOT_FOUND',
  /** The number was cancelled: it is not given again. */
  NUMBER_CANCELLED: 'DOCUMENTS_NUMBER_CANCELLED',
  /** The lease id is another device's or another document type's. */
  LEASE_MISMATCH: 'DOCUMENTS_LEASE_MISMATCH',
  /** The link is unknown or revoked, or its document is gone: the answer is the same. */
  SHARE_NOT_FOUND: 'DOCUMENTS_SHARE_NOT_FOUND',
  /** The sending's request id was used for another document, channel or address. */
  SEND_MISMATCH: 'DOCUMENTS_SEND_MISMATCH',
  /** No product has a document of this type and id. */
  DOCUMENT_NOT_FOUND: 'DOCUMENTS_DOCUMENT_NOT_FOUND',
  /** A draft is not shared: it has no number and may still change. */
  NOT_SHAREABLE: 'DOCUMENTS_NOT_SHAREABLE',
  /** The PDF service could not be reached or did not answer in time. Retrying later may work. */
  PDF_UNAVAILABLE: 'DOCUMENTS_PDF_UNAVAILABLE',
  /** The PDF service refused the page, or answered with something not a PDF. Retrying will not help. */
  PDF_FAILED: 'DOCUMENTS_PDF_FAILED',
  /** The document has as many open links as it may: revoke one first. */
  TOO_MANY_SHARES: 'DOCUMENTS_TOO_MANY_SHARES',
} as const;

export type DocumentErrorCode =
  (typeof DOCUMENT_ERRORS)[keyof typeof DOCUMENT_ERRORS];

/**
 * A PDF that could not be made. `retry` says what to do, as core/comms
 * does: "later" when the service was unreachable, overloaded or slow;
 * "never" when it refused the page. Making a PDF changes nothing, so a
 * retry is always safe.
 */
export const pdfFailure = (retry: 'later' | 'never'): DomainError =>
  new DomainError(
    retry === 'later'
      ? DOCUMENT_ERRORS.PDF_UNAVAILABLE
      : DOCUMENT_ERRORS.PDF_FAILED,
    'The PDF could not be made.',
    { kind: 'invariant', details: { retry } },
  );
