import { formatAmount, formatAmountToParts } from './amounts';

/** Intl separates with no-break spaces; compare with plain ones. */
const plain = (text: string) => text.replace(/[\u00a0\u202f]/g, ' ');

describe('amounts on screen', () => {
  it('writes francs with no decimals, as each locale of Cameroon does', () => {
    expect(plain(formatAmount('fr-CM', '15000', 'XAF'))).toBe('15 000 FCFA');
    expect(plain(formatAmount('en-CM', '15000', 'XAF'))).toBe('FCFA 15,000');
  });

  it('writes dirhams with two decimals, and Western digits in Arabic', () => {
    expect(plain(formatAmount('en-AE', '1234.5', 'AED'))).toBe('AED 1,234.50');
    expect(formatAmount('ar-AE', '1234.5', 'AED')).toContain('1,234.50');
  });

  it('keeps every digit of an amount too large for a JS number', () => {
    expect(formatAmount('en', '12345678901234567.89', 'USD')).toBe(
      '$12,345,678,901,234,567.89',
    );
  });

  it('accepts the trailing zeros PostgreSQL sends', () => {
    expect(plain(formatAmount('fr-CM', '17888.0000', 'XAF'))).toBe(
      '17 888 FCFA',
    );
  });

  it('refuses an amount finer than its currency rather than rounding it', () => {
    expect(() => formatAmount('fr-CM', '17888.5', 'XAF')).toThrow(
      'An amount has more decimals than its currency',
    );
    expect(() => formatAmount('en-AE', '10.005', 'AED')).toThrow(
      'An amount has more decimals than its currency',
    );
  });

  it('refuses anything that is not a decimal string', () => {
    for (const amount of ['', '1e5', '12,50', ' 12', 'NaN', '-']) {
      expect(() => formatAmount('en', amount, 'USD')).toThrow(
        'An amount is a decimal string',
      );
    }
  });

  it('signs money in and writes the code when asked', () => {
    expect(
      plain(formatAmount('en-AE', '1234.5', 'AED', { signed: true })),
    ).toBe('+AED 1,234.50');
    expect(plain(formatAmount('en-AE', '0', 'AED', { signed: true }))).toBe(
      'AED 0.00',
    );
    expect(
      plain(formatAmount('fr-CM', '-500', 'XAF', { currencyDisplay: 'code' })),
    ).toBe('-500 XAF');
  });

  it('gives the parts, so the currency can be set apart, with the same checks', () => {
    const parts = formatAmountToParts('fr-CM', '15000', 'XAF');
    expect(parts.find(({ type }) => type === 'currency')?.value).toBe('FCFA');
    expect(
      parts
        .filter(({ type }) => type === 'integer')
        .map(({ value }) => value)
        .join(''),
    ).toBe('15000');
    expect(() => formatAmountToParts('fr-CM', '1.5', 'XAF')).toThrow(
      'An amount has more decimals than its currency',
    );
  });
});
