import { DomainError, err, ok, type Result } from '@hk/platform/universal';
import { DOCUMENT_ERRORS } from './errors';
import { typeCodeOf } from './numbering';

/**
 * Numbers a device gives while offline (ADR 0040).
 *
 * Each device of a business has a code, D01, D02 …, and leases blocks of
 * numbers for a document type from the server. Offline it numbers from
 * its block: POS-D07-000123. That number is printed and stays on the
 * document for good; the server gives the legal number when the document
 * syncs (decided by Henson). A device's numbers never restart, so no two
 * documents ever share one.
 */

export const DEVICE_RULES = {
  /** The most numbers one lease gives. */
  maxLease: 1000,
  /** The digits of a device's sequence. */
  digits: 6,
  deviceKeyMaxLength: 100,
} as const;

/** The code of the business's device number `n`: D01 … D99, then D100. */
export const deviceCodeOf = (n: number): string =>
  `D${String(n).padStart(2, '0')}`;

/** The device code a code leaves, for the next one: one more than the highest. */
export const nextDeviceNumber = (codes: readonly string[]): number =>
  codes.reduce((highest, code) => {
    const n = Number(code.slice(1));
    return Number.isInteger(n) && n > highest ? n : highest;
  }, 0) + 1;

/** The provisional number a device gives: POS-D07-000123. */
export const provisionalNumber = (
  documentType: string,
  deviceCode: string,
  sequence: number,
): string =>
  `${provisionalCodeOf(documentType)}-${deviceCode}-${String(sequence).padStart(DEVICE_RULES.digits, '0')}`;

/** A till's receipt is a POS ticket; other types use their own code. */
export const provisionalCodeOf = (documentType: string): string =>
  documentType === 'sales.receipt' ? 'POS' : typeCodeOf(documentType);

export const parseDeviceKey = (value: unknown): Result<string> =>
  typeof value === 'string' &&
  value.trim() !== '' &&
  value.length <= DEVICE_RULES.deviceKeyMaxLength
    ? ok(value.trim())
    : err(
        new DomainError(
          DOCUMENT_ERRORS.FIELD_INVALID,
          'A field is not valid.',
          {
            kind: 'validation',
            details: { field: 'deviceKey', reason: 'required' },
          },
        ),
      );

export const parseLeaseSize = (value: unknown): Result<number> =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= 1 &&
  value <= DEVICE_RULES.maxLease
    ? ok(value)
    : err(
        new DomainError(
          DOCUMENT_ERRORS.FIELD_INVALID,
          'A field is not valid.',
          {
            kind: 'validation',
            details: { field: 'size', reason: 'invalid' },
          },
        ),
      );
