import { DomainError, type Locale } from '@hk/platform/universal';

/**
 * Showing amounts, quantities and rates on a document (ADR 0041).
 *
 * Everything arrives as a decimal string and is shown by moving characters,
 * never through a JS number, so nothing is ever rounded here: an amount
 * must already be in its currency's minor units. Rounding is the money
 * code's job (Money, the tax engine).
 *
 *   en  1,250,000   1,250.50   19.25%
 *   fr  1 250 000   1 250,50   19,25 %   (a narrow no-break space groups)
 *
 * Arabic is shown as English until the Arabic text of the app is written.
 */

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;

interface Separators {
  group: string;
  decimal: string;
}

const SEPARATORS: Record<'en' | 'fr', Separators> = {
  en: { group: ',', decimal: '.' },
  fr: { group: '\u202F', decimal: ',' },
};

const separatorsOf = (locale: Locale): Separators =>
  locale === 'fr' ? SEPARATORS.fr : SEPARATORS.en;

const notShowable = (what: string): DomainError =>
  new DomainError(
    'DOCUMENTS_VALUE_INVALID',
    'A value on the document cannot be shown.',
    { kind: 'invariant', details: { what } },
  );

const parts = (
  value: string,
  what: string,
): { sign: string; whole: string; fraction: string } => {
  const match = DECIMAL.exec(value);
  if (!match) throw notShowable(what);
  const whole = (match[2] ?? '0').replace(/^0+(?=\d)/, '');
  const fraction = match[3] ?? '';
  const zero = /^0*$/.test(whole + fraction);
  return { sign: match[1] === '-' && !zero ? '-' : '', whole, fraction };
};

const grouped = (whole: string, separator: string): string =>
  whole.replace(/\B(?=(\d{3})+(?!\d))/g, separator);

const join = (
  sign: string,
  whole: string,
  fraction: string,
  separators: Separators,
): string =>
  `${sign}${grouped(whole, separators.group)}${fraction === '' ? '' : separators.decimal + fraction}`;

/**
 * An amount in its currency's minor units: "1250000" in XAF, "1250.5" in
 * AED. Refuses one with more decimals than the currency has.
 */
export const formatAmount = (
  amount: string,
  locale: Locale,
  minorUnits: number,
): string => {
  const { sign, whole, fraction } = parts(amount, 'amount');
  const significant = fraction.replace(/0+$/, '');
  if (significant.length > minorUnits) throw notShowable('amount');
  return join(
    sign,
    whole,
    fraction.slice(0, minorUnits).padEnd(minorUnits, '0'),
    separatorsOf(locale),
  );
};

/** A quantity as it is, without trailing zeros: "2.500" shows 2.5. */
export const formatQuantity = (quantity: string, locale: Locale): string => {
  const { sign, whole, fraction } = parts(quantity, 'quantity');
  return join(sign, whole, fraction.replace(/0+$/, ''), separatorsOf(locale));
};

/** A rate given as a fraction, as a percentage: "0.1925" shows 19.25 %. */
export const formatRate = (rate: string, locale: Locale): string => {
  const { sign, whole, fraction } = parts(rate, 'rate');
  const digits = whole + fraction.padEnd(2, '0');
  const point = whole.length + 2;
  const percentWhole = digits.slice(0, point).replace(/^0+(?=\d)/, '');
  const percentFraction = digits.slice(point).replace(/0+$/, '');
  const shown = join(sign, percentWhole, percentFraction, separatorsOf(locale));
  // French puts a no-break space before the sign; English does not.
  return locale === 'fr' ? `${shown}\u00A0%` : `${shown}%`;
};
