/**
 * What people type in an amount box, turned into the decimal string the API
 * takes ("1500.5"), never through a JS number (ADR 0129).
 *
 * In French "1 500,50" and "1500.50" both mean fifteen hundred and a half;
 * in English "1,500.50" does. Arabic-Indic digits and the Arabic decimal
 * and thousands marks are read as well. A comma in English is accepted only
 * between groups of three digits: "1,5" there is a slip, not fifteen.
 */
export const DECIMAL_PATTERN = /^-?\d+(\.\d+)?$/;

const ARABIC_INDIC = 0x0660;
const EXTENDED_ARABIC_INDIC = 0x06f0;
const ARABIC_DECIMAL = '\u066b';
const ARABIC_THOUSANDS = '\u066c';

function westernDigits(text: string): string {
  return text.replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (digit) => {
    const code = digit.charCodeAt(0);
    const base =
      code >= EXTENDED_ARABIC_INDIC ? EXTENDED_ARABIC_INDIC : ARABIC_INDIC;
    return String(code - base);
  });
}

function decimalMarkOf(locale: string): string {
  return (
    new Intl.NumberFormat(locale)
      .formatToParts(1.5)
      .find((part) => part.type === 'decimal')?.value ?? '.'
  );
}

/**
 * The decimal string a person meant, or null when the text is not a number.
 * Leading zeros go ("007" is "7"); trailing ones stay ("1.50").
 */
export function parseDecimalInput(text: string, locale: string): string | null {
  let value = westernDigits(text)
    // Direction marks around numbers in right-to-left text.
    .replace(/[\u200e\u200f\u061c]/g, '')
    .replace(/^[\u2212\u2012\u2013]/, '-')
    .replace(/[\s\u00a0\u202f'\u2019]/g, '')
    .replaceAll(ARABIC_THOUSANDS, '')
    .replaceAll(ARABIC_DECIMAL, '.');
  if (value === '') return null;

  if (decimalMarkOf(locale) === ',') {
    if (value.includes(',')) {
      // "1.234,50": the dots group, the one comma is the decimal mark.
      if (value.split(',').length > 2) return null;
      value = value.replaceAll('.', '').replace(',', '.');
    } else if (value.split('.').length > 2) {
      // "1.234.567": dots that can only be groups.
      value = value.replaceAll('.', '');
    }
  } else if (value.includes(',')) {
    if (!/^-?\d{1,3}(,\d{3})+(\.\d*)?$/.test(value)) return null;
    value = value.replaceAll(',', '');
  }

  value = value
    .replace(/^(-?)\./, '$10.')
    .replace(/\.$/, '')
    .replace(/^(-?)0+(?=\d)/, '$1');
  return DECIMAL_PATTERN.test(value) ? value : null;
}

/**
 * A decimal string as the locale writes it, with its groups, for the box
 * once the person has left it. Keeps the decimals that were typed.
 */
export function formatDecimalInput(value: string, locale: string): string {
  if (!DECIMAL_PATTERN.test(value)) return value;
  // Intl stops at 100 decimals; no amount comes near it.
  const decimals = Math.min(value.split('.')[1]?.length ?? 0, 100);
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(value as Intl.StringNumericLiteral);
}
