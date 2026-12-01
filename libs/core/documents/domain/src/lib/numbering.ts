import { DomainError, err, ok, type Result } from '@hk/platform/universal';
import { DOCUMENT_ERRORS } from './errors';

/**
 * Document numbering (ADR 0040): a series per document type, and per
 * branch when the business wants it, each number drawn from one sequence.
 *
 * A format mixes text with tokens: `INV-{YYYY}-{#####}`.
 *   {YYYY} the year, {YY} its last two digits, {MM} the month, all of the
 *   document's date; {BR} the branch's code; {###…} the sequence, padded
 *   to as many digits as there are #, and growing past them, never cut.
 *
 * There is no daily reset (decided by Henson): a number alone names one
 * document. A series restarts each year only when told to, and only if it
 * shows the year, so a number never repeats. Invoices and credit notes
 * follow the country pack: one unbroken sequence that never restarts.
 */

export const NUMBERING_RULES = {
  formatMaxLength: 40,
  minDigits: 3,
  maxDigits: 10,
} as const;

export const RESETS = ['never', 'yearly'] as const;
export type Reset = (typeof RESETS)[number];

/** What a document's number is made from. */
export interface NumberParts {
  /** The document's date, "2026-03-15": its year and month. */
  date: string;
  /** The branch's code, "AKWA"; empty for a business-wide document. */
  branchCode: string;
  sequence: number;
}

const TOKEN = /\{(YYYY|YY|MM|BR|#+)\}/g;
const LITERAL = /^[A-Z0-9_./-]*$/;

const invalid = (field: string, reason: string): DomainError =>
  new DomainError(DOCUMENT_ERRORS.FIELD_INVALID, 'A field is not valid.', {
    kind: 'validation',
    details: { field, reason },
  });

/**
 * A format as a person typed it: trimmed and in capitals. It has exactly
 * one sequence token; the rest is letters, digits and - _ / .; it shows
 * the year when the series restarts each year, and the branch when it is
 * a branch's series.
 */
export const parseFormat = (
  value: unknown,
  series: { resets: Reset; branchSeries: boolean },
): Result<string> => {
  if (typeof value !== 'string') return err(invalid('format', 'required'));
  const format = value.trim().toUpperCase();
  if (format === '') return err(invalid('format', 'required'));
  if (format.length > NUMBERING_RULES.formatMaxLength) {
    return err(invalid('format', 'too_long'));
  }
  const tokens = [...format.matchAll(TOKEN)].map((match) => match[1] ?? '');
  const literal = format.replace(TOKEN, '');
  if (!LITERAL.test(literal)) {
    return err(invalid('format', 'invalid'));
  }
  const sequences = tokens.filter((token) => token.startsWith('#'));
  if (sequences.length !== 1) return err(invalid('format', 'one_sequence'));
  const digits = sequences[0]?.length ?? 0;
  if (
    digits < NUMBERING_RULES.minDigits ||
    digits > NUMBERING_RULES.maxDigits
  ) {
    return err(invalid('format', 'sequence_digits'));
  }
  if (
    series.resets === 'yearly' &&
    !tokens.includes('YYYY') &&
    !tokens.includes('YY')
  ) {
    return err(invalid('format', 'year_required'));
  }
  if (series.branchSeries && !tokens.includes('BR')) {
    return err(invalid('format', 'branch_required'));
  }
  return ok(format);
};

/** The number a format gives these parts. */
export const renderNumber = (format: string, parts: NumberParts): string =>
  format.replace(TOKEN, (_match, token: string) => {
    if (token === 'YYYY') return parts.date.slice(0, 4);
    if (token === 'YY') return parts.date.slice(2, 4);
    if (token === 'MM') return parts.date.slice(5, 7);
    if (token === 'BR') return parts.branchCode;
    return String(parts.sequence).padStart(token.length, '0');
  });

/**
 * Which counter a number is drawn from: one for a series that never
 * restarts, one per year for a series that restarts each year.
 */
export const periodOf = (reset: Reset, date: string): string =>
  reset === 'yearly' ? date.slice(0, 4) : '';

/** A document type the law requires to be numbered in an unbroken sequence (from the pack). */
export interface LegalRule {
  documentType: string;
  gapFree: boolean;
  resets: 'never' | 'fiscal_year';
}

export interface DefaultSeries {
  format: string;
  resets: Reset;
}

/** The series a business starts with, for the document types HK knows. */
export const DEFAULT_SERIES: Readonly<Record<string, DefaultSeries>> = {
  'sales.invoice': { format: 'INV-{######}', resets: 'never' },
  'sales.credit_note': { format: 'CN-{######}', resets: 'never' },
  'sales.receipt': { format: 'REC-{YYYY}-{######}', resets: 'yearly' },
  'sales.quote': { format: 'QT-{YYYY}-{#####}', resets: 'yearly' },
  'sales.order': { format: 'SO-{YYYY}-{#####}', resets: 'yearly' },
  'purchases.order': { format: 'PO-{YYYY}-{#####}', resets: 'yearly' },
  'purchases.bill': { format: 'BILL-{YYYY}-{#####}', resets: 'yearly' },
};

/** "sales.invoice", "pos.ticket": lower-case words joined by dots. */
const DOCUMENT_TYPE = /^[a-z][a-z_]*(\.[a-z][a-z_]*)+$/;

export const parseDocumentType = (value: unknown): Result<string> =>
  typeof value === 'string' && value.length <= 60 && DOCUMENT_TYPE.test(value)
    ? ok(value)
    : err(invalid('documentType', 'invalid'));

/** The short code of a document type: INV for sales.invoice, from its last word otherwise. */
export const typeCodeOf = (documentType: string): string => {
  const known = DEFAULT_SERIES[documentType]?.format.match(/^[A-Z]+/)?.[0];
  if (known) return known;
  const last = documentType
    .slice(documentType.lastIndexOf('.') + 1)
    .replace(/_/g, '');
  return last.slice(0, 3).toUpperCase().padEnd(3, 'X');
};

/**
 * The series a document type gets when the business set none: the default
 * above, or its code and the year. A type the law numbers in one unbroken
 * sequence keeps to it: never restarting, or restarting each fiscal year
 * as the pack says (the calendar year in every pack so far).
 */
export const defaultSeriesOf = (
  documentType: string,
  legal: LegalRule | null,
): DefaultSeries => {
  const code = typeCodeOf(documentType);
  const known = DEFAULT_SERIES[documentType];
  if (legal?.resets === 'never') {
    return {
      format: known?.resets === 'never' ? known.format : `${code}-{######}`,
      resets: 'never',
    };
  }
  if (legal?.resets === 'fiscal_year') {
    return { format: `${code}-{YYYY}-{######}`, resets: 'yearly' };
  }
  return known ?? { format: `${code}-{YYYY}-{#####}`, resets: 'yearly' };
};

/**
 * Whether a series may restart as asked: as the pack says for a type the
 * law numbers in one unbroken sequence, freely otherwise.
 */
export const judgeReset = (
  resets: Reset,
  legal: LegalRule | null,
): Result<true> => {
  if (legal === null) return ok(true);
  const required: Reset = legal.resets === 'never' ? 'never' : 'yearly';
  return resets === required
    ? ok(true)
    : err(
        new DomainError(
          DOCUMENT_ERRORS.SERIES_LEGAL,
          'The law says how this document is numbered.',
          { kind: 'validation', details: { reason: `resets_${required}` } },
        ),
      );
};

/** A series a business set for a document type, business-wide or for one branch. */
export interface Series {
  id: string;
  documentType: string;
  /** Null for the business-wide series. */
  branchId: string | null;
  format: string;
  resets: Reset;
  version: number;
}

/** A number given to a document: kept for good, used or cancelled. */
export interface IssuedNumber {
  documentType: string;
  documentId: string;
  number: string;
  seriesId: string;
  /** The counter it came from: "" or the year. */
  period: string;
  sequence: number;
  /** The document's date it was given for. */
  date: string;
  branchId: string | null;
  /**
   * CANCELLED when it was given but never used: it stays, with its reason,
   * so an unbroken sequence has no unexplained gap.
   */
  status: 'ASSIGNED' | 'CANCELLED';
  cancelReason: string | null;
}

export const CANCEL_REASON_MAX = 200;

export const parseCancelReason = (value: unknown): Result<string> => {
  const reason = typeof value === 'string' ? value.trim() : '';
  if (reason === '') return err(invalid('reason', 'required'));
  if (reason.length > CANCEL_REASON_MAX)
    return err(invalid('reason', 'too_long'));
  return ok(reason);
};

/** A date as "YYYY-MM-DD". */
export const parseDocumentDate = (value: unknown): Result<string> =>
  typeof value === 'string' &&
  /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value)
    ? ok(value)
    : err(invalid('date', 'invalid'));
