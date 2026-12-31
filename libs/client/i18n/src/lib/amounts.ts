/**
 * Money on screen, from the decimal strings the API sends (ADR 0129).
 *
 * Never through a JS number: Intl formats a decimal string exactly, so
 * "12345678901234567.89" shows every digit. The currency's own minor units
 * decide the decimals (XAF none, AED two), as the Intl data has them, and an
 * amount with more than those is refused rather than rounded: half a franc
 * shown as a whole one would hide a mistake upstream. Trailing zeros are
 * fine ("15000.0000" from PostgreSQL).
 */
const DECIMAL = /^-?\d+(\.\d+)?$/;

export interface AmountOptions {
  /** "symbol" (FCFA, AED) by default; "code" for statements, where XAF is clearer. */
  readonly currencyDisplay?: 'symbol' | 'narrowSymbol' | 'code' | 'name';
  /** Shows "+" on money in, for a running balance. */
  readonly signed?: boolean;
}

/** Formats an amount in a currency for a locale. Throws on a non-decimal string. */
export function formatAmount(
  locale: string,
  amount: string,
  currency: string,
  options: AmountOptions = {},
): string {
  return formatterFor(locale, amount, currency, options).format(
    amount as Intl.StringNumericLiteral,
  );
}

/**
 * The same, in parts ("currency", "integer", "group", …), so a screen can
 * set the currency apart from the figure. Same checks as formatAmount.
 */
export function formatAmountToParts(
  locale: string,
  amount: string,
  currency: string,
  options: AmountOptions = {},
): Intl.NumberFormatPart[] {
  return formatterFor(locale, amount, currency, options).formatToParts(
    amount as Intl.StringNumericLiteral,
  );
}

function formatterFor(
  locale: string,
  amount: string,
  currency: string,
  options: AmountOptions,
): Intl.NumberFormat {
  if (!DECIMAL.test(amount)) {
    throw new Error('An amount is a decimal string');
  }
  const fraction = (amount.split('.')[1] ?? '').replace(/0+$/, '');
  if (fraction.length > minorUnitsOf(currency)) {
    throw new Error('An amount has more decimals than its currency');
  }
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    currencyDisplay: options.currencyDisplay ?? 'symbol',
    signDisplay: options.signed ? 'exceptZero' : 'auto',
  });
}

/** The decimals a currency is written with, from the Intl data. */
function minorUnitsOf(currency: string): number {
  return (
    new Intl.NumberFormat('en', {
      style: 'currency',
      currency,
    }).resolvedOptions().maximumFractionDigits ?? 2
  );
}
