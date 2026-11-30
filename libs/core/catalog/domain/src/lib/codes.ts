import { err, ok, type Result } from '@hk/platform/universal';
import { fieldInvalid, nameKeyOf } from './fields';

/**
 * An item's code (SKU) and its barcodes (ADR 0038).
 *
 * The code is what the business calls the item: given by the merchant, or
 * made by HK when left blank, then fixed for good (decided by Henson) so
 * labels already printed and documents already issued keep matching. It is
 * kept in capitals: letters, digits, "-" and "_".
 *
 * A barcode is what is printed on the packet. It is optional, may change,
 * and is checked only for being there: no check digit is required, since
 * shops print their own labels (as BizTrack, its ruling R17).
 */

export const CODE_RULES = {
  skuMaxLength: 40,
  barcodeMaxLength: 100,
  /** The made-up part of a generated code. */
  generatedLength: 6,
} as const;

const SKU = /^[A-Z0-9_-]+$/;

/** A code as the merchant typed it: trimmed, in capitals. Null when blank. */
export const parseSku = (value: unknown): Result<string | null> => {
  if (value === undefined || value === null) return ok(null);
  if (typeof value !== 'string') return err(fieldInvalid('sku', 'invalid'));
  const sku = value.trim().toUpperCase();
  if (sku === '') return ok(null);
  if (sku.length > CODE_RULES.skuMaxLength)
    return err(fieldInvalid('sku', 'too_long'));
  return SKU.test(sku) ? ok(sku) : err(fieldInvalid('sku', 'invalid'));
};

/**
 * Letters and digits a person cannot mistake for one another: no 0 and O,
 * no 1 and I.
 */
export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/**
 * The beginning of a generated code: the first three letters of the
 * category's name, padded with X, or GEN without a category. "Téléphones"
 * gives TEL, "TV" gives TVX.
 */
export const skuPrefixOf = (categoryName: string | null): string => {
  const letters =
    categoryName === null
      ? ''
      : nameKeyOf(categoryName).replace(/[^a-z0-9]/g, '');
  return letters === ''
    ? 'GEN'
    : letters.slice(0, 3).toUpperCase().padEnd(3, 'X');
};

/**
 * A generated code: the prefix, a dash, and a made-up part. `pick(n)` gives
 * a whole number from 0 to n - 1; on the server it is random.
 */
export const generateSku = (
  prefix: string,
  pick: (n: number) => number,
): string => {
  let made = '';
  for (let index = 0; index < CODE_RULES.generatedLength; index += 1) {
    made += CODE_ALPHABET[pick(CODE_ALPHABET.length) % CODE_ALPHABET.length];
  }
  return `${prefix}-${made}`;
};

/** A barcode: trimmed. Null when blank. */
export const parseBarcode = (
  field: string,
  value: unknown,
): Result<string | null> => {
  if (value === undefined || value === null) return ok(null);
  if (typeof value !== 'string') return err(fieldInvalid(field, 'invalid'));
  const barcode = value.trim();
  if (barcode === '') return ok(null);
  if (barcode.length > CODE_RULES.barcodeMaxLength)
    return err(fieldInvalid(field, 'too_long'));
  return ok(barcode);
};

export type BarcodeKind =
  | 'EAN13'
  | 'INTERNAL'
  | 'EAN8'
  | 'UPCA'
  | 'QR'
  | 'CODE128';

/**
 * How a barcode is printed on a label: never a reason to refuse one. 13
 * digits is EAN-13, or a shop's own when it starts with 200; 8 digits
 * EAN-8; 12 digits UPC-A; a web address or text with spaces a QR code;
 * anything else Code 128.
 */
export const barcodeKindOf = (barcode: string): BarcodeKind => {
  if (/^\d{13}$/.test(barcode))
    return barcode.startsWith('200') ? 'INTERNAL' : 'EAN13';
  if (/^\d{8}$/.test(barcode)) return 'EAN8';
  if (/^\d{12}$/.test(barcode)) return 'UPCA';
  if (/^https?:\/\//i.test(barcode) || /\s/.test(barcode)) return 'QR';
  return 'CODE128';
};
